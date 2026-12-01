// The renderer's copy of the feed's state: a snapshot, then events applied strictly in order.
// A duplicate or old event is ignored; a gap (a missed event) stops applying and asks for a new snapshot,
// so the map never shows a state the backend did not send. Pure, tested.
import { FEED_VERSION, type FeedEvent, type Snapshot, type Unit } from './contract.js';

export interface FeedState {
  snapshot: Snapshot | null;
  /** Set after a gap: events are ignored until the next snapshot. */
  needsResync: boolean;
}

export type Change = { kind: 'snapshot' } | { kind: 'event'; event: FeedEvent };

export interface FeedStore {
  readonly state: FeedState;
  applySnapshot(s: Snapshot): void;
  /** Apply one event. Returns false if it was ignored (old, duplicate, or after a gap). */
  applyEvent(e: FeedEvent): boolean;
  subscribe(fn: (state: FeedState, change: Change) => void): () => void;
  unit(id: string): Unit | undefined;
}

export function createFeedStore(): FeedStore {
  const state: FeedState = { snapshot: null, needsResync: false };
  const listeners = new Set<(s: FeedState, c: Change) => void>();
  const emit = (c: Change) => {
    for (const fn of listeners) fn(state, c);
  };

  const store: FeedStore = {
    state,
    applySnapshot(s) {
      if (s.version !== FEED_VERSION) throw new Error(`icathos: feed version ${s.version} is not ${FEED_VERSION}`);
      state.snapshot = structuredClone(s);
      state.needsResync = false;
      emit({ kind: 'snapshot' });
    },
    applyEvent(e) {
      const snap = state.snapshot;
      if (!snap || state.needsResync) return false;
      if (e.seq <= snap.seq) return false;
      if (e.seq !== snap.seq + 1) {
        state.needsResync = true;
        return false;
      }
      reduce(snap, e);
      snap.seq = e.seq;
      snap.at = e.at;
      emit({ kind: 'event', event: e });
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
  return store;
}

/** Fold one event into a snapshot, in place. */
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
