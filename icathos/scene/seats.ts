// Which workstation each worker stands at: SCENE-LOCAL placement, not a desk assigned by the runtime. The feed
// has no desk for a worker, so the scene picks one for display only; it is never a state, never sent anywhere,
// and nothing shown implies the runtime chose it. A worker keeps its desk while it is on the map; a desk frees the
// moment its worker leaves; a newcomer takes the first free desk going round the obelisk from s1 (seatOrder).
// Workers beyond the desks have none and wait inside the gate. Pure, tested.
import { OBELISK, STATIONS } from './layout.js';

/** The desks in the order they fill: round the obelisk, starting at s1. */
export function seatOrder(): string[] {
  const angle = (st: (typeof STATIONS)[number]) => Math.atan2(st.stand[1] - OBELISK.j, st.stand[0] - OBELISK.i);
  const start = angle(STATIONS[0]);
  const turn = (st: (typeof STATIONS)[number]) => (angle(st) - start + 4 * Math.PI) % (2 * Math.PI);
  return [...STATIONS].sort((a, b) => turn(a) - turn(b)).map((st) => st.id);
}

/** The next seating: `prev` updated for the workers present now, in their feed order. */
export function assignSeats(prev: ReadonlyMap<string, string | null>, workerIds: readonly string[], stations: readonly string[]): Map<string, string | null> {
  const next = new Map<string, string | null>();
  const taken = new Set<string>();
  for (const id of workerIds) {
    const seat = prev.get(id);
    if (seat && !taken.has(seat)) {
      next.set(id, seat);
      taken.add(seat);
    }
  }
  for (const id of workerIds) {
    if (next.has(id) && next.get(id) !== null) continue;
    const free = stations.find((s) => !taken.has(s)) ?? null;
    next.set(id, free);
    if (free) taken.add(free);
  }
  return next;
}
