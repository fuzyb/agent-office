// The approvals stream's wire messages and its four commands (stage4-plan.md sections 1.3 and 1.6).
//
// CONTRACT AND VALIDATION ONLY. No adapter in this build runs these commands: the fixture backend
// answers every valid one with `not-available`. Running them needs the owner check and the
// desktop-only route (S4-M4) and the owner's merge service (S4-M3), which are owner-approved
// tasks of their own.
//
// Separate message types from v1 and the track (`approvals-hello`, `approvals-snapshot`, ...), so
// neither store sees them, and a server without approvals answers `approvals-hello` with its own
// `invalid-message` error: the client then says approvals are not in the feed.

import {
  APPROVALS_VERSION, MAX_ID, MAX_REASON, mergeBlockers, REPO, SHA,
  type ReadonlyApproval, type ReadonlyApprovalEnvelope, type ReadonlyApprovalsSnapshot,
} from './approvals.js';

/** Decision 4: squash, everywhere. */
export const MERGE_METHOD = 'squash' as const;
export type ApprovalMergeMethod = typeof MERGE_METHOD;

/** The second line the owner types for an owner-only change (M-6). */
export const OWNER_ONLY_CONFIRM = "I'm merging an owner-only change";

export const MAX_CHANGES_TEXT = 4000;
/** What the owner types: "123" or "#123", or the owner-only line. Longer input is not a confirmation. */
const MAX_CONFIRM = 100;

export type ApprovalCommand =
  /**
   * Approve and merge exactly `headSha` of `repo#pr`. `confirm` is what the owner typed for the PR
   * number; `ownerOnlyConfirm` is the second line, required when the approval has owner-only reasons.
   */
  | {
    type: 'approval.merge'; approvalId: string; repo: string; pr: number; headSha: string;
    method: ApprovalMergeMethod; confirm: string; ownerOnlyConfirm: string | null;
  }
  /** Send the author what to change; delivered as its next message (Stage 3's talk). */
  | { type: 'approval.ask-changes'; approvalId: string; repo: string; pr: number; headSha: string; text: string }
  | { type: 'approval.hold'; approvalId: string; reason: string | null }
  | { type: 'approval.release'; approvalId: string };

export type ApprovalCommandType = ApprovalCommand['type'];
export const APPROVAL_COMMAND_TYPES: readonly ApprovalCommandType[] = ['approval.merge', 'approval.ask-changes', 'approval.hold', 'approval.release'];

export type ApprovalCommandErrorCode =
  | 'invalid'             // malformed, or not something this approval can take
  | 'unknown-approval'
  | 'changed'             // the repo, PR or head differs from the card: "changed since you looked"
  | 'confirm-mismatch'    // what was typed does not confirm this PR (or the owner-only line is missing)
  | 'held'                // held: release it first
  | 'invalid-transition'  // release without a hold, hold twice
  | 'not-mergeable'       // a blocker from `mergeBlockers`; `reasons` lists them
  | 'not-owner'           // only the owner account, from the desktop app (S4-M4)
  | 'not-available';      // this build does not run it; nothing happened

export type ApprovalCommandResult =
  /** Accepted. `seq` is the approvals position at which the change is visible. */
  | { ok: true; seq: number }
  /** Refused, with plain words and, when there are several, each reason. Nothing happened. */
  | { ok: false; code: ApprovalCommandErrorCode; message: string; reasons: string[] };

/** Client → server. */
export type ApprovalsClientMessage =
  /** Like v1 `hello`: the first message on every (re)connect and the resync request after a gap. */
  | { type: 'approvals-hello'; id: string; approvalsVersion: number; resume: { epoch: string; seq: number } | null }
  | { type: 'approval-command'; id: string; command: ApprovalCommand };

/** Server → client. */
export type ApprovalsServerMessage =
  | { type: 'approvals-snapshot'; id: string; snapshot: ReadonlyApprovalsSnapshot }
  | { type: 'approvals-resumed'; id: string; epoch: string; fromSeq: number; events: readonly ReadonlyApprovalEnvelope[] }
  | { type: 'approvals-events'; events: readonly ReadonlyApprovalEnvelope[] }
  | { type: 'approval-command-result'; id: string; result: ApprovalCommandResult }
  | { type: 'approvals-error'; code: 'unsupported-version' | 'invalid-message'; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
const isPositive = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;

/** The pull request an approval command names, validated; `null` when it is not well formed. */
function target(v: Record<string, unknown>): { approvalId: string; repo: string; pr: number; headSha: string } | null {
  if (!isId(v.approvalId) || typeof v.repo !== 'string' || !REPO.test(v.repo) || !isPositive(v.pr)) return null;
  if (typeof v.headSha !== 'string' || !SHA.test(v.headSha)) return null;
  return { approvalId: v.approvalId, repo: v.repo, pr: v.pr, headSha: v.headSha };
}

/**
 * Validate an untrusted approval command; `null` when it is not one. Unknown fields are dropped.
 * A well-formed command can still be refused (`approvalRefusal`, then the office's own checks).
 */
export function parseApprovalCommand(v: unknown): ApprovalCommand | null {
  if (!isObj(v)) return null;
  switch (v.type) {
    case 'approval.merge': {
      const t = target(v);
      if (!t || v.method !== MERGE_METHOD) return null;
      if (!isText(v.confirm, MAX_CONFIRM)) return null;
      const second = v.ownerOnlyConfirm;
      if (second !== undefined && second !== null && !isText(second, MAX_CONFIRM)) return null;
      return { type: 'approval.merge', ...t, method: MERGE_METHOD, confirm: v.confirm, ownerOnlyConfirm: typeof second === 'string' ? second : null };
    }
    case 'approval.ask-changes': {
      const t = target(v);
      if (!t || !isText(v.text, MAX_CHANGES_TEXT)) return null;
      return { type: 'approval.ask-changes', ...t, text: v.text };
    }
    case 'approval.hold': {
      if (!isId(v.approvalId)) return null;
      const reason = v.reason;
      if (reason !== undefined && reason !== null && !isText(reason, MAX_REASON)) return null;
      return { type: 'approval.hold', approvalId: v.approvalId, reason: typeof reason === 'string' ? reason : null };
    }
    case 'approval.release':
      return isId(v.approvalId) ? { type: 'approval.release', approvalId: v.approvalId } : null;
    default:
      return null;
  }
}

/** Validate an untrusted approvals client message; `null` when it is not one. */
export function parseApprovalsClientMessage(v: unknown): ApprovalsClientMessage | null {
  if (!isObj(v)) return null;
  if (v.type === 'approvals-hello') {
    if (typeof v.approvalsVersion !== 'number' || !isId(v.id)) return null;
    if (v.resume === null || v.resume === undefined) return { type: 'approvals-hello', id: v.id, approvalsVersion: v.approvalsVersion, resume: null };
    const r = v.resume;
    if (!isObj(r) || !isId(r.epoch) || !Number.isSafeInteger(r.seq) || (r.seq as number) < 0) return null;
    return { type: 'approvals-hello', id: v.id, approvalsVersion: v.approvalsVersion, resume: { epoch: r.epoch, seq: r.seq as number } };
  }
  if (v.type === 'approval-command') {
    if (!isId(v.id)) return null;
    const command = parseApprovalCommand(v.command);
    return command ? { type: 'approval-command', id: v.id, command } : null;
  }
  return null;
}

export function approvalsHello(id: string, resume: { epoch: string; seq: number } | null): ApprovalsClientMessage {
  return { type: 'approvals-hello', id, approvalsVersion: APPROVALS_VERSION, resume };
}

/** Whether what the owner typed confirms pull request `pr`: "123" or "#123", spaces around ignored. */
export function confirmsPr(typed: string, pr: number): boolean {
  const m = /^#?([1-9][0-9]{0,9})$/.exec(typed.trim());
  return m !== null && Number(m[1]) === pr;
}

type Refusal = Extract<ApprovalCommandResult, { ok: false }>;
const refuse = (code: ApprovalCommandErrorCode, message: string, reasons: string[] = []): Refusal => ({ ok: false, code, message, reasons });

/**
 * The refusal a command gets against the approvals the owner sees, or `null` when it may go on to
 * the office's own checks. Pure, and the same on every side, so the tray can disable a button for
 * the same reason the server would refuse. It never authorizes anything: the owner check, the
 * desktop-only route and the merge checks against GitHub come after it, on the office.
 */
export function approvalRefusal(approvals: readonly ReadonlyApproval[], c: ApprovalCommand): Refusal | null {
  const a = approvals.find((x) => x.id === c.approvalId);
  if (!a) return refuse('unknown-approval', 'That approval is no longer in the tray.');
  switch (c.type) {
    case 'approval.merge':
    case 'approval.ask-changes': {
      if (a.kind !== 'pr') return refuse('invalid', `A ${a.kind} is read-only in Stage 4; open it on GitHub.`);
      if (a.repo !== c.repo || a.pr !== c.pr || a.headSha !== c.headSha) {
        return refuse('changed', 'This pull request changed since you looked. Look at it again before you decide.');
      }
      if (c.type === 'approval.ask-changes') {
        return a.authorWorkerId === null
          ? refuse('not-available', 'Nobody is known to be working on this pull request, so there is no one to ask.')
          : null;
      }
      if (!confirmsPr(c.confirm, a.pr)) return refuse('confirm-mismatch', `Type the pull request number, ${a.pr}, to confirm.`);
      if (a.ownerOnly.length > 0 && c.ownerOnlyConfirm?.trim() !== OWNER_ONLY_CONFIRM) {
        return refuse('confirm-mismatch', `This is an owner-only change. Type "${OWNER_ONLY_CONFIRM}" to confirm.`, [...a.ownerOnly]);
      }
      if (a.heldBy) return refuse('held', `Held by ${a.heldBy.by}; release the hold first.`);
      const blockers = mergeBlockers(a);
      if (blockers.length > 0) return refuse('not-mergeable', blockers[0], blockers);
      return null;
    }
    case 'approval.hold':
      return a.heldBy ? refuse('invalid-transition', `Already held by ${a.heldBy.by}.`) : null;
    case 'approval.release':
      return a.heldBy ? null : refuse('invalid-transition', 'It is not held.');
  }
}
