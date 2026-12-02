// The Approvals tray's contract (Stage 4, S4-M2; icathos/docs/stage4-plan.md §1.6, Sky's approved
// defaults in fuzyb/ai-operations-hq#26 7331901325). Owned by the Backend desk.
//
// API v2 is v1 plus this approvals stream: v1 (`API_VERSION` 1: model.ts, events.ts, protocol.ts) and
// the track stream (track.ts) are untouched. Approvals travel on their own stream with its own epoch
// and seq and their own messages (approvals-protocol.ts), so no v1 or track client ever sees one.
//
// What an approval is: something only the owner decides, shown as a card in the tray. `pr` is a pull
// request whose QA state is ready with a review that counts at its exact head (the office's QA
// service, wired in S4-M5). `decision` and `spend` are read only in Stage 4 (Chief-recorded questions
// that link out). Facts nobody reported are `null`; nothing here is ever made up.
//
// Contract and validation only: nothing in this file, or anywhere in icathos/, merges, holds or
// sends anything. The commands that act are the office's (S4-M4) and need Sky's OK.

import type { ChecksState, DataOrigin, FactSource, Iso, Provider } from './model.js';
import { own, type DeepReadonly } from './own.js';

/** The approvals stream's version: API v2 = v1 + approvals. */
export const API_V2 = 2 as const;

/**
 * An approval's `kind`. (Named `ApprovalCategory`, not `ApprovalKind`: the panels' rundown already has an
 * `ApprovalKind` of its own for "needs you" items, and no API name may clash with a panel's.)
 */
export type ApprovalCategory = 'pr' | 'decision' | 'spend';
export const APPROVAL_KINDS: readonly ApprovalCategory[] = ['pr', 'decision', 'spend'];

/** owner/name on GitHub: an owner is letters, digits and inner hyphens; a name is never `.` or `..`. */
export const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;
/** A full commit SHA, lower case: the exact head a merge would be for. */
export const SHA = /^[0-9a-f]{40}$/;

/** One review that counts, as the office's QA records it at the approval's exact head. */
export interface ApprovalReview {
  reviewer: string;
  provider: Provider | null;
  at: Iso;
}

/** The review verdict at the exact head; `null` on the approval when there is none. */
export interface ApprovalVerdict {
  state: 'approve' | 'changes-needed';
  /** The reviews behind it (two for a sensitive change). */
  reviews: ApprovalReview[];
}

/** Held by the owner: it stays in the tray, and the board shows it blocked. */
export interface ApprovalHold {
  by: string;
  at: Iso;
  reason: string | null;
}

export interface Approval {
  /** For a PR, `approvalIdOf(repo, pr)`; any other kind has its own id. */
  id: string;
  kind: ApprovalCategory;
  /** For `pr`: the repository, the number and the exact head. `null` for the other kinds. */
  repo: string | null;
  pr: number | null;
  headSha: string | null;
  title: string;
  /** What changed, in plain words; `null` when nobody wrote one. */
  summary: string | null;
  verdict: ApprovalVerdict | null;
  /** The required checks on exactly `headSha`. */
  checks: ChecksState;
  /** Risk in plain words (the office's `riskOf`); empty when it found none. */
  risk: string[];
  /** Why only the owner may merge it (governance, money), in plain words; non-empty means the second confirmation. */
  ownerOnly: string[];
  /** Its place when several must merge in order; `null` when none is needed. */
  mergeOrder: number | null;
  heldBy: ApprovalHold | null;
  /** Track MediaRef ids (screenshots, recordings) for the card. */
  media: string[];
  source: FactSource;
  updatedAt: Iso;
}

export type ApprovalEvent =
  /** A new approval, or a change to one (a new head, a verdict, checks, a hold): full replacement by id. */
  | { type: 'approval.upsert'; approval: Approval }
  /** It left the tray: merged, closed, or no longer ready. */
  | { type: 'approval.remove'; approvalId: string };

export type ApprovalEventType = ApprovalEvent['type'];

export interface ApprovalsEnvelope {
  epoch: string;
  seq: number;
  at: Iso;
  event: ApprovalEvent;
}

export interface ApprovalsSnapshot {
  apiVersion: typeof API_V2;
  epoch: string;
  seq: number;
  generatedAt: Iso;
  origin: DataOrigin;
  /** `false`: the source reports no approvals yet ("not in the feed yet"); never read an empty list as "none". */
  inFeed: boolean;
  /** Sorted by merge order (unordered last), then id. */
  approvals: Approval[];
}

export type ReadonlyApprovalsSnapshot = DeepReadonly<ApprovalsSnapshot>;
export type ReadonlyApprovalsEnvelope = DeepReadonly<ApprovalsEnvelope>;
export type ReadonlyApproval = DeepReadonly<Approval>;

export const MAX_TITLE = 200;
export const MAX_SUMMARY = 2000;
export const MAX_REASON = 300;
export const MAX_REASONS = 12;
/** A reviewer's or holder's name, and a media id. */
export const MAX_NAME = 200;
export const MAX_REVIEWS = 8;
export const MAX_MEDIA = 50;

// Every value of the v1 model's unions (a Record, so a value added there must be added here to compile).
const CHECKS: Record<ChecksState, true> = { passing: true, failing: true, pending: true, none: true, unknown: true };
const SOURCES: Record<FactSource, true> = { hook: true, command: true, office: true, provider: true, fixture: true };
const PROVIDERS: Record<Provider, true> = { claude: true, codex: true };
const VERDICTS: Record<ApprovalVerdict['state'], true> = { approve: true, 'changes-needed': true };
const oneOf = (set: Record<string, true>, v: unknown): boolean => typeof v === 'string' && Object.prototype.hasOwnProperty.call(set, v);
const isName = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_NAME;
/** An ISO 8601 time with a zone, as the stream writes them (`2026-12-01T17:00:00.000Z`). */
export const isIsoTime = (v: unknown): v is Iso =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v));

/** The id of a PR's approval. */
export function approvalIdOf(repo: string, pr: number): string {
  return `pr:${repo}:${pr}`;
}

/** Why an approval record is not a true one, or null. */
export function approvalProblem(a: DeepReadonly<Approval>): string | null {
  if (!APPROVAL_KINDS.includes(a.kind)) return `unknown kind ${String(a.kind)}`;
  if (typeof a.id !== 'string' || a.id.length === 0 || a.id.length > 200) return 'bad id';
  if (typeof a.title !== 'string' || a.title.trim() === '' || a.title.length > MAX_TITLE) return 'bad title';
  if (a.summary !== null && (typeof a.summary !== 'string' || a.summary.length > MAX_SUMMARY)) return 'bad summary';
  if (a.kind === 'pr') {
    if (typeof a.repo !== 'string' || !REPO.test(a.repo)) return 'a PR approval needs its repository (owner/name)';
    if (!Number.isSafeInteger(a.pr) || (a.pr as number) <= 0) return 'a PR approval needs its number';
    if (typeof a.headSha !== 'string' || !SHA.test(a.headSha)) return 'a PR approval needs its exact head (a full SHA)';
    if (a.id !== approvalIdOf(a.repo, a.pr as number)) return 'a PR approval id is pr:<repo>:<number>';
  } else if (a.repo !== null || a.pr !== null || a.headSha !== null) return `a ${a.kind} approval has no repository, PR or head`;
  else if (a.id.startsWith('pr:')) return `a ${a.kind} approval's id never starts with pr: (only a PR's does)`;
  for (const list of [a.risk, a.ownerOnly]) {
    if (!Array.isArray(list) || list.length > MAX_REASONS || list.some((r) => typeof r !== 'string' || r.trim() === '' || r.length > MAX_REASON)) return 'bad reasons';
  }
  if (a.verdict !== null) {
    const v = a.verdict as unknown as Record<string, unknown> | undefined;
    if (typeof v !== 'object' || v === null || !oneOf(VERDICTS, v.state)) return 'a verdict is approve or changes-needed';
    if (!Array.isArray(v.reviews) || v.reviews.length === 0) return 'a verdict names the reviews behind it';
    if (v.reviews.length > MAX_REVIEWS) return 'too many reviews';
    for (const r of v.reviews as unknown[]) {
      const x = r as Record<string, unknown> | null;
      if (typeof x !== 'object' || x === null || !isName(x.reviewer) || !(x.provider === null || oneOf(PROVIDERS, x.provider)) || !isIsoTime(x.at)) {
        return 'a review is {reviewer, provider (claude, codex or null), at (an ISO time)}';
      }
    }
  }
  if (!oneOf(CHECKS, a.checks)) return `unknown checks state ${String(a.checks)}`;
  if (a.mergeOrder !== null && (!Number.isSafeInteger(a.mergeOrder) || a.mergeOrder < 1)) return 'merge order counts from 1';
  if (a.heldBy !== null) {
    const h = a.heldBy as unknown as Record<string, unknown> | undefined;
    if (typeof h !== 'object' || h === null || !isName(h.by) || !isIsoTime(h.at)) return 'a hold names who held it and when (an ISO time)';
    if (h.reason !== null && (typeof h.reason !== 'string' || h.reason.length > MAX_REASON)) return 'hold reason too long';
  }
  if (!Array.isArray(a.media) || a.media.length > MAX_MEDIA || a.media.some((m) => !isName(m))) return 'media are a list of ids';
  if (!oneOf(SOURCES, a.source)) return `unknown source ${String(a.source)}`;
  if (!isIsoTime(a.updatedAt)) return 'updatedAt is an ISO time';
  return null;
}

const order = (a: Approval, b: Approval) => {
  const x = a.mergeOrder ?? Number.MAX_SAFE_INTEGER;
  const y = b.mergeOrder ?? Number.MAX_SAFE_INTEGER;
  return x !== y ? x - y : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/**
 * Fold one approvals event into a snapshot: a detached, deep-frozen copy. Throws on another epoch, a
 * non-contiguous seq (the caller resyncs), or a record that is not a true one.
 */
export function applyApprovalEvent(
  snapshot: ReadonlyApprovalsSnapshot | ApprovalsSnapshot,
  envelope: ReadonlyApprovalsEnvelope | ApprovalsEnvelope,
): ReadonlyApprovalsSnapshot {
  if (envelope.epoch !== snapshot.epoch) throw new Error(`approvals event epoch ${envelope.epoch} does not match snapshot epoch ${snapshot.epoch}`);
  if (envelope.seq !== snapshot.seq + 1) throw new Error(`approvals event seq ${envelope.seq} does not follow snapshot seq ${snapshot.seq}`);
  const snap = JSON.parse(JSON.stringify(snapshot)) as ApprovalsSnapshot;
  const env = JSON.parse(JSON.stringify(envelope)) as ApprovalsEnvelope;
  const e = env.event;
  let { approvals } = snap;
  switch (e.type) {
    case 'approval.upsert': {
      const problem = approvalProblem(e.approval);
      if (problem) throw new Error(`approval ${e.approval.id}: ${problem}`);
      approvals = [...approvals.filter((a) => a.id !== e.approval.id), e.approval].sort(order);
      break;
    }
    case 'approval.remove':
      approvals = approvals.filter((a) => a.id !== e.approvalId);
      break;
    default: {
      const never: never = e;
      throw new Error(`unknown approvals event ${(never as { type: string }).type}`);
    }
  }
  return own({ ...snap, seq: env.seq, generatedAt: env.at, approvals });
}

/** An empty approvals snapshot. `inFeed: false` until a source reports approvals. */
export function emptyApprovals(epoch: string, at: Iso, origin: DataOrigin, inFeed: boolean): ReadonlyApprovalsSnapshot {
  return own<ApprovalsSnapshot>({ apiVersion: API_V2, epoch, seq: 0, generatedAt: at, origin, inFeed, approvals: [] });
}

/** What the tray shows: "not in the feed yet", or the approvals (held ones included, marked). */
export function trayView(s: ReadonlyApprovalsSnapshot): { kind: 'not-in-feed' } | { kind: 'known'; open: readonly ReadonlyApproval[]; held: readonly ReadonlyApproval[] } {
  if (!s.inFeed) return { kind: 'not-in-feed' };
  return { kind: 'known', open: s.approvals.filter((a) => !a.heldBy), held: s.approvals.filter((a) => a.heldBy) };
}
