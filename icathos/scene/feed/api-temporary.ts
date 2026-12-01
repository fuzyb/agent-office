// TEMPORARY, until fuzyb/agent-office#21 (the Backend desk's contract) merges. Then delete this file and import
// these types from `../../api/` instead.
//
// A minimal, logic-free copy of only the contract types the scene reads, taken from icathos/api/model.ts and
// icathos/api/events.ts at #21 head 07de8e8e48307628f16c8d834ecd77b652f6370b (unchanged in 69b7fa2). Names,
// fields and meanings are the contract's; each type here is a SUBSET of the contract's (the contract has more
// fields and more events), and nothing is added. Everything is read-only, so the contract's deep-frozen
// snapshots and envelopes fit these types as they are.

export type Iso = string;

export type Provider = 'claude' | 'codex';

/** api/model.ts WorkerState. The scene shows only working, needs-you and done in Stage 2 (see palette.ts). */
export type WorkerState = 'starting' | 'working' | 'needs-you' | 'done' | 'idle' | 'paused' | 'unknown';

/** api/model.ts DataOrigin. `fixture` data is labelled as such on screen. */
export interface DataOrigin {
  readonly kind: 'fixture' | 'live';
  readonly label: string;
}

/** api/model.ts Worker: the fields the scene uses. */
export interface Worker {
  readonly id: string;
  readonly name: string;
  /** Free text from the role file: "chief", "builder", "reviewer", "designer", ... */
  readonly role: string;
  readonly provider: Provider;
  readonly state: WorkerState;
  /** Last thing the worker said (the map's speech bubble); null if none reported. */
  readonly lastMessage: string | null;
}

/** api/model.ts Snapshot: the fields the scene uses. Workers are sorted by id. */
export interface Snapshot {
  readonly apiVersion: 1;
  readonly epoch: string;
  readonly seq: number;
  readonly generatedAt: Iso;
  readonly origin: DataOrigin;
  readonly workers: readonly Worker[];
}

/** api/events.ts IcathosEvent: the worker events the scene reacts to, with the fields it uses. */
export type IcathosEvent =
  | { readonly type: 'worker.hired'; readonly worker: Worker }
  | { readonly type: 'worker.state'; readonly workerId: string; readonly state: WorkerState }
  | { readonly type: 'worker.message'; readonly workerId: string; readonly text: string }
  | { readonly type: 'worker.left'; readonly workerId: string };

/** api/events.ts EventEnvelope. `seq` goes up by exactly 1 per event within an epoch. */
export interface EventEnvelope {
  readonly epoch: string;
  readonly seq: number;
  readonly at: Iso;
  readonly event: IcathosEvent;
}
