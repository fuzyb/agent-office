// TEMPORARY, until fuzyb/agent-office#21 merges: the scene's stand-in for the contract's ClientStore
// (icathos/api/client.ts), driven by the local fixture. When #21 merges, the map reads ClientStore instead and
// this file goes. It follows the contract's promises so the scene is already written for them:
//
// - Read-only: every snapshot it holds is deep-frozen, and each event makes a new one (copy, fold, freeze).
// - Order: a snapshot, then events of the same epoch with seq exactly +1. An old or duplicate event is ignored.
// - Status: `connecting` until the first snapshot, `live` while events follow on, `resyncing` after a gap or a
//   foreign epoch. While resyncing nothing applies, not even a duplicate or an in-order-looking push: only the
//   next snapshot (the resync's answer) makes it live again. The map shows anything but live as NOT live.
import type { EventEnvelope, Snapshot, Worker } from './api-temporary.js';

export type FeedStatus = 'connecting' | 'live' | 'resyncing';

export interface FeedState {
  /** Deep-frozen; null until the first snapshot. */
  readonly snapshot: Snapshot | null;
  readonly status: FeedStatus;
}

export type Change = { kind: 'snapshot' } | { kind: 'event'; envelope: EventEnvelope } | { kind: 'status' };

export interface FeedStore {
  readonly state: FeedState;
  applySnapshot(s: Snapshot): void;
  /** Apply one event. Returns false if it was ignored (old, duplicate, not live, or a gap, which starts a resync). */
  applyEvent(e: EventEnvelope): boolean;
  subscribe(fn: (state: FeedState, change: Change) => void): () => void;
  worker(id: string): Worker | undefined;
}

/** Freeze an object graph in place (plain data only) and return it. */
export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Fold one worker event into a snapshot, returning a new frozen one (the inputs are never changed). */
export function fold(s: Snapshot, e: EventEnvelope): Snapshot {
  const next = structuredClone(s) as Mutable<Snapshot>;
  let workers = next.workers as Worker[];
  const ev = e.event;
  switch (ev.type) {
    case 'worker.hired':
      workers = [...workers.filter((w) => w.id !== ev.worker.id), structuredClone(ev.worker)];
      workers.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // the contract keeps workers sorted by id
      break;
    case 'worker.state':
      workers = workers.map((w) => (w.id === ev.workerId ? { ...w, state: ev.state } : w));
      break;
    case 'worker.message':
      workers = workers.map((w) => (w.id === ev.workerId ? { ...w, lastMessage: ev.text } : w));
      break;
    case 'worker.left':
      workers = workers.filter((w) => w.id !== ev.workerId);
      break;
  }
  next.workers = workers;
  next.seq = e.seq;
  next.generatedAt = e.at;
  return deepFreeze(next);
}

export function createFeedStore(): FeedStore {
  let state: FeedState = { snapshot: null, status: 'connecting' };
  const listeners = new Set<(s: FeedState, c: Change) => void>();
  const set = (next: FeedState, c: Change) => {
    state = deepFreeze({ ...next });
    for (const fn of listeners) fn(state, c);
  };

  return {
    get state() {
      return state;
    },
    applySnapshot(s) {
      if (s.apiVersion !== 1) throw new Error(`icathos: API version ${s.apiVersion} is not 1`);
      set({ snapshot: deepFreeze(structuredClone(s)), status: 'live' }, { kind: 'snapshot' });
    },
    applyEvent(e) {
      const snap = state.snapshot;
      if (!snap || state.status !== 'live') return false;
      if (e.epoch === snap.epoch && e.seq <= snap.seq) return false;
      if (e.epoch !== snap.epoch || e.seq !== snap.seq + 1) {
        set({ snapshot: snap, status: 'resyncing' }, { kind: 'status' });
        return false;
      }
      set({ snapshot: fold(snap, e), status: 'live' }, { kind: 'event', envelope: e });
      return true;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    worker(id) {
      return state.snapshot?.workers.find((w) => w.id === id);
    },
  };
}
