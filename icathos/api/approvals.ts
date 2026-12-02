// The Stage 4 approvals stream (API v2, part 1): what waits on the owner in the Approvals tray.
// Owned by the Backend desk. Design: icathos/docs/stage4-plan.md, section 1.6.
//
// It is a THIRD stream beside the v1 snapshot and the track stream, with its own
// `approvalsVersion`, `epoch` and `seq`, so v1 and the track are untouched: `API_VERSION` stays
// 1, `TRACK_VERSION` stays 2, and neither reducer ever sees an approval event.
//
// Contract only. Nothing here merges, holds or asks for anything: the commands are in
// approvals-protocol.ts, and no adapter in this build runs them.
//
// Same rules as v1: a fact nobody reported is `null` (or `inFeed: false`), never a default; every
// snapshot and event is a detached, deep-frozen object; a record that is not true is refused
// (`approvalProblem`, and `applyApprovalEvent` throws on it).
//
// Pure TypeScript, no Node or DOM imports.

import type { DataOrigin, FactSource, Iso, Provider, WorkerId } from './model.js';
import { own, type DeepReadonly } from './own.js';

/** Bumped on any breaking change to the approvals snapshot, events or commands. */
export const APPROVALS_VERSION = 1 as const;

/**
 * - `pr`: a pull request ready for the owner's merge (the office's QA says `ready`, and a review
 *   counts at the head).
 * - `decision`: a question a Chief recorded for the owner. Read-only in Stage 4: it links out.
 * - `spend`: a spending request. Read-only in Stage 4: it links out.
 */
export type ApprovalKind = 'pr' | 'decision' | 'spend';
export const APPROVAL_KINDS: readonly ApprovalKind[] = ['pr', 'decision', 'spend'];

/** What a change touches, as the office's `riskOf` names it (src/shared/protocol/qa.ts `RiskCategory`). */
export type RiskCategory = 'ci-workflow' | 'install' | 'dependencies' | 'security' | 'source' | 'tests' | 'docs' | 'other' | 'unknown';
export const RISK_CATEGORIES: readonly RiskCategory[] = [
  'ci-workflow', 'install', 'dependencies', 'security', 'source', 'tests', 'docs', 'other', 'unknown',
];

/** One review the office holds for the approval's exact head (the office's QA evidence). */
export interface ApprovalReview {
  /** The reviewing worker, when a worker gave it; `null` for a person's recorded verdict. */
  reviewerId: WorkerId | null;
  /** Who, as the office knew them then; `null` when not recorded. */
  reviewer: string | null;
  provider: Provider | null;
  kind: 'worker' | 'human';
  verdict: 'approve' | 'changes' | 'comment';
  /** The commit it is about. Always the approval's `headSha`: a review of another commit never shows. */
  sha: string;
  at: Iso;
}

/** The verdict at the head: the reviews that count there, and how many the change needs. */
export interface ApprovalVerdict {
  /** `approve` only when at least `needed` reviews approve and none asks for changes. */
  state: 'approve' | 'changes' | 'pending';
  reviews: ApprovalReview[];
  /** 1, or 2 for a sensitive change (the office's strict tier). */
  needed: 1 | 2;
}

export type ApprovalCheckState = 'pass' | 'fail' | 'pending' | 'skipped' | 'missing';

/** The required checks, for the approval's exact head only. */
export interface ApprovalChecks {
  /**
   * `passing`: every required check passed on `sha`. `none`: the repository requires no checks
   * (the merge refuses: plan Decision 6). `unknown`: not read, or read for another commit.
   */
  state: 'passing' | 'failing' | 'pending' | 'none' | 'unknown';
  /** The commit they ran on; `null` when unknown. Never another commit than the head. */
  sha: string | null;
  items: { name: string; state: ApprovalCheckState }[];
}

/** The owner held it: it stays in the tray, and the board shows it blocked "held by Sky". */
export interface ApprovalHold {
  /** The owner account's name, never a self-asserted name. */
  by: string;
  at: Iso;
  reason: string | null;
}

/**
 * One item in the Approvals tray. `pr` approvals carry the repository, the number and the exact
 * head the owner would merge; `decision` and `spend` approvals carry none of them.
 */
export interface Approval {
  id: string;
  kind: ApprovalKind;
  /** owner/name on GitHub; required for `pr`, optional otherwise. */
  repo: string | null;
  pr: number | null;
  /** The full 40-character head commit, lowercase; the merge is pinned to it. */
  headSha: string | null;
  title: string;
  /** What changed, in plain words; `null` when nobody wrote one. */
  summary: string | null;
  /** Who asked: the author worker (Ask for changes goes to it), or `null` when not known. */
  authorWorkerId: WorkerId | null;
  author: string | null;
  /** `null` when no review counts at the head yet. Always `null` for `decision` and `spend`. */
  verdict: ApprovalVerdict | null;
  checks: ApprovalChecks;
  risk: RiskCategory[];
  /** Why only the owner may take it (governance paths, money), in plain words; empty when none. */
  ownerOnly: string[];
  /** Its place in the merge order, from 1; `null` when it has none. */
  mergeOrder: number | null;
  heldBy: ApprovalHold | null;
  /** MediaRef ids on the track stream (screenshots, recordings). */
  media: string[];
  /** Where to read more on GitHub (a pull request or an issue); `null` when none. */
  link: string | null;
  updatedAt: Iso;
  source: FactSource;
}

export interface ApprovalsSnapshot {
  approvalsVersion: typeof APPROVALS_VERSION;
  /** One server lifetime of this stream; independent of the v1 and track epochs. */
  epoch: string;
  seq: number;
  generatedAt: Iso;
  origin: DataOrigin;
  /** `false`: approvals are not in the feed yet. Say so, and never read an empty list as "none waiting". */
  inFeed: boolean;
  /** Sorted by id. */
  approvals: Approval[];
}

export type ApprovalEvent =
  /** An approval entered the tray or changed (full replacement by id). */
  | { type: 'approval.upsert'; approval: Approval }
  /** It left the tray (merged, closed, its head moved, or no longer ready). */
  | { type: 'approval.remove'; approvalId: string };

export type ApprovalEventType = ApprovalEvent['type'];

export interface ApprovalEnvelope {
  epoch: string;
  seq: number;
  at: Iso;
  event: ApprovalEvent;
}

export type ReadonlyApproval = DeepReadonly<Approval>;
export type ReadonlyApprovalsSnapshot = DeepReadonly<ApprovalsSnapshot>;
export type ReadonlyApprovalEnvelope = DeepReadonly<ApprovalEnvelope>;

// ── Limits and shapes ────────────────────────────────────────────────────────

export const MAX_ID = 200;
export const MAX_TITLE = 300;
export const MAX_SUMMARY = 4000;
/** Owner-only reasons and hold reasons: at most 12 of at most 300 characters, as the merge audit keeps them. */
export const MAX_REASONS = 12;
export const MAX_REASON = 300;
export const MAX_ITEMS = 100;

export const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export const SHA = /^[0-9a-f]{40}$/;
/** A GitHub pull request or issue page, optionally with a fragment. Nothing else is linked. */
export const GITHUB_LINK = /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}\/(pull|issues)\/[1-9][0-9]{0,9}(#[A-Za-z0-9_-]{1,100})?$/;

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const isPositive = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** Why an approval record is not a true one, or `null`. Every event and fixture passes this. */
export function approvalProblem(a: DeepReadonly<Approval>): string | null {
  if (!isId(a.id)) return 'bad id';
  if (!APPROVAL_KINDS.includes(a.kind)) return `unknown kind ${String(a.kind)}`;
  if (!isText(a.title, MAX_TITLE)) return 'no title, or one that is too long';
  if (a.summary !== null && !isText(a.summary, MAX_SUMMARY)) return 'summary is empty or too long';
  if (a.repo !== null && !REPO.test(a.repo)) return 'repo is not owner/name';
  if (a.authorWorkerId !== null && !isId(a.authorWorkerId)) return 'bad author worker id';
  if (a.author !== null && !isText(a.author, MAX_TITLE)) return 'author is empty or too long';
  if (a.kind === 'pr') {
    if (a.repo === null) return 'a pull request needs its repo';
    if (!isPositive(a.pr)) return 'a pull request needs its number';
    if (a.headSha === null || !SHA.test(a.headSha)) return 'a pull request needs its full head SHA';
    if (a.mergeOrder !== null && !isPositive(a.mergeOrder)) return 'merge order counts from 1';
  } else {
    if (a.pr !== null || a.headSha !== null) return `a ${a.kind} has no pull request or head`;
    if (a.mergeOrder !== null) return `a ${a.kind} has no merge order`;
    if (a.verdict !== null) return `a ${a.kind} has no review verdict`;
  }
  if (a.verdict !== null) {
    if (a.verdict.reviews.length === 0) return 'a verdict needs the reviews it rests on';
    if (a.verdict.reviews.length > MAX_ITEMS) return 'too many reviews';
    if (a.verdict.reviews.some((r) => r.sha !== a.headSha)) return 'a review is of another commit than the head';
    const approves = a.verdict.reviews.filter((r) => r.verdict === 'approve').length;
    const changes = a.verdict.reviews.some((r) => r.verdict === 'changes');
    const state = changes ? 'changes' : approves >= a.verdict.needed ? 'approve' : 'pending';
    if (a.verdict.state !== state) return `the verdict says ${a.verdict.state}, its reviews say ${state}`;
  }
  if (a.checks.sha !== null && (a.headSha === null || a.checks.sha !== a.headSha)) return 'the checks are of another commit than the head';
  if ((a.checks.state === 'passing' || a.checks.state === 'failing') && a.checks.sha === null) return `${a.checks.state} checks need the commit they ran on`;
  if (a.checks.items.length > MAX_ITEMS || a.checks.items.some((c) => !isText(c.name, MAX_TITLE))) return 'bad check list';
  if (a.checks.state === 'passing' && a.checks.items.some((c) => c.state !== 'pass' && c.state !== 'skipped')) return 'passing, but a check did not pass';
  if (a.checks.state === 'none' && a.checks.items.length > 0) return 'no required checks, but checks are listed';
  if (new Set(a.risk).size !== a.risk.length || a.risk.some((r) => !RISK_CATEGORIES.includes(r))) return 'bad risk list';
  if (a.ownerOnly.length > MAX_REASONS || a.ownerOnly.some((r) => !isText(r, MAX_REASON))) return 'bad owner-only reasons';
  if (a.heldBy !== null && (!isText(a.heldBy.by, MAX_TITLE) || (a.heldBy.reason !== null && !isText(a.heldBy.reason, MAX_REASON)))) return 'bad hold';
  if (a.media.length > MAX_ITEMS || a.media.some((m) => !isId(m))) return 'bad media ids';
  if (a.link !== null && !GITHUB_LINK.test(a.link)) return 'the link is not a GitHub pull request or issue page';
  return null;
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Fold one approvals event into a snapshot: a detached, deep-frozen copy. Throws on another
 * epoch or a non-contiguous seq (the caller resyncs), and on an approval that is not a true record.
 */
export function applyApprovalEvent(
  snapshot: ReadonlyApprovalsSnapshot | ApprovalsSnapshot,
  envelope: ReadonlyApprovalEnvelope | ApprovalEnvelope,
): ReadonlyApprovalsSnapshot {
  if (envelope.epoch !== snapshot.epoch) throw new Error(`approval event epoch ${envelope.epoch} does not match snapshot epoch ${snapshot.epoch}`);
  if (envelope.seq !== snapshot.seq + 1) throw new Error(`approval event seq ${envelope.seq} does not follow snapshot seq ${snapshot.seq}`);
  const snap = JSON.parse(JSON.stringify(snapshot)) as ApprovalsSnapshot;
  const env = JSON.parse(JSON.stringify(envelope)) as ApprovalEnvelope;
  const e = env.event;
  let { approvals } = snap;
  switch (e.type) {
    case 'approval.upsert': {
      const problem = approvalProblem(e.approval);
      if (problem) throw new Error(`approval ${e.approval.id}: ${problem}`);
      approvals = [...approvals.filter((a) => a.id !== e.approval.id), e.approval].sort(byId);
      break;
    }
    case 'approval.remove':
      approvals = approvals.filter((a) => a.id !== e.approvalId);
      break;
    default: {
      const never: never = e;
      throw new Error(`unknown approval event ${(never as { type: string }).type}`);
    }
  }
  return own({ ...snap, seq: env.seq, generatedAt: env.at, approvals });
}

/** An empty approvals snapshot (no events yet). */
export function emptyApprovals(epoch: string, at: Iso, origin: DataOrigin, inFeed: boolean): ReadonlyApprovalsSnapshot {
  return own<ApprovalsSnapshot>({ approvalsVersion: APPROVALS_VERSION, epoch, seq: 0, generatedAt: at, origin, inFeed, approvals: [] });
}

// ── Pure helpers for the tray ────────────────────────────────────────────────

/**
 * Why Approve and merge is not offered for this approval, in plain words; empty when the card may
 * offer it. Display only: the office runs every check again, against GitHub, when the owner clicks.
 */
export function mergeBlockers(a: ReadonlyApproval): string[] {
  if (a.kind !== 'pr') return [`A ${a.kind} is read-only in Stage 4; open it on GitHub.`];
  const out: string[] = [];
  if (a.heldBy) out.push(`Held by ${a.heldBy.by}; release the hold first.`);
  if (a.verdict === null) out.push('No review counts at this head yet.');
  else if (a.verdict.state === 'changes') out.push('A reviewer asked for changes at this head.');
  else if (a.verdict.state === 'pending') out.push(`It needs ${a.verdict.needed} approving reviews at this head.`);
  switch (a.checks.state) {
    case 'passing': break;
    case 'failing': out.push('A required check failed on this head.'); break;
    case 'pending': out.push('Required checks are still running on this head.'); break;
    case 'none': out.push('The repository requires no checks, so the app does not merge it.'); break;
    case 'unknown': out.push('The checks on this head are unknown.'); break;
  }
  return out;
}

/** The approvals in the order the tray lists them: merge order first, then the rest by id. */
export function trayOrder(snapshot: ReadonlyApprovalsSnapshot): readonly ReadonlyApproval[] {
  return [...snapshot.approvals].sort((a, b) => {
    const x = a.mergeOrder ?? Number.MAX_SAFE_INTEGER;
    const y = b.mergeOrder ?? Number.MAX_SAFE_INTEGER;
    return x !== y ? x - y : byId(a, b);
  });
}
