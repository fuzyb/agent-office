// TEMPORARY: mirrors icathos/api (#21), delete when #21 merges.
//
// The panels consume icathos/api/ and never redefine it. #21 isn't merged, so icathos/api/ doesn't
// exist on main yet. Until it does, this file declares ONLY the fields the panels read, with the same
// names and types as #21's corrected head 07de8e8e48307628f16c8d834ecd77b652f6370b (unapproved; its
// delta review is in progress). It has no logic.
// When #21 merges: delete this file and import these types from icathos/api/ (model.js, client.js)
// instead. Never add a field the contract lacks; contract needs go to the Claude Chief.

export type WorkerId = string;
export type TaskId = string;
export type DistrictId = string;
export type Provider = 'claude' | 'codex';
export type WorkerState = 'starting' | 'working' | 'needs-you' | 'done' | 'idle' | 'paused' | 'unknown';
export type BlockerKind = 'needs-owner' | 'waiting-on-worker' | 'environment' | 'checks' | 'other';
export type TaskColumn = 'todo' | 'in-progress' | 'in-review' | 'ready-to-merge' | 'done';

export interface Blocker {
  readonly kind: BlockerKind;
  readonly text: string;
}

export interface Worker {
  readonly id: WorkerId;
  readonly district: DistrictId | null;
  readonly taskId: TaskId | null;
  readonly state: WorkerState;
  readonly blocker: Blocker | null;
}

export interface Task {
  readonly id: TaskId;
  readonly title: string;
  readonly district: DistrictId | null;
  readonly column: TaskColumn;
  readonly ownerWorkerId: WorkerId | null;
  readonly blockers: readonly Blocker[];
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
