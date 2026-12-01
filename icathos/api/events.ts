// Ordered, versioned events and the one reducer that folds them into a snapshot.
//
// The server and every client run the same `applyEvent`, so the map and the board can never
// disagree about state: a client's state is always `snapshot + events[seq+1 ..]`.

import type {
  Blocker, FactSource, Iso, ProviderUsage, Snapshot, Task, TaskId, Worker, WorkerId, WorkerState,
} from './model.js';
import { own, type DeepReadonly } from './own.js';

// Task links (`Worker.taskId` ↔ `Task.ownerWorkerId`) change ONLY through `link.set`, and the
// reducer reconciles both sides in that one event, so the link invariant holds after every
// event, not just at the end of a batch. Hiring, upserting, leaving and removing never create
// a link; leaving and removing clear the other side's half.

export type IcathosEvent =
  /** A worker was hired and sits at its station, with no task linked yet (see `link.set`). */
  | { type: 'worker.hired'; worker: Omit<Worker, 'taskId'> }
  /** A worker's reported state changed (hooks, a command, or the office noticing silence). */
  | { type: 'worker.state'; workerId: WorkerId; state: WorkerState; source: FactSource; blocker: Blocker | null }
  /**
   * Set a current link, displacing whatever conflicts with it:
   * - worker + task: the worker's previous task and the task's previous owner are unlinked, then the two are linked;
   * - worker + null: the worker's task (if any) loses its owner;
   * - null + task: the task's owner (if any) loses its task.
   */
  | { type: 'link.set'; workerId: WorkerId | null; taskId: TaskId | null }
  /** The worker said something (last message for the card and bubble). */
  | { type: 'worker.message'; workerId: WorkerId; text: string }
  /** The worker was sent home; it leaves the map, and its task loses its owner. */
  | { type: 'worker.left'; workerId: WorkerId }
  /** A task was created or changed (full replacement of everything except its owner link). */
  | { type: 'task.upserted'; task: Omit<Task, 'ownerWorkerId'> }
  /** A task was removed; its owner loses its current task. */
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

export type ReadonlySnapshot = DeepReadonly<Snapshot>;
export type ReadonlyEnvelope = DeepReadonly<EventEnvelope>;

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
 * Fold one event into a snapshot and return the new snapshot: a detached, deep-frozen copy
 * that shares no object with either input, so neither input can later change it.
 * Throws if the envelope is out of order or from another epoch: callers must resync instead
 * of applying it (see `ClientStore`).
 */
export function applyEvent(snapshot: ReadonlySnapshot | Snapshot, envelope: ReadonlyEnvelope | EventEnvelope): ReadonlySnapshot {
  if (envelope.epoch !== snapshot.epoch) throw new Error(`event epoch ${envelope.epoch} does not match snapshot epoch ${snapshot.epoch}`);
  if (envelope.seq !== snapshot.seq + 1) throw new Error(`event seq ${envelope.seq} does not follow snapshot seq ${snapshot.seq}`);
  // Work on plain copies; `own` below freezes and detaches the result.
  const snap = JSON.parse(JSON.stringify(snapshot)) as Snapshot;
  const env = JSON.parse(JSON.stringify(envelope)) as EventEnvelope;
  const e = env.event;
  let { workers, tasks, usage } = snap;
  switch (e.type) {
    case 'worker.hired': {
      // Re-hiring an existing id replaces it; any link it had is dropped on both sides.
      tasks = tasks.map((t) => (t.ownerWorkerId === e.worker.id ? { ...t, ownerWorkerId: null } : t));
      workers = upsert(workers, { ...e.worker, taskId: null });
      break;
    }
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
    case 'link.set': {
      const worker = e.workerId === null ? undefined : workers.find((w) => w.id === e.workerId);
      const task = e.taskId === null ? undefined : tasks.find((t) => t.id === e.taskId);
      if (e.workerId !== null && !worker) throw new Error(`link.set: no worker ${e.workerId}`);
      if (e.taskId !== null && !task) throw new Error(`link.set: no task ${e.taskId}`);
      // Unlink everything that touches either side (the displaced halves), then link the pair.
      const clearWorkers = new Set<string>();
      const clearTasks = new Set<string>();
      if (worker) { clearWorkers.add(worker.id); if (worker.taskId) clearTasks.add(worker.taskId); }
      if (task) { clearTasks.add(task.id); if (task.ownerWorkerId) clearWorkers.add(task.ownerWorkerId); }
      workers = workers.map((w) => (clearWorkers.has(w.id) ? { ...w, taskId: null } : w));
      tasks = tasks.map((t) => (clearTasks.has(t.id) ? { ...t, ownerWorkerId: null } : t));
      if (worker && task) {
        workers = patchWorker(workers, worker.id, (w) => ({ ...w, taskId: task.id }));
        tasks = tasks.map((t) => (t.id === task.id ? { ...t, ownerWorkerId: worker.id } : t));
      }
      break;
    }
    case 'worker.message':
      workers = patchWorker(workers, e.workerId, (w) => ({ ...w, lastMessage: e.text }));
      break;
    case 'worker.left':
      workers = workers.filter((w) => w.id !== e.workerId);
      tasks = tasks.map((t) => (t.ownerWorkerId === e.workerId ? { ...t, ownerWorkerId: null } : t));
      break;
    case 'task.upserted': {
      const owner = tasks.find((t) => t.id === e.task.id)?.ownerWorkerId ?? null;
      tasks = upsert(tasks, { ...e.task, ownerWorkerId: owner });
      break;
    }
    case 'task.removed':
      tasks = tasks.filter((t) => t.id !== e.taskId);
      workers = workers.map((w) => (w.taskId === e.taskId ? { ...w, taskId: null } : w));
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
  return own({ ...snap, seq: env.seq, generatedAt: env.at, workers, tasks, usage });
}

/**
 * Violations of the link invariant (see `Worker.taskId`), in plain words; empty when consistent.
 * Adapters keep this empty after every event batch; clients may use it as a sanity check.
 */
export function linkProblems(snap: ReadonlySnapshot | Snapshot): string[] {
  const problems: string[] = [];
  const tasks = new Map(snap.tasks.map((t) => [t.id, t]));
  const workers = new Map(snap.workers.map((w) => [w.id, w]));
  for (const w of snap.workers) {
    if (w.taskId === null) continue;
    const t = tasks.get(w.taskId);
    if (!t) problems.push(`worker ${w.id} links missing task ${w.taskId}`);
    else if (t.ownerWorkerId !== w.id) problems.push(`worker ${w.id} links task ${t.id}, whose owner is ${t.ownerWorkerId ?? 'nobody'}`);
  }
  for (const t of snap.tasks) {
    if (t.ownerWorkerId === null) continue;
    const w = workers.get(t.ownerWorkerId);
    if (!w) problems.push(`task ${t.id} is owned by missing worker ${t.ownerWorkerId}`);
    else if (w.taskId !== t.id) problems.push(`task ${t.id} is owned by ${w.id}, whose current task is ${w.taskId ?? 'none'}`);
  }
  return problems;
}
