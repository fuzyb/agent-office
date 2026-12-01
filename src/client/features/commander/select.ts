/**
 * What a click in the commander view selects, on whichever map is up: a worker (a unit), or a desk or
 * anything else you can use, and the ring that marks it.
 */
import * as THREE from 'three';
import { noOutline } from '../../core/outline';
import type { Interactable } from '../../world/types';

/** The selection colour (lavender, from the Icathos palette). */
const RING_COLOR = '#C9B8FF';
/** How far up from the floor a click can land on something and still pick what stands there (meters): a desk top, a worker's head. */
const ABOVE = 2.6;
/** How close (meters, across the floor) a click must land to something you can use to pick it, when it didn't hit it outright. */
const NEAR = 1.4;

/** What's selected: something you can use (a desk, usually), and the worker at it if that's what was clicked. */
export interface Selection {
  it: Interactable | null;
  /** The worker clicked, which the ring follows about. */
  unit: THREE.Object3D | null;
  /** What the hint bar calls it, when it's a worker. */
  name?: string;
}

/** A worker on the floor that a click can land on: its model, and the desk it has. */
export interface Unit {
  root: THREE.Object3D;
  deskId: string;
  name: string;
}

/** Where to look for what a click selects (see pick). */
export interface PickWorld {
  /** The units on the floor. */
  units(): Iterable<Unit>;
  /** What a click can land on that's part of the map (its group, the dog, the court). */
  pickables(): THREE.Object3D[];
  /** Everything you can use where you are, a list each (see usable in input/pointer.ts). */
  usable(): (readonly Interactable[])[];
}

/** Which of `units` an object is part of, if any. */
function unitOf(o: THREE.Object3D | null, units: Map<THREE.Object3D, Unit>): Unit | undefined {
  for (; o; o = o.parent) {
    const u = units.get(o);
    if (u) return u;
  }
  return undefined;
}

/** Whether `o` and everything it's in are shown. */
function shown(o: THREE.Object3D | null): boolean {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** The interactable `o` (or something it's in) says it is, if any. */
function interactOf(o: THREE.Object3D | null): Interactable | undefined {
  for (; o; o = o.parent) if (o.userData.interact) return o.userData.interact as Interactable;
  return undefined;
}

/** The desk (or a board agent's kiosk) `deskId` among what there is to use. */
export function deskNamed(lists: (readonly Interactable[])[], deskId: string): Interactable | null {
  for (const list of lists) for (const it of list) if (it.deskId === deskId && (it.kind === 'desk' || it.kind === 'station')) return it;
  return null;
}

/**
 * The nearest thing to use to a point on the floor that a click landed on (desks first, by a little),
 * within NEAR of it or its own reach, whichever is less; and only on the level the click landed on.
 */
export function nearestTo(lists: (readonly Interactable[])[], p: { x: number; y: number; z: number }): Interactable | null {
  let best: Interactable | null = null;
  let bestScore = Infinity;
  for (const list of lists) {
    for (const it of list) {
      if (it.off) continue;
      const up = p.y - (it.y ?? 0);
      if (up < -0.5 || up > ABOVE) continue;
      const d = Math.hypot(it.x - p.x, it.z - p.z);
      if (d > Math.min(NEAR, Math.max(it.radius, 0.8))) continue;
      const score = d - (it.kind === 'desk' || it.kind === 'station' ? 0.4 : 0);
      if (score < bestScore) {
        best = it;
        bestScore = score;
      }
    }
  }
  return best;
}

/**
 * What a ray from the camera selects: the first thing it hits that's shown and under the cut (the
 * view's cutaway: nothing above it is drawn, so nothing above it is clicked). A worker selects itself
 * and its desk; anything that says what it is, that; and otherwise, what's nearest where it landed.
 * Null when it lands on nothing you can use.
 */
export function pick(ray: THREE.Raycaster, world: PickWorld, cut: number): Selection | null {
  const units = new Map<THREE.Object3D, Unit>();
  const roots: THREE.Object3D[] = [];
  for (const u of world.units()) {
    units.set(u.root, u);
    roots.push(u.root);
  }
  const lists = world.usable();
  for (const hit of ray.intersectObjects([...roots, ...world.pickables()], true)) {
    if (hit.point.y > cut || !shown(hit.object)) continue;
    const unit = unitOf(hit.object, units);
    if (unit) return { it: deskNamed(lists, unit.deskId), unit: unit.root, name: unit.name };
    const it = interactOf(hit.object);
    if (it && !it.off) return { it, unit: null };
    const near = nearestTo(lists, hit.point);
    return near ? { it: near, unit: null } : null;
  }
  return null;
}

/**
 * Where the commander view is looking, for what's drawn in detail only up close (the laptops' screens,
 * see ctx.view's focus): the worker selected, else the desk selected (`deskSpot` says where a desk
 * stands, if the map has it), else the middle of the view (`lookAt`). Written into `out`.
 */
export function focusOf(sel: Selection | null, deskSpot: (deskId: string, out: THREE.Vector3) => boolean, lookAt: { x: number; y: number; z: number }, out: THREE.Vector3): THREE.Vector3 {
  if (sel?.unit) return sel.unit.getWorldPosition(out);
  if (sel?.it?.deskId && deskSpot(sel.it.deskId, out)) return out;
  if (sel?.it) return out.set(sel.it.x, sel.it.y ?? lookAt.y, sel.it.z);
  return out.set(lookAt.x, lookAt.y, lookAt.z);
}

/** The ring under what's selected: flat on the floor, drawn over it, and never outlined. */
export class SelectionRing {
  readonly mesh: THREE.Mesh;
  private readonly at = new THREE.Vector3();

  constructor() {
    const mat = new THREE.MeshBasicMaterial({ color: RING_COLOR, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 48), mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.renderOrder = 10;
    this.mesh.visible = false;
    this.mesh.name = 'commander-selection';
    noOutline(this.mesh);
  }

  /**
   * Puts the ring under `sel` (hidden with nothing selected): round the worker, or the desk's own
   * spot. `deskAt` is where a desk stands, if the map has it. `pulse` (0 for none) breathes it a little.
   */
  place(sel: Selection | null, deskAt: (deskId: string, out: THREE.Vector3) => boolean, pulse: number) {
    const m = this.mesh;
    m.visible = !!sel && (!!sel.unit || !!sel.it);
    if (!sel || !m.visible) return;
    let radius = 1.1;
    if (sel.unit) {
      sel.unit.getWorldPosition(this.at);
      radius = 0.7;
    } else if (!(sel.it?.deskId && deskAt(sel.it.deskId, this.at))) {
      const it = sel.it!;
      this.at.set(it.x, it.y ?? 0, it.z);
      radius = THREE.MathUtils.clamp(it.radius * 0.6, 0.6, 1.6);
    }
    m.position.set(this.at.x, this.at.y + 0.04, this.at.z);
    m.scale.setScalar(radius * (1 + pulse));
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
