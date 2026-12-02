// Whether the board may say "live". Pure, no DOM. The same rule as the panels' (icathos/panels/
// sync-view.ts in the panels PRs; the two are folded together once both are on main):
// - "live" only with a snapshot AND exactly the store's `live`;
// - no snapshot: "connecting";
// - any other status, including one a later API might add: "resyncing";
// - a snapshot that goes backwards within its epoch (a late or stale reply): "resyncing", even if the
//   store says live. A new epoch restarts the sequence, so that is not a gap.
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot } from '../api/events.js';

export interface SyncGuard {
  shown(state: ReadonlySnapshot | null, status: unknown): SyncStatus;
}

export function createSyncGuard(): SyncGuard {
  let newest: { epoch: string; seq: number } | null = null;
  return {
    shown(state, status) {
      if (state === null) return 'connecting';
      if (status !== 'live') return 'resyncing';
      if (newest && state.epoch === newest.epoch && state.seq < newest.seq) return 'resyncing';
      newest = { epoch: state.epoch, seq: state.seq };
      return 'live';
    },
  };
}
