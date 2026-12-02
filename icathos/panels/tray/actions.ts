// The tray's buttons and commands, from the contract's own rules (icathos/api/approvals-protocol.ts,
// `checkApprovalCommand`): never a rule of the tray's own. Pure, no DOM.
//
// A button is off, with its reason, when: there's no way to the office (no channel); there's no card; the card is a decision
// or a spend card (read only in Stage 4); an answer is awaited; or the contract refuses the command for this card
// (on hold, not approved at its head, checks not passing...). The office re-checks everything anyway; this only
// keeps the tray from offering what can't go ahead.
import { checkApprovalCommand, OWNER_ONLY_CONFIRM, type ApprovalCommand } from '../../api/approvals-protocol.js';
import type { ReadonlyApproval, ReadonlyApprovalsSnapshot } from '../../api/approvals.js';
import { NO_CARD, READ_ONLY_KIND } from './labels.js';

export type ActionId = 'approve' | 'changes' | 'hold';

export interface ButtonState {
  id: ActionId;
  label: string;
  command: ApprovalCommand['type'];
  /** Why it's off; null when it can be pressed. */
  disabled: string | null;
}

export const WAITING_FOR_ANSWER = "Waiting for the office's answer…";

export function mergeCommand(a: ReadonlyApproval, confirm: string, ownerOnlyConfirm: string | null): Extract<ApprovalCommand, { type: 'approval.merge' }> {
  return { type: 'approval.merge', repo: a.repo ?? '', pr: a.pr ?? 0, headSha: a.headSha ?? '', method: 'squash', confirm, ownerOnlyConfirm };
}

/** Whether what was typed confirms the merge: the PR number exactly, and the owner-only line when the card needs it. */
export function confirmReady(a: ReadonlyApproval, typed: string, ownerLine: string): boolean {
  if (a.kind !== 'pr' || a.pr === null || typed.trim() !== String(a.pr)) return false;
  return a.ownerOnly.length === 0 || ownerLine.trim() === OWNER_ONLY_CONFIRM;
}

export function buttons(s: ReadonlyApprovalsSnapshot | null, a: ReadonlyApproval | null, unavailable: string | null, busy: boolean): ButtonState[] {
  const held = a?.heldBy != null;
  const base: ButtonState[] = [
    { id: 'approve', label: 'Approve and merge', command: 'approval.merge', disabled: null },
    { id: 'changes', label: 'Ask for changes', command: 'approval.ask-changes', disabled: null },
    held ? { id: 'hold', label: 'Release hold', command: 'approval.release', disabled: null } : { id: 'hold', label: 'Hold', command: 'approval.hold', disabled: null },
  ];
  const off = (why: string) => base.map((b) => ({ ...b, disabled: why }));
  if (unavailable) return off(unavailable);
  if (!s || !a) return off(NO_CARD);
  if (a.kind !== 'pr') return off(READ_ONLY_KIND);
  if (busy) return off(WAITING_FOR_ANSWER);
  const probe: Record<ActionId, ApprovalCommand> = {
    approve: mergeCommand(a, String(a.pr), a.ownerOnly.length ? OWNER_ONLY_CONFIRM : null),
    changes: { type: 'approval.ask-changes', approvalId: a.id, text: 'x' },
    hold: held ? { type: 'approval.release', approvalId: a.id } : { type: 'approval.hold', approvalId: a.id, reason: null },
  };
  return base.map((b) => ({ ...b, disabled: checkApprovalCommand(s, probe[b.id])?.message ?? null }));
}
