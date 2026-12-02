// Whether the panels may say "live". Pure, no DOM.
//
// The rule (the Claude Chief and Backend, 2026-12-01): the panels never show "live" while the feed has
// an unresolved gap, whatever the final API does (`epoch` and `seq`). The panels can't see the event
// stream, so they never claim more than the store does, and they fail closed:
// - "live" only when the store reports exactly `live` AND there is a snapshot to show;
// - no snapshot yet: "connecting" (no figures at all);
// - a snapshot with any other status, including one a later API might add: "resyncing", which shows
//   the last synced figures dimmed and labelled "not live";
// - a snapshot that goes BACKWARDS within the same epoch (a lower `seq` than one already shown, as a
//   late or stale reply would): "resyncing", even if the store says live. A new epoch means the
//   server restarted and its sequence numbers start again, so that is not a gap.
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';

/** What the guard reads of a snapshot: its stream position. The v1 snapshot and the track stream's both have one. */
type Positioned = Pick<Snapshot, 'epoch' | 'seq'>;

export function shownSync(state: Positioned | null, status: unknown): SyncStatus {
  if (state === null) return 'connecting';
  return status === 'live' ? 'live' : 'resyncing';
}

export interface SyncGuard {
  /** What the panels may show for this snapshot and status; remembers the newest position shown live. */
  shown(state: Positioned | null, status: unknown): SyncStatus;
}

export function createSyncGuard(): SyncGuard {
  let newest: { epoch: string; seq: number } | null = null;
  return {
    shown(state, status) {
      const basic = shownSync(state, status);
      if (basic !== 'live' || state === null) return basic;
      if (newest && state.epoch === newest.epoch && state.seq < newest.seq) return 'resyncing';
      newest = { epoch: state.epoch, seq: state.seq };
      return 'live';
    },
  };
}
