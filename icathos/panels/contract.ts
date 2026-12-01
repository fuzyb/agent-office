// TEMPORARY read-only mirror of icathos/api (#21) at 07de8e8; deleted when #21 merges.
//
// #21 is frozen at 07de8e8e48307628f16c8d834ecd77b652f6370b and still UNAPPROVED until its two
// reviews pass; its icathos/api/README.md is the canonical spec. The panels consume icathos/api/ and
// never redefine it, but it isn't on main yet. Until it is, this file declares ONLY the fields the
// panels read, read-only, with the same names and types as #21 at 07de8e8, and nothing else: no
// logic, no values, no old shapes. When #21 merges, this file is deleted and the panels import these
// types from icathos/api/ (model.js, client.js, protocol.js). Contract requests go through the Claude
// Chief.

export type WorkerId = string;
export type TaskId = string;
export type DistrictId = string;
export type Provider = 'claude' | 'codex';
export type WorkerState = 'starting' | 'working' | 'needs-you' | 'done' | 'idle' | 'paused' | 'unknown';
export type FactSource = 'hook' | 'command' | 'office' | 'provider' | 'fixture';
export type BlockerKind = 'needs-owner' | 'waiting-on-worker' | 'environment' | 'checks' | 'other';
export type TaskColumn = 'todo' | 'in-progress' | 'in-review' | 'ready-to-merge' | 'done';

export interface Blocker {
  readonly kind: BlockerKind;
  readonly text: string;
}

export interface Worker {
  readonly id: WorkerId;
  readonly name: string;
  readonly role: string;
  readonly provider: Provider;
  readonly district: DistrictId | null;
  readonly taskId: TaskId | null;
  readonly state: WorkerState;
  readonly stateSince: string;
  readonly stateSource: FactSource;
  readonly blocker: Blocker | null;
  readonly lastMessage: string | null;
}

export interface Progress {
  readonly done: number;
  readonly planned: number;
  readonly label: string | null;
}

export interface Task {
  readonly id: TaskId;
  readonly title: string;
  readonly district: DistrictId | null;
  readonly column: TaskColumn;
  readonly ownerWorkerId: WorkerId | null;
  readonly progress: Progress | null;
  readonly blockers: readonly Blocker[];
  readonly updatedAt: string;
}

export interface UsageWindow {
  readonly usedPct: number | null;
  readonly resetsAt: string | null;
  readonly observedAt: string | null;
  readonly source: { readonly label: string };
}

export interface TodayShare {
  readonly usedPctOfWeekly: number | null;
  readonly dayStart: string;
  readonly timeZone: string;
  readonly throughObservedAt: string | null;
  readonly partial: boolean;
  readonly resetCrossed: boolean;
  readonly unknownReason: string | null;
}

export interface ProviderUsage {
  readonly provider: Provider;
  readonly session: UsageWindow;
  readonly weekly: UsageWindow;
  readonly today: TodayShare;
  readonly staleAfterMs: number;
}

export interface Snapshot {
  readonly origin: { readonly kind: 'fixture' | 'live'; readonly label: string };
  readonly workers: readonly Worker[];
  readonly tasks: readonly Task[];
  readonly usage: readonly ProviderUsage[];
}

/** api/client.ts */
export type SyncStatus = 'connecting' | 'live' | 'resyncing';

/** api/protocol.ts: the two commands the panels send. */
export type Command =
  | { readonly type: 'worker.send-home'; readonly workerId: WorkerId }
  | { readonly type: 'worker.talk'; readonly workerId: WorkerId; readonly text: string };

export type CommandErrorCode = 'invalid' | 'unknown-worker' | 'unknown-task' | 'invalid-transition' | 'busy' | 'not-available';

export type CommandResult = { readonly ok: true } | { readonly ok: false; readonly code: CommandErrorCode; readonly message: string };
