// The owner's commands on POST /api/icathos/command (Stage 4, S4-M4; icathos/docs/stage4-plan.md §1.4):
// approval.*, site.* and app.*. AUTHORIZATION AND VALIDATION ONLY: nothing here merges, deploys or
// updates. `approval.merge`, once it passes every check here, goes to the floor's owner merge (S4-M3,
// src/server/merge/owner.ts, called by icathos.ts), which asks this file's `ownerGate` and `fromDesktop`
// again after every wait. site.deploy and site.rollback are wired: the route hands them to the Sites child process
// (../../icathos-deploy.ts). app.update is wired to the update service (../../icathos-update.ts, the one-click
// launcher's L6) in an office the Icathos launcher started; anywhere else it answers `not-available`, saying why.
// Every other command that passes is answered `not-available` until its executor lands (S4-M5 the approvals feed).
//
// Who may (checked by `ownerGate`, after the route's own gates: same origin, JSON only, `x-icathos: 1`,
// rate limit, size):
// - OWNER: the one account named as the owner (`ownerAccountId` in accounts.json, set only from the
//   office's own machine with `agent-office accounts owner <name>`). A shared-password guest counts as
//   an admin elsewhere and is refused here. With no owner set, these commands are refused for everyone.
// - DESKTOP ONLY for merge, deploy, roll back and update (Decision 3), and for hire and send home (terminals and
//   hiring, PR-B: the executors are ../../icathos-workers.ts), all of:
//   - the office is not behind a proxy (`--trust-proxy` off), and the request carries no Forwarded,
//     X-Forwarded-For, X-Real-IP or CF-Connecting-IP header;
//   - it arrives over loopback;
//   - it carries this office run's desktop proof (`x-icathos-desktop-proof`, desktop-proof.ts): a
//     random key in a file only the office machine's user can read, which the Icathos shell sends
//     from its main process. An SSH tunnel also arrives over loopback; it is the key that tells the
//     two apart.
//   Hold, release and ask-for-changes are allowed from the owner's phone or browser too.
//   Known limit (plan §1.7): a program running as the owner's user on the office machine can read the
//   key, as it can borrow the owner's session.
// - TYPED CONFIRMATION for merge, deploy, roll back and update (`confirmRefusal`).
// Workers can't reach any of it: worker hooks use /hooks/* with per-worker tokens and have no session.

import type http from 'node:http';
import type { OwnerState } from '../../accounts.js';

export const OWNER_ONLY_CONFIRM = "I'm merging an owner-only change";
export const MAX_REASON = 300;
export const MAX_CHANGES = 4000;

export const OWNER_COMMANDS = [
  'approval.merge', 'approval.ask-changes', 'approval.hold', 'approval.release',
  'site.deploy', 'site.rollback', 'app.update',
  'worker.hire', 'worker.send-home',
] as const;
export type OwnerCommandType = (typeof OWNER_COMMANDS)[number];

/**
 * The commands only the desktop app may send (plan §1.4, Decision 3). Hiring and sending home from Icathos are too
 * (terminals and hiring, PR-B; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197).
 */
export const DESKTOP_ONLY: readonly OwnerCommandType[] = ['approval.merge', 'site.deploy', 'site.rollback', 'app.update', 'worker.hire', 'worker.send-home'];

/** The longest brief (first prompt) a hire from Icathos carries. */
export const MAX_BRIEF = 4000;

export type OwnerCommand =
  // The approval shapes are icathos/api's (fuzyb/agent-office#56).
  | { type: 'approval.merge'; repo: string; pr: number; headSha: string; method: 'squash'; confirm: string; ownerOnlyConfirm: string | null }
  | { type: 'approval.ask-changes'; approvalId: string; text: string }
  | { type: 'approval.hold'; approvalId: string; reason: string | null }
  | { type: 'approval.release'; approvalId: string }
  /**
   * Deploy `commit` of a site's main; `scope: 'web'` is "Deploy web only". `confirm`: "<site> <short commit>".
   * `migrations`, only when migrations wait (decision K; Decision 17 (a)): the second typed confirmation
   * (`migrateConfirmText`) and the database password from the sheet's masked field, for this one deploy.
   */
  | { type: 'site.deploy'; siteId: string; scope: 'all' | 'web'; commit: string; confirm: string; migrations: { confirm: string; password: OneStepPassword } | null }
  /** Roll a site back to its recorded rollback point. `confirm`: the site's id. */
  | { type: 'site.rollback'; siteId: string; confirm: string }
  /** Update Icathos to `sha`, restarting when idle or now. `confirm`: the short SHA. */
  | { type: 'app.update'; sha: string; when: 'idle' | 'now'; confirm: string }
  /**
   * Hire an agent (never a shell: D1) on floor `floorId`, with `brief` as its first prompt. The office picks the desk.
   * Provider, model, effort, name and role are checked against the floor by the MCP hire's own rules (readHireRequest).
   */
  | { type: 'worker.hire'; floorId: string; brief: string; provider?: string; model?: string; effort?: string; role?: string; name?: string; worktree?: boolean }
  /** Send a worker home, keeping its worktree and branch (D4). The card's second press is the confirmation. */
  | { type: 'worker.send-home'; workerId: string };

/**
 * The codes the route answers an owner command with. Besides its own four, the owner merge's answers in the approvals
 * contract's words (icathos/api/approvals-protocol.ts): every other reason the merge gives is `refused`, with its
 * reason in the message, and the exact reason in the floor's record.
 */
export type OwnerRefusalCode =
  | 'not-owner' | 'desktop-only' | 'confirm-mismatch' | 'not-available'
  | 'unknown-approval' | 'refused' | 'stopped' | 'busy' | 'behind' | 'head-moved' | 'not-ready' | 'owner-only-confirm';

/** The merge's own reasons that the approvals contract names; anything else is answered `refused`. */
const MERGE_CODES_KEPT: readonly OwnerRefusalCode[] = ['not-owner', 'desktop-only', 'confirm-mismatch', 'unknown-approval', 'stopped', 'busy', 'behind', 'head-moved', 'not-ready', 'owner-only-confirm'];

/** The owner merge's refusal code (an OwnerMergeCode), as the route answers it. */
export function mergeAnswerCode(code: string): OwnerRefusalCode {
  return (MERGE_CODES_KEPT as readonly string[]).includes(code) ? (code as OwnerRefusalCode) : 'refused';
}

const HIDDEN = '[hidden]';

/**
 * The database password from one `site.deploy` (decision K; Decision 17 (a)): built straight from the request body,
 * with no other copy kept. It can be handed on once (`take`, to the deploy process) and is then gone. It never prints:
 * `String()`, JSON and `util.inspect` all say "[hidden]". The same rules as icathos/sites/runner.ts `DeployPassword`,
 * which src/ can't import.
 */
export class OneStepPassword {
  #value: string | null;

  constructor(value: string) {
    this.#value = value;
  }

  take(): string {
    const v = this.#value;
    if (v === null) throw new Error('The database password was already used or dropped.');
    this.#value = null;
    return v;
  }

  drop(): void {
    this.#value = null;
  }

  get held(): boolean {
    return this.#value !== null;
  }

  toString(): string {
    return HIDDEN;
  }

  toJSON(): string {
    return HIDDEN;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `OneStepPassword ${HIDDEN}`;
  }
}

/** A password the runner takes: 1 to 200 characters, no control characters (runner.ts `DeployPassword`). */
const isPassword = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v);

/** What the owner types to confirm that a deploy's migrations change the production database, which no button rolls back. */
export const migrateConfirmText = (siteId: string) => `migrate ${siteId} database`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * An approval id: the contract's own rule, copied because src/ can't import icathos/ (icathos/api/
 * approvals-protocol.ts `isId`, MAX_ID 200). A PR card's id is `pr:<owner>/<repo>:<n>` (`approvalIdOf`).
 * The id is an opaque key: it is only compared, never used in a path, a command or a file name.
 */
export const APPROVAL_ID_MAX = 200;
const isApprovalId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= APPROVAL_ID_MAX;
const isSlug = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(v);
/** A worker's or a floor's id, by the command route's own rule (icathos.ts `isId`): 1 to 64 of letters, digits, `_.:-`. */
const isWorkerId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64 && /^[\w.:-]+$/.test(v);
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA40 = /^[0-9a-f]{40}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;
/** Exactly these keys, plus any of `optional`; nothing else. */
const keysAre = (o: Record<string, unknown>, keys: string[], optional: string[] = []) =>
  keys.every((k) => Object.hasOwn(o, k)) && Object.keys(o).every((k) => keys.includes(k) || optional.includes(k));
const clean = (v: string) => v.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();

export function isOwnerCommandType(t: unknown): t is OwnerCommandType {
  return typeof t === 'string' && (OWNER_COMMANDS as readonly string[]).includes(t);
}

/** An allowed owner command, exactly; `null` for anything else (a missing or extra field, a bad value). */
export function parseOwnerCommand(v: unknown): OwnerCommand | null {
  if (!isObj(v) || !isOwnerCommandType(v.type)) return null;
  switch (v.type) {
    case 'approval.merge': {
      if (!keysAre(v, ['type', 'repo', 'pr', 'headSha', 'method', 'confirm'], ['ownerOnlyConfirm'])) return null;
      if (typeof v.repo !== 'string' || !REPO.test(v.repo) || !Number.isSafeInteger(v.pr) || (v.pr as number) <= 0) return null;
      if (typeof v.headSha !== 'string' || !SHA40.test(v.headSha) || v.method !== 'squash' || !isText(v.confirm, 20)) return null;
      const second = v.ownerOnlyConfirm ?? null;
      if (second !== null && !isText(second, 100)) return null;
      return { type: 'approval.merge', repo: v.repo, pr: v.pr as number, headSha: v.headSha, method: 'squash', confirm: v.confirm, ownerOnlyConfirm: second };
    }
    case 'approval.ask-changes': {
      if (!keysAre(v, ['type', 'approvalId', 'text']) || !isApprovalId(v.approvalId) || !isText(v.text, MAX_CHANGES)) return null;
      const text = clean(v.text);
      return text ? { type: 'approval.ask-changes', approvalId: v.approvalId, text } : null;
    }
    case 'approval.hold': {
      if (!keysAre(v, ['type', 'approvalId'], ['reason']) || !isApprovalId(v.approvalId)) return null;
      const reason = v.reason ?? null;
      if (reason !== null && !isText(reason, MAX_REASON)) return null;
      return { type: 'approval.hold', approvalId: v.approvalId, reason: reason === null ? null : clean(reason) };
    }
    case 'approval.release':
      return keysAre(v, ['type', 'approvalId']) && isApprovalId(v.approvalId) ? { type: 'approval.release', approvalId: v.approvalId } : null;
    case 'site.deploy': {
      if (!keysAre(v, ['type', 'siteId', 'scope', 'commit', 'confirm'], ['migrations']) || !isSlug(v.siteId) || (v.scope !== 'all' && v.scope !== 'web')) return null;
      if (typeof v.commit !== 'string' || !COMMIT.test(v.commit) || !isText(v.confirm, 120)) return null;
      const m = v.migrations ?? null;
      if (m !== null && (!isObj(m) || !keysAre(m, ['confirm', 'password']) || !isText(m.confirm, 120) || !isPassword(m.password))) return null;
      return { type: 'site.deploy', siteId: v.siteId, scope: v.scope, commit: v.commit, confirm: v.confirm, migrations: m === null ? null : { confirm: m.confirm as string, password: new OneStepPassword(m.password as string) } };
    }
    case 'site.rollback':
      return keysAre(v, ['type', 'siteId', 'confirm']) && isSlug(v.siteId) && isText(v.confirm, 120) ? { type: 'site.rollback', siteId: v.siteId, confirm: v.confirm } : null;
    case 'app.update':
      if (!keysAre(v, ['type', 'sha', 'when', 'confirm']) || typeof v.sha !== 'string' || !SHA40.test(v.sha) || (v.when !== 'idle' && v.when !== 'now') || !isText(v.confirm, 60)) return null;
      return { type: 'app.update', sha: v.sha, when: v.when, confirm: v.confirm };
    case 'worker.hire': {
      if (!keysAre(v, ['type', 'floorId', 'brief'], ['provider', 'model', 'effort', 'role', 'name', 'worktree']) || !isWorkerId(v.floorId) || !isText(v.brief, MAX_BRIEF)) return null;
      const brief = clean(v.brief);
      if (!brief) return null;
      for (const k of ['provider', 'model', 'effort', 'role', 'name'] as const) if (v[k] !== undefined && !isText(v[k], 200)) return null;
      if (v.worktree !== undefined && typeof v.worktree !== 'boolean') return null;
      const out: Extract<OwnerCommand, { type: 'worker.hire' }> = { type: 'worker.hire', floorId: v.floorId, brief };
      for (const k of ['provider', 'model', 'effort', 'role', 'name'] as const) if (typeof v[k] === 'string') out[k] = v[k] as string;
      if (typeof v.worktree === 'boolean') out.worktree = v.worktree;
      return out;
    }
    case 'worker.send-home':
      return keysAre(v, ['type', 'workerId']) && isWorkerId(v.workerId) ? { type: 'worker.send-home', workerId: v.workerId } : null;
  }
}

const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;

/** Headers a proxy adds; any of them means the request may come from another machine. */
export const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'] as const;

/**
 * Whether the request is the Icathos desktop shell's on the office's own machine: no proxy in front of
 * the office and none on the request, a loopback peer, and this run's desktop proof.
 */
export function fromDesktop(req: http.IncomingMessage, trustProxy: boolean, proof: { matches(presented: unknown): boolean }): boolean {
  return desktopNetwork(req, trustProxy) && proof.matches(req.headers['x-icathos-desktop-proof']);
}

/**
 * The network half of `fromDesktop`: no proxy in front of the office or on the request, and a loopback peer. These
 * are facts of the request, fixed once it arrived, so a deploy keeps them from the click and asks the proof afresh.
 */
export function desktopNetwork(req: http.IncomingMessage, trustProxy: boolean): boolean {
  if (trustProxy) return false;
  if (PROXY_HEADERS.some((h) => req.headers[h] !== undefined)) return false;
  return LOOPBACK.test(req.socket?.remoteAddress ?? '');
}

export type Refusal = { status: number; code: OwnerRefusalCode; message: string };

export const OWNER_MISSING = "The owner's account was revoked, so this is refused until someone at the office machine runs `agent-office accounts owner <name>` or `agent-office accounts owner none`.";

/**
 * Who may send this command, from where. `owner` is the terminal's designation (none, named, or named but
 * its account gone); `accountId` the session's (undefined for a shared-password guest).
 */
export function ownerGate(type: OwnerCommandType | 'worker.pause' | 'worker.resume', owner: OwnerState, accountId: string | undefined, desktop: boolean): Refusal | null {
  // A named owner whose account is gone: everything owner-only, pause and resume included, fails closed.
  if (owner.kind === 'missing') return { status: 403, code: 'not-owner', message: OWNER_MISSING };
  if (type === 'worker.pause' || type === 'worker.resume') {
    // Sky's decision G(b) (fuzyb/ai-operations-hq#26 7337531957): fail closed. With no owner named, nobody pauses or resumes.
    if (owner.kind === 'none') return { status: 403, code: 'not-owner', message: 'No owner account is set, so nobody can pause or resume workers. On the office\'s own machine run: agent-office accounts owner <name>.' };
    if (accountId === owner.id) return null;
    return { status: 403, code: 'not-owner', message: 'Only the owner can pause or resume workers.' };
  }
  const ownerId = owner.kind === 'named' ? owner.id : undefined;
  if (ownerId === undefined) return { status: 403, code: 'not-owner', message: 'No owner account is set. On the office\'s own machine run: agent-office accounts owner <name>.' };
  if (accountId !== ownerId) return { status: 403, code: 'not-owner', message: accountId ? 'Only the owner can do this.' : 'Only the owner can do this; the shared office password is not the owner. Sign in with the owner\'s own account.' };
  if (DESKTOP_ONLY.includes(type) && !desktop) return { status: 403, code: 'desktop-only', message: "This is done from the Icathos desktop app on the office's own machine only: not a browser, a phone, a proxy or a tunnel." };
  return null;
}

const same = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.toLowerCase();

/** Why what was typed doesn't confirm the command; `null` when it does (or the command needs no typing). */
export function confirmRefusal(c: OwnerCommand): Refusal | null {
  const no = (message: string): Refusal => ({ status: 200, code: 'confirm-mismatch', message });
  switch (c.type) {
    case 'approval.merge':
      // Exactly the contract's rule (icathos/api/approvals-protocol.ts): the number as typed, and nothing else (no "#").
      if (c.confirm.trim() !== String(c.pr)) return no(`Type the pull request number (${c.pr}) to confirm.`);
      if (c.ownerOnlyConfirm !== null && c.ownerOnlyConfirm.trim() !== OWNER_ONLY_CONFIRM) return no(`For an owner-only change, type "${OWNER_ONLY_CONFIRM}".`);
      return null;
    case 'site.deploy':
      if (!same(c.confirm, `${c.siteId} ${c.commit.slice(0, 7)}`)) return no(`Type "${c.siteId} ${c.commit.slice(0, 7)}" (the site and the commit going live) to confirm.`);
      if (c.migrations && !same(c.migrations.confirm, migrateConfirmText(c.siteId))) {
        return no(`The migrations change the production database, and no button rolls them back. Type "${migrateConfirmText(c.siteId)}" to confirm that.`);
      }
      return null;
    case 'site.rollback':
      return same(c.confirm, c.siteId) ? null : no(`Type "${c.siteId}" to confirm the rollback.`);
    case 'app.update':
      return same(c.confirm, c.sha.slice(0, 7)) ? null : no(`Type "${c.sha.slice(0, 7)}" (the version going live) to confirm.`);
    default:
      return null;
  }
}

/**
 * What each command answers once it passes every check, when nothing runs it in this build. `approval.merge` always
 * runs (the floor's owner merge, S4-M3). `site.deploy` runs through the deploy runner (decision K, icathos-deploy.ts)
 * and answers this only when the office has no runner.
 */
export const NOT_WIRED: Record<Exclude<OwnerCommandType, 'approval.merge'>, string> = {
  'approval.ask-changes': "Approvals aren't in the office's feed yet (S4-M5), so there's no author to ask. Nothing was sent.",
  'approval.hold': "Approvals aren't in the office's feed yet (S4-M5). Nothing was held.",
  'approval.release': "Approvals aren't in the office's feed yet (S4-M5). Nothing was released.",
  'site.deploy': "Checked and confirmed, but this office can't start the deploy runner. Nothing was deployed.",
  'site.rollback': "Checked and confirmed, but this office can't start the rollback runner. Nothing was rolled back.",
  // Wired through icathos-update.ts in an office the Icathos launcher started (it passes ICATHOS_LAUNCHER_HOME). Any
  // other office (a hand-run checkout, before the first staged release) answers this.
  'app.update': "Checked and confirmed, but Update & Restart works only in Icathos opened from its launcher (after the first staged release). This office was started another way. Nothing was updated.",
  'worker.hire': "Checked, but this office can't hire from Icathos. Nothing was started.",
  'worker.send-home': "Checked, but this office can't send workers home from Icathos. Nothing was changed.",
};
