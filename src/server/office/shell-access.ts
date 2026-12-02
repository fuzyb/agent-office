// Who may use a shell worker (S4-M4, Sky's decision H(b) with option (i), fuzyb/ai-operations-hq#26 7338967549).
//
// A shell worker is a terminal on the office's machine, so whoever holds one can run anything there,
// including `agent-office accounts owner <name>`. So shell workers are the named owner's alone:
// - only the session whose account is the named owner may open one, attach to one, type into or resize
//   one, prompt one, wake one, or drop a file into one;
// - with no owner named (option (i)), or with the named owner's account revoked or gone, nobody may.
// Agent workers are not affected. The paths above call `shellRefusal` (ws/handlers/workers.ts,
// http/routes/files.ts), each again at the effect after any wait, and `sweepShellViewers` detaches anyone
// who no longer may (office/people.ts). Not covered here: shell screen frames and terminal search, which
// reach people by other paths; that is decision J, Sky's.

import type { OwnerState } from '../accounts.js';

export const SHELL_NO_OWNER = 'Shell workers are closed until an owner is named. At the office machine, run `agent-office accounts owner <name>`.';
export const SHELL_OWNER_MISSING = "Shell workers are closed: the owner's account was revoked. At the office machine, run `agent-office accounts owner <name>` or `agent-office accounts owner none`.";
export const SHELL_NOT_OWNER = 'Only the owner can use shell workers: a shell is a terminal on the office machine.';

/** Why this session may not use a shell worker; `null` when it may (it is the named owner's own session). */
export function shellRefusal(owner: OwnerState, accountId: string | undefined): string | null {
  if (owner.kind === 'none') return SHELL_NO_OWNER;
  if (owner.kind === 'missing') return SHELL_OWNER_MISSING;
  return accountId !== undefined && accountId === owner.id ? null : SHELL_NOT_OWNER;
}
