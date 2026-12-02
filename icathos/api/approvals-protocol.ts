// The four approval commands and the approvals stream's wire messages (S4-M2; icathos/docs/stage4-plan.md
// §1.3, §1.6). CONTRACT AND VALIDATION ONLY: nothing here merges, asks, holds or releases anything. The
// office executes them in S4-M4 (owner only, from the desktop app, with Sky's OK at merge); until then every
// valid command is answered `not-available`.
//
// Two layers:
// - `parseApprovalCommand`: the exact shape (unknown fields dropped, bounded text), for untrusted input.
// - `checkApprovalCommand`: the same rules the office will apply before acting, against the current
//   approvals: the card exists, only a PR card is acted on (decision and spend cards are read only in
//   Stage 4: no merge, ask, hold or release), its head has not moved, it is approved with passing checks,
//   the method is squash (decision 4), the typed confirmation is the PR number, an owner-only change
//   carries the second confirmation (M-6), and holds go held/released in order. A command that passes is
//   still not executed by anything in icathos/.

import type { ReadonlyApprovalsEnvelope, ReadonlyApprovalsSnapshot } from './approvals.js';
import { API_V2, REPO, SHA, approvalIdOf } from './approvals.js';

/** The second line an owner-only change needs, typed exactly (plan §1.2 M-6). */
export const OWNER_ONLY_CONFIRM = "I'm merging an owner-only change";
export const MAX_CHANGES_TEXT = 4000;
export const MAX_HOLD_REASON = 300;
const MAX_ID = 200;

export type ApprovalCommand =
  /** Approve and merge exactly `headSha`, squash only. `confirm` is the PR number as typed; `ownerOnlyConfirm` the second line, when the card is owner-only. */
  | { type: 'approval.merge'; repo: string; pr: number; headSha: string; method: 'squash'; confirm: string; ownerOnlyConfirm: string | null }
  /** Ask the author for changes; the text goes to the author worker as its next message (S4-M4). */
  | { type: 'approval.ask-changes'; approvalId: string; text: string }
  | { type: 'approval.hold'; approvalId: string; reason: string | null }
  | { type: 'approval.release'; approvalId: string };

export type ApprovalCommandType = ApprovalCommand['type'];
export const APPROVAL_COMMANDS: readonly ApprovalCommandType[] = ['approval.merge', 'approval.ask-changes', 'approval.hold', 'approval.release'];

export type ApprovalErrorCode =
  | 'invalid'
  | 'unknown-approval'
  /** The head moved after the card was drawn: the card refreshes and says "changed since you looked". */
  | 'head-moved'
  /** Only a PR can be merged (decision and spend cards are read only in Stage 4). */
  | 'not-mergeable'
  /** Decision and spend cards are read only in Stage 4 (plan §1.6): no hold or release either. */
  | 'read-only'
  /** The card isn't ready: no approving verdict at its head, or its checks aren't passing (the office would refuse too). */
  | 'not-ready'
  | 'confirm-mismatch'
  | 'owner-only-confirm'
  | 'held'
  | 'not-held'
  | 'already-held'
  /** Valid, but nothing executes it yet (S4-M4). */
  | 'not-available'
  // The owner's merge (S4-M3, icathos/docs/stage4-m3-design.md): additive, still API v2.
  /** The emergency stop is on: nothing merges until an admin resumes it. */
  | 'stopped'
  /** Another merge on this floor is running: try again when it finishes. */
  | 'busy'
  /** The branch is behind main: ask for changes ("merge main"), then look again. */
  | 'behind'
  /** Any other reason the office refused, said in `message` (the exact reason is in the office's record). */
  | 'refused';

export type ApprovalCommandResult =
  /**
   * Done. For a merge, also the merge commit and the tree check: `mismatch` is merged too (the merged tree isn't the
   * head that was approved; nothing was reverted), and `unverified` means the trees couldn't be read.
   */
  | { ok: true; seq: number; mergeCommit?: string; tree?: 'verified' | 'mismatch' | 'unverified'; message?: string }
  | { ok: false; code: ApprovalErrorCode; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' && v.length <= max ? v : null);

/** An approval command in exactly its shape, or null. Unknown fields are dropped. */
export function parseApprovalCommand(v: unknown): ApprovalCommand | null {
  if (!isObj(v)) return null;
  switch (v.type) {
    case 'approval.merge': {
      if (typeof v.repo !== 'string' || !REPO.test(v.repo)) return null;
      if (!Number.isSafeInteger(v.pr) || (v.pr as number) <= 0) return null;
      if (typeof v.headSha !== 'string' || !SHA.test(v.headSha)) return null;
      if (v.method !== 'squash') return null; // decision 4: squash everywhere
      if (typeof v.confirm !== 'string' || v.confirm.length > 20) return null;
      const second = v.ownerOnlyConfirm === undefined || v.ownerOnlyConfirm === null ? null : v.ownerOnlyConfirm;
      if (second !== null && (typeof second !== 'string' || second.length > 100)) return null;
      return { type: 'approval.merge', repo: v.repo, pr: v.pr as number, headSha: v.headSha, method: 'squash', confirm: v.confirm, ownerOnlyConfirm: second };
    }
    case 'approval.ask-changes': {
      const t = text(v.text, MAX_CHANGES_TEXT);
      return isId(v.approvalId) && t ? { type: 'approval.ask-changes', approvalId: v.approvalId, text: t } : null;
    }
    case 'approval.hold': {
      if (!isId(v.approvalId)) return null;
      if (v.reason === undefined || v.reason === null) return { type: 'approval.hold', approvalId: v.approvalId, reason: null };
      const r = text(v.reason, MAX_HOLD_REASON);
      return r ? { type: 'approval.hold', approvalId: v.approvalId, reason: r } : null;
    }
    case 'approval.release':
      return isId(v.approvalId) ? { type: 'approval.release', approvalId: v.approvalId } : null;
    default:
      return null;
  }
}

/**
 * The rules against the current approvals, in the order the office applies them; `null` when the command
 * may go ahead (to the office, in S4-M4). Never executes anything.
 */
export function checkApprovalCommand(s: ReadonlyApprovalsSnapshot, c: ApprovalCommand): { code: ApprovalErrorCode; message: string } | null {
  const id = c.type === 'approval.merge' ? approvalIdOf(c.repo, c.pr) : c.approvalId;
  const a = s.approvals.find((x) => x.id === id);
  if (!a) return { code: 'unknown-approval', message: 'That card is no longer in the tray.' };
  switch (c.type) {
    case 'approval.merge':
      if (a.kind !== 'pr') return { code: 'not-mergeable', message: 'Only a pull request can be merged here.' };
      if (a.headSha !== c.headSha) return { code: 'head-moved', message: 'Changed since you looked: the pull request has a new head. Look again before merging.' };
      if (a.heldBy) return { code: 'held', message: 'It is on hold. Release the hold first.' };
      if (a.verdict?.state !== 'approve') return { code: 'not-ready', message: 'It has no approving review at this head yet.' };
      if (a.checks !== 'passing') return { code: 'not-ready', message: `Its required checks are not passing (${a.checks}).` };
      if (c.confirm.trim() !== String(c.pr)) return { code: 'confirm-mismatch', message: `Type the pull request number (${c.pr}) to confirm.` };
      if (a.ownerOnly.length && c.ownerOnlyConfirm !== OWNER_ONLY_CONFIRM) {
        return { code: 'owner-only-confirm', message: `This is an owner-only change (${a.ownerOnly.join('; ')}). Type "${OWNER_ONLY_CONFIRM}" to confirm.` };
      }
      return null;
    case 'approval.ask-changes':
      return a.kind === 'pr' ? null : { code: 'not-mergeable', message: 'Only a pull request has an author to ask.' };
    case 'approval.hold':
      if (a.kind !== 'pr') return { code: 'read-only', message: 'Decision and spend cards are read only in Stage 4.' };
      return a.heldBy ? { code: 'already-held', message: `It is already on hold (by ${a.heldBy.by}).` } : null;
    case 'approval.release':
      if (a.kind !== 'pr') return { code: 'read-only', message: 'Decision and spend cards are read only in Stage 4.' };
      return a.heldBy ? null : { code: 'not-held', message: 'It is not on hold.' };
  }
}

/** Client → server on the approvals stream. */
export type ApprovalsClientMessage =
  | { type: 'approvals-hello'; id: string; apiVersion: number; resume: { epoch: string; seq: number } | null }
  | { type: 'approval-command'; id: string; command: ApprovalCommand };

/** Server → client on the approvals stream. A v1 or track client ignores every one of these. */
export type ApprovalsServerMessage =
  | { type: 'approvals-snapshot'; id: string; snapshot: ReadonlyApprovalsSnapshot }
  | { type: 'approvals-resumed'; id: string; epoch: string; fromSeq: number; events: readonly ReadonlyApprovalsEnvelope[] }
  | { type: 'approvals-events'; events: readonly ReadonlyApprovalsEnvelope[] }
  | { type: 'approval-command-result'; id: string; result: ApprovalCommandResult }
  | { type: 'approvals-error'; code: 'unsupported-version' | 'invalid-message'; message: string };

/** An untrusted approvals client message, validated; null when it is not one. */
export function parseApprovalsClientMessage(v: unknown): ApprovalsClientMessage | null {
  if (!isObj(v)) return null;
  if (v.type === 'approvals-hello') {
    if (typeof v.apiVersion !== 'number' || !isId(v.id)) return null;
    if (v.resume === null || v.resume === undefined) return { type: 'approvals-hello', id: v.id, apiVersion: v.apiVersion, resume: null };
    const r = v.resume;
    if (!isObj(r) || !isId(r.epoch) || !Number.isSafeInteger(r.seq) || (r.seq as number) < 0) return null;
    return { type: 'approvals-hello', id: v.id, apiVersion: v.apiVersion, resume: { epoch: r.epoch, seq: r.seq as number } };
  }
  if (v.type === 'approval-command') {
    if (!isId(v.id)) return null;
    const command = parseApprovalCommand(v.command);
    return command ? { type: 'approval-command', id: v.id, command } : null;
  }
  return null;
}

export function approvalsHello(id: string, resume: { epoch: string; seq: number } | null): ApprovalsClientMessage {
  return { type: 'approvals-hello', id, apiVersion: API_V2, resume };
}
