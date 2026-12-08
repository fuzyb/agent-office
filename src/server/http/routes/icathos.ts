// Icathos commands: POST /api/icathos/command (owner decision C, fuzyb/ai-operations-hq#26 7331868919).
// The first writes Icathos makes: talk to a worker or a district, pause a worker, resume it. Stage 4
// (S4-M4) adds the owner's commands, approval.*, site.* and app.* (icathos-owner.ts): owner only, some
// desktop only, typed confirmation. site.deploy and site.rollback run through the Sites child process (
// icathos-deploy.ts), which re-checks the owner rule before every change. No other site operation is accepted. Hire
// (an agent only) and send home (keeping the worktree) are the owner's, desktop only, through ../../icathos-workers.ts
// (terminals and hiring, PR-B). Still no assign, review or setting. Pause and resume are the named owner's alone (Sky's G(b)):
// with no owner named, or the named owner's account gone, nobody may (fail closed).
//
// Who may: a signed-in session (the router's existing check; no new credential). Against other sites:
//   1. the request's Origin must be this office's own (sameOrigin, as the WebSocket upgrade checks);
//   2. the body must be JSON (`content-type: application/json`), which a form can't send;
//   3. it must carry `x-icathos: 1`, a header no other site can add without a preflight this route
//      never answers (it sends no CORS headers).
// Then a fixed allowlist of command shapes (unknown fields refused), a small body, and a per-session
// rate limit.
//
// What talk types, and where: only to an AGENT (a shell would run it as a command), only when it is
// idle or done (never mid-turn, never into an open permission prompt that the text could answer, never
// while starting), never to a paused worker, and never by waking a stopped one. Through the office's
// own delivery (WorkerManager.prompt), exactly the text given. Delivered messages go to the talk log.

import type { Ctx } from '../../office/context.js';
import type { Floor } from '../../floor.js';
import type { WorkerInfo } from '../../../shared/protocol.js';
import { talkLog, type TalkLog } from '../../icathos-talk.js';
import type { Route, RouteRequest } from '../router.js';
import type { Session } from '../../auth.js';
import type { OwnerState } from '../../accounts.js';
import type { OwnerMergeRequest } from '../../merge/owner.js';
import type { OwnerMergeResult } from '../../../shared/protocol/merge.js';
import { readBody, sameOrigin, send } from '../util.js';
import { confirmRefusal, desktopNetwork, fromDesktop, isOwnerCommandType, mergeAnswerCode, NOT_WIRED, OWNER_COMMANDS, ownerGate, parseOwnerCommand, type OwnerCommand, type OwnerRefusalCode } from './icathos-owner.js';
import type { DeployAnswer, SiteDeploys } from '../../icathos-deploy.js';
import type { AppUpdates, UpdateAnswer } from '../../icathos-update.js';
import { workerControl, type WorkerAnswer, type WorkerControl } from '../../icathos-workers.js';
import { DESKTOP_PROOF_HEADER } from '../../desktop-proof.js';

export const ICATHOS_COMMAND_PATH = '/api/icathos/command';
export const MAX_BODY = 8 * 1024;
export const MAX_TEXT = 4000;
export const MAX_ID = 64;
export const RATE_PER_MINUTE = 20;

/** The only commands this route takes. */
export const ALLOWED = ['worker.talk', 'talk.send', 'worker.pause', 'worker.resume'] as const;

export type IcathosCommand =
  | { type: 'worker.talk'; workerId: string; text: string }
  | { type: 'talk.send'; target: { kind: 'worker'; workerId: string } | { kind: 'district'; districtId: string }; text: string }
  | { type: 'worker.pause'; workerId: string }
  | { type: 'worker.resume'; workerId: string };

export type RefusalCode = 'invalid' | 'unknown-worker' | 'unknown-district' | 'invalid-transition' | 'busy' | 'not-available';

export type CommandAnswer =
  | { ok: true; delivered: string[]; refused: { workerId: string; code: RefusalCode; message: string }[] }
  /** The owner's merge went through (S4-M3). `tree: 'mismatch'` is merged too, and says so. */
  | { ok: true; seq: number; mergeCommit: string; tree: 'verified' | 'mismatch' | 'unverified'; message: string }
  | { ok: false; code: RefusalCode | OwnerRefusalCode; message: string }
  /** A deploy that ran (decision K): the runner's result. */
  | DeployAnswer
  /** A hire or a send home from Icathos (PR-B, icathos-workers.ts). */
  | WorkerAnswer
  /** An update the update service accepted or refused (L6, icathos-update.ts). */
  | UpdateAnswer;

/** What the route uses of a floor's workers. `pause` and `unpause` arrive with the pause change. */
export interface CommandWorkers {
  get(id: string): WorkerInfo | undefined;
  list(): WorkerInfo[];
  prompt(id: string, text: string, by?: string): string | undefined;
  pause?(id: string, by: string): string | undefined;
  unpause?(id: string): string | undefined;
}

export interface CommandFloor {
  id: string;
  workers: CommandWorkers;
  /** The floor's repository, for the owner's merge. */
  def?: { repo?: string };
  /** The floor's owner merge (server/merge/owner.ts). */
  ownerMerge?: { merge(r: OwnerMergeRequest): Promise<OwnerMergeResult> };
}

/** What the route reads from the office: no more. */
export interface IcathosCtx {
  cfg: Ctx['cfg'];
  /** The owner, as named at the office machine's terminal (accounts.json). */
  accounts: { readonly owner: OwnerState };
  /** This office run's desktop proof (desktop-proof.ts). */
  desktopProof: { matches(presented: unknown): boolean };
  workerFloor(id: string): CommandFloor | undefined;
  floors: { get(id: string): CommandFloor | undefined; values(): Iterable<CommandFloor> };
  /** The deploy runner (decision K, icathos-deploy.ts); absent in an office without Icathos's runner. */
  siteDeploys?: SiteDeploys | null;
  /** Update & Restart (L6, icathos-update.ts); absent in an office the Icathos launcher didn't start. */
  appUpdates?: AppUpdates | null;
}

// ── The owner's merge (S4-M3; icathos/docs/stage4-m3-design.md §2.1 step 5) ──────

let mergeSeq = 0;

/**
 * A merge that passed the route's own checks: find the floor by repository (one floor only), and hand the floor's owner
 * merge the session's account and a re-check built from the SAME rule the route just asked (`ownerGate` and
 * `fromDesktop`). The service asks it again after every wait and right before the merge.
 */
export async function runOwnerMerge(ctx: IcathosCtx, c: Extract<OwnerCommand, { type: 'approval.merge' }>, session: Session, req: RouteRequest['req']): Promise<{ status: number; answer: CommandAnswer }> {
  const want = c.repo.toLowerCase();
  const floors = [...ctx.floors.values()].filter((f) => f.def?.repo?.toLowerCase() === want);
  if (!floors.length) return { status: 200, answer: { ok: false, code: 'unknown-approval', message: 'No floor of this office has that repository. Nothing was merged.' } };
  if (floors.length > 1) return { status: 200, answer: { ok: false, code: 'refused', message: 'This repository is on more than one floor of this office, so merge it on GitHub. Nothing was merged.' } };
  const service = floors[0].ownerMerge;
  if (!service || !session.account) return { status: 200, answer: { ok: false, code: 'not-available', message: "This floor can't merge from the app. Nothing was merged." } };
  const accountId = session.account.id;
  const recheck = () => ownerGate('approval.merge', ctx.accounts.owner, accountId, fromDesktop(req, ctx.cfg.trustProxy, ctx.desktopProof));
  const r = await service.merge({ repo: c.repo, pr: c.pr, headSha: c.headSha, confirm: c.confirm, ownerOnlyConfirm: c.ownerOnlyConfirm, by: { id: accountId, name: session.account.name }, source: 'icathos-desktop', recheck });
  if (r.ok) return { status: 200, answer: { ok: true, seq: ++mergeSeq, mergeCommit: r.mergeCommit, tree: r.tree, message: r.message } };
  const code = mergeAnswerCode(r.code);
  return { status: code === 'not-owner' || code === 'desktop-only' ? 403 : 200, answer: { ok: false, code, message: r.message } };
}

// ── Validation ─────────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID && /^[\w.:-]+$/.test(v);
const keysAre = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/** The text as it will be typed: line breaks normalised, control characters other than \n and \t removed. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > MAX_TEXT) return null;
  const t = v.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
  return t ? t : null;
}

/** An allowed command, exactly; null for anything else (another type, a missing or extra field, a bad id or text). */
export function parseIcathosCommand(v: unknown): IcathosCommand | null {
  if (!isObj(v) || typeof v.type !== 'string' || !(ALLOWED as readonly string[]).includes(v.type)) return null;
  switch (v.type) {
    case 'worker.pause':
    case 'worker.resume':
      return keysAre(v, ['type', 'workerId']) && isId(v.workerId) ? { type: v.type, workerId: v.workerId } : null;
    case 'worker.talk': {
      const text = cleanText(v.text);
      return keysAre(v, ['type', 'workerId', 'text']) && isId(v.workerId) && text ? { type: 'worker.talk', workerId: v.workerId, text } : null;
    }
    default: {
      const text = cleanText(v.text);
      const t = v.target;
      if (!keysAre(v, ['type', 'target', 'text']) || !text || !isObj(t)) return null;
      if (t.kind === 'worker' && keysAre(t, ['kind', 'workerId']) && isId(t.workerId)) return { type: 'talk.send', target: { kind: 'worker', workerId: t.workerId }, text };
      if (t.kind === 'district' && keysAre(t, ['kind', 'districtId']) && isId(t.districtId)) return { type: 'talk.send', target: { kind: 'district', districtId: t.districtId }, text };
      return null;
    }
  }
}

// ── What may be typed, to whom ─────────────────────────────────────────────────

/** Why a message is not typed to this worker now; null when it may be. */
export function talkRefusal(w: WorkerInfo): { code: RefusalCode; message: string } | null {
  if (w.kind !== 'agent') return { code: 'invalid', message: `${w.name} is a shell, not an agent; nothing is typed into it.` };
  // `paused` arrives with the pause change; until then no worker has it. (prompt() refuses one too.)
  if ((w as WorkerInfo & { paused?: unknown }).paused) return { code: 'invalid-transition', message: `${w.name} is paused; resume it first.` };
  switch (w.status) {
    case 'idle':
    case 'done':
      return null;
    case 'working':
      return { code: 'busy', message: `${w.name} is mid-turn; the message was not sent.` };
    case 'needs_input':
      return { code: 'busy', message: `${w.name} is waiting on an answer in its terminal; answer there first. The message was not sent.` };
    case 'starting':
      return { code: 'busy', message: `${w.name} is still starting; the message was not sent.` };
    default:
      return { code: 'not-available', message: `${w.name} is not running; Icathos does not wake it.` };
  }
}

/** Runs one allowed command. Never throws for a bad request. */
export function runIcathosCommand(ctx: IcathosCtx, c: IcathosCommand, by: string, log: TalkLog = talkLog): CommandAnswer {
  const owner = { kind: 'owner' as const, name: by };
  const talkTo = (floor: CommandFloor, w: WorkerInfo, text: string): { workerId: string; code: RefusalCode; message: string } | null => {
    const no = talkRefusal(w);
    if (no) return { workerId: w.id, ...no };
    const err = floor.workers.prompt(w.id, text, by);
    return err ? { workerId: w.id, code: 'not-available', message: err } : null;
  };

  if (c.type === 'worker.pause' || c.type === 'worker.resume') {
    const floor = ctx.workerFloor(c.workerId);
    const w = floor?.workers.get(c.workerId);
    if (!floor || !w) return { ok: false, code: 'unknown-worker', message: `No worker ${c.workerId}.` };
    const act = c.type === 'worker.pause' ? floor.workers.pause?.bind(floor.workers, c.workerId, by) : floor.workers.unpause?.bind(floor.workers, c.workerId);
    if (!act) return { ok: false, code: 'not-available', message: 'This office cannot pause workers yet.' };
    const err = act();
    if (!err) return { ok: true, delivered: [], refused: [] };
    return { ok: false, code: /already paused|not paused/.test(err) ? 'invalid-transition' : /shell/.test(err) ? 'invalid' : 'not-available', message: err };
  }

  const target = c.type === 'worker.talk' ? { kind: 'worker' as const, workerId: c.workerId } : c.target;
  if (target.kind === 'worker') {
    const floor = ctx.workerFloor(target.workerId);
    const w = floor?.workers.get(target.workerId);
    if (!floor || !w) return { ok: false, code: 'unknown-worker', message: `No worker ${target.workerId}.` };
    const refused = talkTo(floor, w, c.text);
    if (refused) return { ok: true, delivered: [], refused: [refused] };
    log.record(owner, { kind: 'worker', workerId: w.id, name: w.name }, c.text);
    return { ok: true, delivered: [w.id], refused: [] };
  }
  const floor = ctx.floors.get(target.districtId);
  if (!floor) return { ok: false, code: 'unknown-district', message: `No district ${target.districtId}.` };
  const agents = floor.workers.list().filter((w) => w.kind === 'agent');
  if (!agents.length) return { ok: false, code: 'not-available', message: 'No units are in that district right now.' };
  const delivered: string[] = [];
  const refused: { workerId: string; code: RefusalCode; message: string }[] = [];
  for (const w of agents) {
    const no = talkTo(floor, w, c.text);
    if (no) refused.push(no);
    else delivered.push(w.id);
  }
  if (delivered.length) log.record(owner, { kind: 'district', districtId: floor.id }, c.text);
  return { ok: true, delivered, refused };
}

// ── The route ──────────────────────────────────────────────────────────────────

const WINDOW_MS = 60_000;
/** Commands per session in the current minute (by account; the shared-password sessions share one). */
const recent = new Map<string, number[]>();

export function rateLimited(key: string, now: number, limit = RATE_PER_MINUTE): boolean {
  const list = (recent.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= limit) {
    recent.set(key, list);
    return true;
  }
  list.push(now);
  recent.set(key, list);
  return false;
}

/** `control`: hiring and sending home (icathos-workers.ts); without it, both answer NOT_WIRED. */
export async function handleIcathosCommand(ctx: IcathosCtx, { req, res, session }: RouteRequest & { session: Session }, now: () => number = Date.now, control?: WorkerControl): Promise<void> {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!sameOrigin(req, ctx.cfg)) return send(res, 403, { error: 'Forbidden' });
  if (!/^application\/json(\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'Send JSON' });
  if (req.headers['x-icathos'] !== '1') return send(res, 403, { error: 'Forbidden' });
  if (rateLimited(session.account?.id ?? 'shared', now())) return send(res, 429, { error: 'Too many commands; wait a minute' });
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, MAX_BODY));
  } catch (err) {
    return (err as Error).message === 'too large' ? send(res, 413, { error: 'Too large' }) : send(res, 400, { error: 'Send JSON' });
  }
  const accountId = session.account?.id;
  const owner = ctx.accounts.owner;
  const by = session.account?.name ?? 'Icathos';
  if (isObj(body) && isOwnerCommandType(body.type)) {
    const owned = parseOwnerCommand(body);
    if (!owned) return send(res, 400, { error: `Not an allowed command (${[...ALLOWED, ...OWNER_COMMANDS].join(', ')})` });
    const no = ownerGate(owned.type, owner, accountId, fromDesktop(req, ctx.cfg.trustProxy, ctx.desktopProof)) ?? confirmRefusal(owned);
    // The password (a deploy's, when migrations wait) is never kept past a refusal. Nothing logged here holds a value.
    if (no && owned.type === 'site.deploy') owned.migrations?.password.drop();
    // site.deploy (decision K): the deploy runner, which asks the owner rule again before each change.
    if (owned.type === 'site.deploy' && !no && ctx.siteDeploys && accountId) {
      const migrations = owned.migrations;
      const answer = await ctx.siteDeploys.run({
        siteId: owned.siteId, scope: owned.scope, commit: owned.commit, confirm: owned.confirm, by: { id: accountId, name: by },
        migrationsConfirmed: migrations !== null, network: desktopNetwork(req, ctx.cfg.trustProxy), proof: String(req.headers[DESKTOP_PROOF_HEADER] ?? ''),
      }, migrations?.password ?? null).catch((): DeployAnswer => ({ ok: false, code: 'failed', message: 'The deploy could not be run. Check the run record before deploying again.', deploy: null }));
      migrations?.password.drop();
      console.log(`  icathos: ${by} asked site.deploy: ${answer.code}`);
      return send(res, 200, answer satisfies CommandAnswer);
    }
    if (owned.type === 'site.rollback' && !no && ctx.siteDeploys?.rollback && accountId) {
      const answer = await ctx.siteDeploys.rollback({
        siteId: owned.siteId, confirm: owned.confirm, by: { id: accountId, name: by },
        network: desktopNetwork(req, ctx.cfg.trustProxy), proof: String(req.headers[DESKTOP_PROOF_HEADER] ?? ''),
      }).catch((): DeployAnswer => ({ ok: false, code: 'failed', message: 'The rollback could not be run. Check the run record and the site before trying again.', deploy: null }));
      console.log(`  icathos: ${by} asked site.rollback: ${answer.code}`);
      return send(res, 200, answer satisfies CommandAnswer);
    }
    // app.update (L6): only after every gate above (owner, desktop only with this run's proof, the typed short SHA).
    // The update service checks the offer and runs in the background, asking this same owner rule again after every
    // wait and right before the restart request; nothing is awaited here.
    if (owned.type === 'app.update' && !no && ctx.appUpdates && session.account) {
      const answer = ctx.appUpdates.run({
        sha: owned.sha, when: owned.when, by: { id: session.account.id, name: session.account.name },
        network: desktopNetwork(req, ctx.cfg.trustProxy), proof: String(req.headers[DESKTOP_PROOF_HEADER] ?? ''),
      });
      console.log(`  icathos: ${by} asked app.update: ${answer.code}`);
      return send(res, 200, answer satisfies CommandAnswer);
    }
    if (owned.type === 'site.deploy') owned.migrations?.password.drop();
    if (no) {
      console.log(`  icathos: ${by} asked ${owned.type}: ${no.code}`);
      return send(res, no.status, { ok: false, code: no.code, message: no.message } satisfies CommandAnswer);
    }
    // worker.hire and worker.send-home (terminals and hiring, PR-B): the office's own hire and send home, through
    // icathos-workers.ts, which asks this same owner and desktop rule again after every wait and right before the hire.
    // Nothing is awaited between the rule above and a send home.
    if ((owned.type === 'worker.hire' || owned.type === 'worker.send-home') && control && session.account) {
      const who = { id: session.account.id, name: session.account.name };
      const answer = owned.type === 'worker.hire'
        ? await control.hire(owned, who, () => ownerGate('worker.hire', ctx.accounts.owner, who.id, fromDesktop(req, ctx.cfg.trustProxy, ctx.desktopProof)))
        : control.home(owned, who);
      console.log(`  icathos: ${by} asked ${owned.type}: ${answer.ok ? 'done' : answer.code}`);
      return send(res, 200, answer satisfies CommandAnswer);
    }
    // approval.merge (S4-M3): the floor's owner merge, which asks the owner rule again after every wait.
    if (owned.type === 'approval.merge') {
      const { status, answer } = await runOwnerMerge(ctx, owned, session, req);
      console.log(`  icathos: ${by} asked approval.merge: ${answer.ok ? 'merged' : answer.code}`);
      return send(res, status, answer);
    }
    console.log(`  icathos: ${by} asked ${owned.type}: not-available (not built yet)`);
    return send(res, 200, { ok: false, code: 'not-available', message: NOT_WIRED[owned.type] } satisfies CommandAnswer);
  }
  const command = parseIcathosCommand(body);
  if (!command) return send(res, 400, { error: `Not an allowed command (${[...ALLOWED, ...OWNER_COMMANDS].join(', ')})` });
  if (command.type === 'worker.pause' || command.type === 'worker.resume') {
    const no = ownerGate(command.type, owner, accountId, false);
    if (no) return send(res, no.status, { ok: false, code: no.code, message: no.message } satisfies CommandAnswer);
  }
  return send(res, 200, runIcathosCommand(ctx, command, by));
}

export const icathosRoutes = {
  command: { method: 'POST', path: ICATHOS_COMMAND_PATH, auth: 'session', handle: (ctx: Ctx, r) => handleIcathosCommand(ctx, r, Date.now, workerControl<Floor>(ctx)) },
} satisfies Record<string, Route>;
