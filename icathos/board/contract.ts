// TEMPORARY read-only mirror of icathos/api (#21) at 69b7fa2; deleted when #21 merges.
//
// #21 is at 69b7fa297977616f89eee5c889dcc723858b7728 and still UNAPPROVED until its reviews pass; its
// icathos/api/README.md is the canonical spec. The board consumes icathos/api/ and never redefines it,
// but it isn't on main yet. Until it is, this file declares ONLY the fields the Task board reads,
// read-only, with the same names and types as #21 at 69b7fa2, and nothing else: no logic, no values,
// no old shapes. When #21 merges, this file is deleted and the board imports these types from
// icathos/api/ (model.js, client.js). Contract requests go through the Claude Chief.

export type WorkerId = string;
export type TaskId = string;
export type DistrictId = string;
export type Provider = 'claude' | 'codex';
export type BlockerKind = 'needs-owner' | 'waiting-on-worker' | 'environment' | 'checks' | 'other';
export type TaskColumn = 'todo' | 'in-progress' | 'in-review' | 'ready-to-merge' | 'done';
export type ChecksState = 'passing' | 'failing' | 'pending' | 'none' | 'unknown';

export interface Blocker {
  readonly kind: BlockerKind;
  readonly text: string;
}

export interface Worker {
  readonly id: WorkerId;
  readonly name: string;
  readonly provider: Provider;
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
  readonly pr: { readonly repo: string; readonly number: number } | null;
  readonly checks: ChecksState;
  readonly blockers: readonly Blocker[];
}

export interface BoardSnapshot {
  readonly epoch: string;
  readonly seq: number;
  readonly origin: { readonly kind: 'fixture' | 'live'; readonly label: string };
  readonly workers: readonly Worker[];
  readonly tasks: readonly Task[];
}

/** api/client.ts */
export type SyncStatus = 'connecting' | 'live' | 'resyncing';
