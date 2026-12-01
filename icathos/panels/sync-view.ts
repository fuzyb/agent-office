// Whether the panels may say "live". Pure, no DOM.
//
// The rule (the Claude Chief, 2026-12-01): the panels must never show "live" while the feed has an
// uncovered gap, whatever the final API does. The panels can't see the event stream, so they never
// claim more than the store does, and they fail closed:
// - "live" only when the store reports exactly `live` AND there is a snapshot to show;
// - no snapshot yet: "connecting" (no figures at all);
// - a snapshot with any other status, including one a later API might add: "resyncing", which shows
//   the last synced figures dimmed and labelled "not live".
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';

export function shownSync(state: Snapshot | null, status: unknown): SyncStatus {
  if (state === null) return 'connecting';
  return status === 'live' ? 'live' : 'resyncing';
}
