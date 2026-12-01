// TEMPORARY, until fuzyb/agent-office#21 merges: the scene's stand-in for the contract's ClientStore
// (icathos/api/client.ts), driven by the local fixture. When #21 merges, the map reads ClientStore instead and
// this file goes. It follows the contract's promises so the scene is already written for them:
//
// - Read-only: every snapshot it holds is deep-frozen, and each event makes a new one (copy, fold, freeze).
// - Order: a snapshot, then events of the same epoch with seq exactly +1. An old or duplicate event is ignored.
// - Status: `connecting` until the first snapshot, `live` while events follow on, `resyncing` after a gap or a
//   foreign epoch. Every request for a snapshot (connect, or a resync after a gap) has an id, as the contract's
//   `hello` does; ONLY the snapshot answering that id ends it. While connecting or resyncing nothing applies, not
//   even a duplicate, an in-order-looking push, or a snapshot answering an older request. The map shows anything
//   but live as NOT live.
import type { EventEnvelope, Snapshot, Worker } from './api-temporary.js';

export type FeedStatus = 'connecting' | 'live' | 'resyncing';

export interface FeedState {
  /** Deep-frozen; null until the first snapshot. */
  readonly snapshot: Snapshot | null;
  readonly status: FeedStatus;
  /** The id of the snapshot request waiting for its answer; null when live. */
  readonly pending: string | null;
}

export type Change = { kind: 'snapshot' } | { kind: 'event'; envelope: EventEnvelope } | { kind: 'status' };

export interface FeedStore {
  readonly state: FeedState;
  /** Ask for a snapshot (on connect or reconnect): returns the request id its answer must carry. */
  connect(): string;
  /** A snapshot answering request `replyTo`. Returns false (and changes nothing) unless it answers the pending one. */
  receiveSnapshot(replyTo: string, s: Snapshot): boolean;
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
  let state: FeedState = { snapshot: null, status: 'connecting', pending: null };
  let nextId = 1;
  const request = (status: FeedStatus) => {
    const id = `r${nextId++}`;
    set({ snapshot: state.snapshot, status, pending: id }, { kind: 'status' });
    return id;
  };
  const listeners = new Set<(s: FeedState, c: Change) => void>();
  const set = (next: FeedState, c: Change) => {
    state = deepFreeze({ ...next });
    for (const fn of listeners) fn(state, c);
  };

  return {
    get state() {
      return state;
    },
    connect() {
      return request(state.snapshot ? 'resyncing' : 'connecting');
    },
    receiveSnapshot(replyTo, s) {
      if (replyTo !== state.pending) return false; // not the answer we are waiting for
      if (s.apiVersion !== 1) throw new Error(`icathos: API version ${s.apiVersion} is not 1`);
      set({ snapshot: deepFreeze(structuredClone(s)), status: 'live', pending: null }, { kind: 'snapshot' });
      return true;
    },
    applyEvent(e) {
      const snap = state.snapshot;
      if (!snap || state.status !== 'live') return false;
      if (e.epoch === snap.epoch && e.seq <= snap.seq) return false;
      if (e.epoch !== snap.epoch || e.seq !== snap.seq + 1) {
        request('resyncing');
        return false;
      }
      set({ snapshot: fold(snap, e), status: 'live', pending: null }, { kind: 'event', envelope: e });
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
