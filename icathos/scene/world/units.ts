// The units on the map, kept in step with the feed: one hooded figure per unit, walking to its station when
// it joins or moves and out by the gate when it leaves. Its ring and visor show its state from the feed; its
// station lights up with that state once it is there, and goes dark when it leaves.
import * as THREE from 'three';
import type { Snapshot, Unit } from '../feed/contract.js';
import { STATE_COLOR, shownState } from '../palette.js';
import { arrive, leave, placement, standPoint, walkTo, type Placement, type Walk } from '../walk.js';
import type { StationVisual } from './stations.js';
import { createUnitMesh, type UnitMesh } from './unit-mesh.js';

interface Tracked {
  unit: Unit;
  mesh: UnitMesh;
  walk: Walk | null;
  rest: [number, number];
  last: Placement;
  gone: boolean;
}

export interface UnitsLayer {
  group: THREE.Group;
  /** Bring the map in line with the feed's state (call after every snapshot or event). */
  sync(snapshot: Snapshot, now: number, opening: boolean): void;
  update(now: number, reducedMotion: boolean): void;
  select(id: string | null): void;
  readonly selected: string | null;
  /** Whether a unit can be selected: on the map and not walking out. */
  canSelect(id: string): boolean;
  /** The unit under a normalised device point, if any. */
  pick(raycaster: THREE.Raycaster): string | null;
  /** World position of a unit's head (for its label and speech bubble). */
  anchor(id: string): THREE.Vector3 | null;
  ids(): string[];
}

export function createUnitsLayer(stations: StationVisual[]): UnitsLayer {
  const group = new THREE.Group();
  group.name = 'units';
  const tracked = new Map<string, Tracked>();
  let selected: string | null = null;

  const refreshStations = () => {
    // a station shows the state of the unit standing at it; otherwise it is idle
    const lit = new Map<string, Unit>();
    for (const t of tracked.values()) if (!t.gone && t.last.arrived && !t.walk?.leaving && t.unit.station) lit.set(t.unit.station, t.unit);
    for (const s of stations) {
      const u = lit.get(s.id);
      // only Stage 2's three states light a station; any other (paused: Stage 3) leaves it idle
      const next = u ? shownState(u.state) : null;
      if (s.state !== next) s.setState(next);
    }
  };

  const layer: UnitsLayer = {
    group,
    get selected() {
      return selected;
    },
    sync(snapshot, now, opening) {
      const present = new Set(snapshot.units.map((u) => u.id));
      for (const u of snapshot.units) {
        let t = tracked.get(u.id);
        if (!t) {
          const mesh = createUnitMesh(u.provider, u.role);
          mesh.root.name = `unit-${u.id}`;
          mesh.hitbox.userData.unitId = u.id;
          group.add(mesh.root);
          const rest = standPoint(u.station);
          // on opening the map, units are already at their stations; later arrivals walk in from the gate
          const walk = opening ? null : arrive(u.station, now);
          t = { unit: u, mesh, walk, rest, last: placement(walk, rest, now, false), gone: false };
          tracked.set(u.id, t);
        } else if (u.station !== t.unit.station) {
          t.rest = standPoint(u.station);
          t.walk = walkTo(t.last.at, t.rest, now);
        }
        t.unit = u;
        const shown = shownState(u.state);
        t.mesh.setStateColor(shown ? STATE_COLOR[shown] : null);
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
          group.remove(t.mesh.root);
          tracked.delete(id);
          continue;
        }
        if (p.arrived && t.walk && !t.walk.leaving) t.walk = null;
        t.mesh.root.position.set(p.at[0], 0, p.at[1]);
        t.mesh.body.rotation.y = Math.atan2(p.dir[0], p.dir[1]);
        // the gait (and a slow breath at rest): motion only, never a state
        const bob = reducedMotion ? 0 : p.walking ? Math.abs(Math.sin(p.walked * Math.PI * 2.2)) * 0.05 : Math.sin(now * 1.6 + id.length) * 0.006;
        t.mesh.body.position.y = bob;
        t.mesh.body.rotation.z = reducedMotion || !p.walking ? 0 : Math.sin(p.walked * Math.PI * 2.2) * 0.05;
        t.mesh.setSelected(selected === id);
      }
      refreshStations();
    },
    canSelect(id) {
      const t = tracked.get(id);
      return Boolean(t && !t.walk?.leaving);
    },
    select(id) {
      selected = id && layer.canSelect(id) ? id : null;
      for (const [k, t] of tracked) t.mesh.setSelected(k === selected);
    },
    pick(raycaster) {
      const hits = raycaster.intersectObjects(
        [...tracked.values()].filter((t) => !t.walk?.leaving).map((t) => t.mesh.hitbox),
        false,
      );
      return (hits[0]?.object.userData.unitId as string | undefined) ?? null;
    },
    anchor(id) {
      const t = tracked.get(id);
      if (!t) return null;
      return new THREE.Vector3(t.mesh.root.position.x, t.mesh.body.position.y, t.mesh.root.position.z);
    },
    ids() {
      return [...tracked.keys()];
    },
  };
  return layer;
}
