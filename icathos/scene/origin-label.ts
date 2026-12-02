// The map's origin label: where the data comes from, and, for live data, whether it is live right now. Pure.
//
// Live data is labelled green "● Agent Office (live, read-only)" ONLY while the feed's status is live and there is
// a live snapshot. Before the office first answers it says "connecting", and while the link is down or after a gap
// until the resync completes it says "resyncing · not live", neutral, never green. Fixture data is labelled with
// its own origin label where asked (the app page leaves that to the panels).
import type { SyncStatus } from '../api/client.js';

export interface OriginLabel {
  hidden: boolean;
  text: string;
  /** Green, "live": only with a live snapshot and a live status. */
  live: boolean;
  state: 'live' | 'connecting' | 'resyncing' | 'fixture' | 'none';
}

export const LIVE_CONNECTING = 'Agent Office: connecting · not live';
export const LIVE_RESYNCING = 'Agent Office: resyncing · not live';

export function originLabel(
  mode: 'fixture' | 'live',
  origin: { readonly kind: string; readonly label: string } | null,
  status: SyncStatus,
  showFixture: boolean,
): OriginLabel {
  if (mode === 'live' || origin?.kind === 'live') {
    if (status === 'live' && origin?.kind === 'live') return { hidden: false, text: `● ${origin.label}`, live: true, state: 'live' };
    if (status === 'connecting') return { hidden: false, text: LIVE_CONNECTING, live: false, state: 'connecting' };
    return { hidden: false, text: LIVE_RESYNCING, live: false, state: 'resyncing' };
  }
  if (origin?.kind === 'fixture' && showFixture) return { hidden: false, text: origin.label, live: false, state: 'fixture' };
  return { hidden: true, text: '', live: false, state: 'none' };
}
