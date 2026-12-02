// The units on the map, kept in step with the feed: one hooded figure per worker, drawn by the Art desk's unit
// crowd (icathos/assets/units.ts, #28: provider cloak, role mark, visor and status ring), walking to its desk when
// it joins and out by the gate when it leaves. Desks are SCENE-LOCAL placement (seats.ts), not assigned by the
// runtime: the feed has no desk for a worker, and nothing here implies it chose one. The ring and visor show the
// worker's state from the feed (working, needs you, done; any other state a dim visor and no ring, as the kit
// draws it); its station lights up with that state once it is there, and goes dark when it leaves. Feed data is
// read-only here: nothing is ever written back to a worker or a snapshot.
import * as THREE from 'three';
import type { ReadonlySnapshot } from '../../api/events.js';
import type { Worker as ApiWorker } from '../../api/model.js';
import type { DeepReadonly } from '../../api/own.js';
import { ROLES, UNIT, createUnitCrowd, type Role } from '../../assets/units.js';
import { shownState } from '../palette.js';
import { GATE, TABLE_SEATS, WAR_TABLE } from '../layout.js';
import type { Point } from '../paths.js';
import { assignSeats, seatOrder } from '../seats.js';
import { REST_DIR, arrive, facing, leave, placement, standPoint, walkTo, type Placement, type Walk } from '../walk.js';

const TABLE_CENTRE: Point = [WAR_TABLE.i + WAR_TABLE.w / 2, WAR_TABLE.j + WAR_TABLE.d / 2];
import type { StationVisual } from './stations.js';

type Worker = DeepReadonly<ApiWorker>;

/** How many units the map draws at once (the crowd's capacity). */
export const MAX_UNITS = 24;

/**
 * The kit's role mark for a worker's role (free text in the contract). The kit has four marks; a role it has no
 * mark for (for example "developer") wears the builder's, which is the nearest.
 */
export function roleMark(role: string): Role {
  const r = role.trim().toLowerCase();
  return (ROLES as readonly string[]).includes(r) ? (r as Role) : 'builder';
}

interface Tracked {
  unit: Worker;
  /** Its desk (s1..s6), or null when every desk is taken. Kept while it is away at the war table. */
  station: string | null;
  /** Its place at the war table (an index into TABLE_SEATS) while a stand-up it sits at runs, else null. */
  place: number | null;
  /** The way it faces when it gets there. */
  restDir: Point;
  /** Its slot in the crowd. */
  slot: number;
  /** An invisible target for clicks (the crowd is instanced). */
  hitbox: THREE.Mesh;
  walk: Walk | null;
  rest: [number, number];
  last: Placement;
}

export interface UnitsLayer {
  group: THREE.Group;
  /** Bring the map in line with the feed's state (call after every snapshot or event). */
  sync(snapshot: ReadonlySnapshot, now: number, opening: boolean): void;
  update(now: number, reducedMotion: boolean): void;
  select(id: string | null): void;
  readonly selected: string | null;
  /** Whether a unit can be selected: on the map and not walking out. */
  canSelect(id: string): boolean;
  /** The unit under a normalised device point, if any. */
  pick(raycaster: THREE.Raycaster): string | null;
  /** The desk the scene placed a unit at (scene-local placement, never from the runtime), or null. */
  sceneDesk(id: string): string | null;
  /** World position of a unit's feet (for its label and speech bubble). */
  anchor(id: string): THREE.Vector3 | null;
  ids(): string[];
  /**
   * Who stands at the war table now (worker id → place, from standups.ts `gatheringOf`): they walk there, and walk
   * back to their desks when they're no longer in it. Call whenever the track stream or the workers change.
   */
  gather(places: ReadonlyMap<string, number>, now: number): void;
  /** A unit's place at the war table, or null (also while it walks back). */
  placeOf(id: string): number | null;
  /** Units standing at the war table now: arrived, in place order. */
  atTable(): string[];
}

export function createUnitsLayer(stations: StationVisual[]): UnitsLayer {
  const group = new THREE.Group();
  group.name = 'units';
  const crowd = createUnitCrowd(MAX_UNITS);
  group.add(crowd);
  const hitGeometry = new THREE.CylinderGeometry(0.4, 0.4, UNIT.height + 0.3, 8);
  hitGeometry.translate(0, (UNIT.height + 0.3) / 2, 0);
  const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
  const tracked = new Map<string, Tracked>();
  const freeSlots = Array.from({ length: MAX_UNITS }, (_, n) => n);
  let selected: string | null = null;
  let seats = new Map<string, string | null>();
  let places: ReadonlyMap<string, number> = new Map();
  const SEAT_ORDER = seatOrder();

  /** Where a unit should be: its place at the war table during a stand-up, else its desk; and how it faces there. */
  const target = (t: Pick<Tracked, 'station' | 'place'>): { rest: Point; dir: Point } => {
    if (t.place !== null && TABLE_SEATS[t.place]) {
      const at = TABLE_SEATS[t.place];
      return { rest: [at[0], at[1]], dir: facing(at, TABLE_CENTRE) };
    }
    return { rest: standPoint(t.station), dir: REST_DIR };
  };
  /** Send a unit to where it should be now, from wherever it is (a walk only when that changed). */
  const retarget = (t: Tracked, now: number) => {
    const next = target(t);
    t.restDir = next.dir;
    if (next.rest[0] === t.rest[0] && next.rest[1] === t.rest[1]) return;
    t.rest = next.rest;
    t.walk = walkTo(t.last.at, t.rest, now);
  };

  const refreshStations = () => {
    // a station shows the state of the unit standing at it; otherwise it is idle (also while its unit is at the table)
    const lit = new Map<string, Worker>();
    for (const t of tracked.values()) if (t.last.arrived && !t.walk?.leaving && t.station && t.place === null) lit.set(t.station, t.unit);
    for (const s of stations) {
      const u = lit.get(s.id);
      // only Stage 2's three states light a station; any other (paused: Stage 3) leaves it idle
      const next = u ? shownState(u.state) : null;
      if (s.state !== next) s.setState(next);
    }
  };

  const draw = (t: Tracked) => {
    t.hitbox.position.set(t.last.at[0], 0, t.last.at[1]);
    crowd.set(t.slot, {
      provider: t.unit.provider,
      role: roleMark(t.unit.role),
      state: t.unit.state, // the kit shows a ring only for working, needs you and done
      selected: selected === t.unit.id,
      x: t.last.at[0],
      z: t.last.at[1],
      facing: Math.atan2(t.last.dir[0], t.last.dir[1]),
    });
  };

  const layer: UnitsLayer = {
    group,
    get selected() {
      return selected;
    },
    sync(snapshot, now, opening) {
      const present = new Set(snapshot.workers.map((u) => u.id));
      seats = assignSeats(seats, snapshot.workers.map((u) => u.id), SEAT_ORDER);
      for (const u of snapshot.workers) {
        const station = seats.get(u.id) ?? null;
        let t = tracked.get(u.id);
        if (!t) {
          const slot = freeSlots.shift();
          if (slot === undefined) continue; // more workers than the map draws; the rest are not shown
          const hitbox = new THREE.Mesh(hitGeometry, hitMaterial);
          hitbox.name = `unit-${u.id}`;
          hitbox.userData.unitId = u.id;
          group.add(hitbox);
          const place = places.get(u.id) ?? null;
          const { rest, dir } = target({ station, place });
          // on a snapshot, units are already where they are; later arrivals walk in from the gate
          const walk = opening ? null : place === null ? arrive(station, now) : walkTo([GATE[0], GATE[1]], rest, now);
          t = { unit: u, station, place, restDir: dir, slot, hitbox, walk, rest, last: placement(walk, rest, now, false, dir) };
          tracked.set(u.id, t);
        } else if (station !== t.station) {
          t.station = station;
          retarget(t, now);
        }
        t.unit = u;
        draw(t);
      }
      for (const [id, t] of tracked) {
        if (!present.has(id) && !t.walk?.leaving) {
          t.walk = leave(t.last.at, now);
          if (selected === id) selected = null;
        }
      }
      refreshStations();
    },
    update(now, reducedMotion) {
      for (const [id, t] of tracked) {
        const p = placement(t.walk, t.rest, now, reducedMotion, t.restDir);
        t.last = p;
        if (t.walk?.leaving && p.arrived) {
          crowd.unset(t.slot);
          freeSlots.push(t.slot);
          freeSlots.sort((a, b) => a - b);
          group.remove(t.hitbox);
          tracked.delete(id);
          continue;
        }
        if (p.arrived && t.walk && !t.walk.leaving) t.walk = null;
        draw(t);
      }
      // the rings' motion (transforms only); still with reduced motion
      crowd.update(reducedMotion ? 0 : now);
      refreshStations();
    },
    canSelect(id) {
      const t = tracked.get(id);
      return Boolean(t && !t.walk?.leaving);
    },
    select(id) {
      selected = id && layer.canSelect(id) ? id : null;
      for (const t of tracked.values()) draw(t);
    },
    pick(raycaster) {
      const hits = raycaster.intersectObjects(
        [...tracked.values()].filter((t) => !t.walk?.leaving).map((t) => t.hitbox),
        false,
      );
      return (hits[0]?.object.userData.unitId as string | undefined) ?? null;
    },
    sceneDesk(id) {
      return tracked.get(id)?.station ?? null;
    },
    anchor(id) {
      const t = tracked.get(id);
      return t ? new THREE.Vector3(t.last.at[0], 0, t.last.at[1]) : null;
    },
    ids() {
      return [...tracked.keys()];
    },
    gather(next, now) {
      places = new Map(next);
      for (const [id, t] of tracked) {
        if (t.walk?.leaving) continue;
        const place = places.get(id) ?? null;
        if (place === t.place) continue;
        t.place = place;
        retarget(t, now);
        draw(t);
      }
      refreshStations();
    },
    placeOf(id) {
      return tracked.get(id)?.place ?? null;
    },
    atTable() {
      return [...tracked.values()]
        .filter((t) => t.place !== null && !t.walk && t.last.arrived)
        .sort((a, b) => (a.place ?? 0) - (b.place ?? 0))
        .map((t) => t.unit.id);
    },
  };
  return layer;
}
