// Stand-ups at the war table, as the map reads them: only from the track stream's stand-up records (icathos/api/
// track.ts, track v2), which come from a REAL source (the office's meeting room: a meeting a person called, with
// seats and a status). Nothing here is ever made from a clock, a schedule or a guess: no record, no gathering.
//
// - Not in the feed (no track stream, or one whose `feeds.standups` isn't true, as with a live office today): no
//   gathering, and the table says so.
// - In the feed: the earliest-started running stand-up gathers at the one war table. Its seats are taken in the
//   record's own order (the head of the table first); a seat whose worker isn't on the map stays empty (an empty
//   place, never someone else); seats beyond the table's places stay at their desks.
// Pure, tested.
import type { DeepReadonly } from '../api/own.js';
import { standUpsNow, type ReadonlyTrackSnapshot, type StandUp } from '../api/track.js';
import { TABLE_SEATS } from './layout.js';

export interface Gathering {
  /** Whether the track stream reports stand-ups at all (false: "not in the feed yet"). */
  inFeed: boolean;
  /** The stand-up at the table now, or null. */
  standUp: DeepReadonly<StandUp> | null;
  /** Worker id → its place at the table (an index into TABLE_SEATS). */
  places: ReadonlyMap<string, number>;
  /** Other stand-ups running at the same time: the map has one table, so they aren't drawn (said in `caption`). */
  others: number;
}

export const NOT_IN_FEED = 'Stand-ups: not in the feed yet';

/** No track stream, or nothing reported: nobody gathers. */
export const NO_GATHERING: Gathering = { inFeed: false, standUp: null, places: new Map(), others: 0 };

/** Who stands where at the war table now, from the track stream and the workers on the map. */
export function gatheringOf(track: ReadonlyTrackSnapshot | null, onMap: ReadonlySet<string>, places = TABLE_SEATS.length): Gathering {
  if (!track) return NO_GATHERING;
  const now = standUpsNow(track);
  if (now.kind !== 'known') return NO_GATHERING;
  const running = [...now.running].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.id < b.id ? -1 : 1));
  const standUp = running[0] ?? null;
  const seated = new Map<string, number>();
  if (standUp) {
    standUp.seats.slice(0, places).forEach((seat, n) => {
      if (seat.workerId !== null && onMap.has(seat.workerId) && !seated.has(seat.workerId)) seated.set(seat.workerId, n);
    });
  }
  return { inFeed: true, standUp, places: seated, others: Math.max(0, running.length - 1) };
}

/** The line over the war table: what's gathered there, or that stand-ups aren't in the feed; null when there's nothing to say. */
export function caption(g: Gathering): string | null {
  if (!g.inFeed) return NOT_IN_FEED;
  const s = g.standUp;
  if (!s) return null;
  const round = s.round !== null && s.rounds !== null ? ` · round ${s.round} of ${s.rounds}` : '';
  const more = g.others ? ` · ${g.others} more running elsewhere` : '';
  return `War table: ${s.title}${round}${more}`;
}
