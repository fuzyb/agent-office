// Ordered, versioned events and the one reducer that folds them into a snapshot.
//
// The server and every client run the same `applyEvent`, so the map and the board can never
// disagree about state: a client's state is always `snapshot + events[seq+1 ..]`.

import type {
  Blocker, FactSource, Iso, ProviderUsage, Snapshot, Task, TaskId, Worker, WorkerId, WorkerState,
} from './model.js';

export type IcathosEvent =
  /** A worker was hired and sits at its station. */
  | { type: 'worker.hired'; worker: Worker }
  /** A worker's reported state changed (hooks, a command, or the office noticing silence). */
  | { type: 'worker.state'; workerId: WorkerId; state: WorkerState; source: FactSource; blocker: Blocker | null }
  /** The worker's task link changed. `null` unlinks it. */
  | { type: 'worker.task'; workerId: WorkerId; taskId: TaskId | null }
  /** The worker said something (last message for the card and bubble). */
  | { type: 'worker.message'; workerId: WorkerId; text: string }
  /** The worker was sent home; it leaves the map. */
  | { type: 'worker.left'; workerId: WorkerId }
  /** A task was created or changed (full replacement, so no partial merges to get wrong). */
  | { type: 'task.upserted'; task: Task }
  | { type: 'task.removed'; taskId: TaskId }
  /** A provider's usage readout changed (full replacement). */
  | { type: 'usage.updated'; usage: ProviderUsage };

export type IcathosEventType = IcathosEvent['type'];

/** An event with its position in the stream. `seq` increases by exactly 1 per event within an epoch. */
export interface EventEnvelope {
  epoch: string;
  seq: number;
  at: Iso;
  event: IcathosEvent;
}

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return [...list.filter((x) => x.id !== item.id), item].sort(byId);
}

function patchWorker(list: Worker[], id: WorkerId, patch: (w: Worker) => Worker): Worker[] {
  return list.map((w) => (w.id === id ? patch(w) : w));
}

/**
 * Fold one event into a snapshot and return the new snapshot (the input is not mutated).
 * Throws if the envelope is out of order or from another epoch: callers must resync instead
 * of applying it (see `ClientStore`).
 */
export function applyEvent(snap: Snapshot, env: EventEnvelope): Snapshot {
  if (env.epoch !== snap.epoch) throw new Error(`event epoch ${env.epoch} does not match snapshot epoch ${snap.epoch}`);
  if (env.seq !== snap.seq + 1) throw new Error(`event seq ${env.seq} does not follow snapshot seq ${snap.seq}`);
  const e = env.event;
  let { workers, tasks, usage } = snap;
  switch (e.type) {
    case 'worker.hired':
      workers = upsert(workers, e.worker);
      break;
    case 'worker.state':
      workers = patchWorker(workers, e.workerId, (w) => ({
        ...w,
        state: e.state,
        // A repeated report of the same state keeps its original "since".
        stateSince: w.state === e.state ? w.stateSince : env.at,
        stateSource: e.source,
        blocker: e.blocker,
      }));
      break;
    case 'worker.task':
      workers = patchWorker(workers, e.workerId, (w) => ({ ...w, taskId: e.taskId }));
      break;
    case 'worker.message':
      workers = patchWorker(workers, e.workerId, (w) => ({ ...w, lastMessage: e.text }));
      break;
    case 'worker.left':
      workers = workers.filter((w) => w.id !== e.workerId);
      break;
    case 'task.upserted':
      tasks = upsert(tasks, e.task);
      break;
    case 'task.removed':
      tasks = tasks.filter((t) => t.id !== e.taskId);
      break;
    case 'usage.updated':
      usage = [...usage.filter((u) => u.provider !== e.usage.provider), e.usage]
        .sort((a, b) => (a.provider < b.provider ? -1 : 1));
      break;
    default: {
      const never: never = e;
      throw new Error(`unknown event ${(never as { type: string }).type}`);
    }
  }
  return { ...snap, seq: env.seq, generatedAt: env.at, workers, tasks, usage };
}
