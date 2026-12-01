// The renderer's copy of the feed's state: a snapshot, then events applied strictly in order.
//
// - Read-only: every snapshot the store holds or hands out is a deep-frozen copy. Each event produces a new
//   snapshot (copy, fold, freeze); nothing is changed in place, so a renderer that tried to mutate one would
//   throw at once. The Backend contract (icathos/api, #21) makes the same promise, so the scene is already
//   written for it.
// - Status: `connecting` until the first snapshot, `live` while events follow on, `resyncing` after a gap.
//   While resyncing, nothing applies (not even a duplicate or an in-order-looking push): only the next
//   snapshot (the resync's answer) makes the store live again. The map shows resyncing as NOT live.
// Pure, tested.
import { FEED_VERSION, type FeedEvent, type Snapshot, type Unit } from './contract.js';

export type FeedStatus = 'connecting' | 'live' | 'resyncing';

export interface FeedState {
  /** Deep-frozen; null until the first snapshot. */
  readonly snapshot: Snapshot | null;
  readonly status: FeedStatus;
}

export type Change = { kind: 'snapshot' } | { kind: 'event'; event: FeedEvent } | { kind: 'status' };

export interface FeedStore {
  readonly state: FeedState;
  applySnapshot(s: Snapshot): void;
  /** Apply one event. Returns false if it was ignored (old, duplicate, not live, or a gap, which starts a resync). */
  applyEvent(e: FeedEvent): boolean;
  subscribe(fn: (state: FeedState, change: Change) => void): () => void;
  unit(id: string): Unit | undefined;
}

/** Freeze an object graph in place (plain data only) and return it. */
export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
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
      if (s.version !== FEED_VERSION) throw new Error(`icathos: feed version ${s.version} is not ${FEED_VERSION}`);
      set({ snapshot: deepFreeze(structuredClone(s)), status: 'live' }, { kind: 'snapshot' });
    },
    applyEvent(e) {
      const snap = state.snapshot;
      if (!snap || state.status !== 'live') return false;
      if (e.seq <= snap.seq) return false;
      if (e.seq !== snap.seq + 1) {
        set({ snapshot: snap, status: 'resyncing' }, { kind: 'status' });
        return false;
      }
      const next = structuredClone(snap) as Snapshot; // an unfrozen working copy
      reduce(next, e);
      next.seq = e.seq;
      next.at = e.at;
      set({ snapshot: deepFreeze(next), status: 'live' }, { kind: 'event', event: e });
      return true;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    unit(id) {
      return state.snapshot?.units.find((u) => u.id === id);
    },
  };
}

/** Fold one event into a working copy of a snapshot (never a stored one: those are frozen). */
export function reduce(s: Snapshot, e: FeedEvent): void {
  const unit = (id: string) => s.units.find((u) => u.id === id);
  switch (e.type) {
    case 'unit.joined':
      s.units = s.units.filter((u) => u.id !== e.unit.id).concat(structuredClone(e.unit));
      break;
    case 'unit.left':
      s.units = s.units.filter((u) => u.id !== e.unitId);
      break;
    case 'unit.state': {
      const u = unit(e.unitId);
      if (u) u.state = e.state;
      break;
    }
    case 'unit.station': {
      const u = unit(e.unitId);
      if (u) u.station = e.station;
      break;
    }
    case 'unit.task': {
      const u = unit(e.unitId);
      if (u) u.task = e.task ? { ...e.task } : null;
      break;
    }
    case 'unit.message': {
      const u = unit(e.unitId);
      if (u) {
        u.lastMessage = { ...e.message };
        if (e.log) u.log = [...u.log, ...e.log].slice(-6);
      }
      break;
    }
    case 'usage':
      s.usage = s.usage.filter((x) => x.provider !== e.usage.provider).concat(structuredClone(e.usage));
      break;
    case 'district':
      s.districts = s.districts.some((d) => d.id === e.district.id) ? s.districts.map((d) => (d.id === e.district.id ? { ...e.district } : d)) : [...s.districts, { ...e.district }];
      break;
    case 'approvals':
      s.approvalsPending = e.pending;
      break;
    case 'channel.message':
      s.channel = [...s.channel, { ...e.message }].slice(-20);
      break;
  }
}
