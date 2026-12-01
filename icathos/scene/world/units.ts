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
import { assignSeats, seatOrder } from '../seats.js';
import { arrive, leave, placement, standPoint, walkTo, type Placement, type Walk } from '../walk.js';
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
  /** Its desk (s1..s6), or null when every desk is taken. */
  station: string | null;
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
  const SEAT_ORDER = seatOrder();

  const refreshStations = () => {
    // a station shows the state of the unit standing at it; otherwise it is idle
    const lit = new Map<string, Worker>();
    for (const t of tracked.values()) if (t.last.arrived && !t.walk?.leaving && t.station) lit.set(t.station, t.unit);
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
          const rest = standPoint(station);
          // on a snapshot, units are already at their desks; later arrivals walk in from the gate
          const walk = opening ? null : arrive(station, now);
          t = { unit: u, station, slot, hitbox, walk, rest, last: placement(walk, rest, now, false) };
          tracked.set(u.id, t);
        } else if (station !== t.station) {
          t.station = station;
          t.rest = standPoint(station);
          t.walk = walkTo(t.last.at, t.rest, now);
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
        const p = placement(t.walk, t.rest, now, reducedMotion);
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
  };
  return layer;
}
