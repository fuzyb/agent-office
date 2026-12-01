import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapPlan } from '../../../shared/maps';
import { boxFootprint } from '../../../shared/maps/props';
import type { Collider, DeskView, Interactable } from '../types';
import { toon } from '../toon';
import type { IcathosMats, Part } from './assets';

// What the Icathos builder (./index.ts) builds with: the Kit it hands each part, what's in the way, every
// copy of a kind of asset as instanced meshes (and swapping in its model), where copies go, and the "+"
// over the free seats, all in one draw call.

export interface Kit {
  plan: MapPlan;
  group: THREE.Group;
  /** Merged into a few draw calls at the end: whatever never moves, and has no picture on it. */
  still: THREE.Group;
  colliders: Collider[];
  interactables: Interactable[];
  mats: IcathosMats;
  desks: Map<string, DeskView>;
  /** Materials of this map's own, freed with it (the toon ones are everyone's, cached). */
  owned: THREE.Material[];
  shadows: boolean;
}

/** Something `w` by `d` at (x, z), turned `rotY`, standing `top` high: in the way. */
export function collide(kit: Kit, x: number, z: number, w: number, d: number, rotY: number, top: number, extra: Partial<Collider> = {}) {
  const [minX, maxX, minZ, maxZ] = boxFootprint(x, z, w, d, rotY);
  kit.colliders.push({ minX, maxX, minZ, maxZ, top, ...extra });
}

export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

/** Every copy of one kind of asset, drawn as one instanced mesh per part: `at` is each copy's place. */
export class Instances {
  meshes: THREE.InstancedMesh[] = [];
  private shown: THREE.Matrix4[];
  private hiddenCopies = new Set<number>();
  private static hidden = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(
    private kit: Kit,
    parts: Part[],
    at: THREE.Matrix4[],
    private name: string,
  ) {
    this.shown = at;
    this.draw(parts);
  }

  /** One instanced mesh per part, every copy where it goes (the hidden ones put away). */
  private draw(parts: Part[]) {
    const { kit, shown } = this;
    this.meshes = parts.map((p) => {
      const m = new THREE.InstancedMesh(p.geo, p.mat, Math.max(1, shown.length));
      m.name = `icathos:${this.name}`;
      m.castShadow = p.shadow && kit.shadows;
      m.receiveShadow = kit.shadows;
      shown.forEach((mx, i) => m.setMatrixAt(i, this.hiddenCopies.has(i) ? Instances.hidden : mx));
      m.computeBoundingSphere();
      m.count = this.drawnCount();
      kit.group.add(m);
      return m;
    });
  }

  /** Draws its copies with `parts` instead (its model, once it has loaded): the old parts are freed. */
  replace(parts: Part[]) {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
      m.dispose();
    }
    this.draw(parts);
  }

  /**
   * How many copies to draw: up to the last one shown. The ones put away at the end (the overflow seats'
   * desks, after the regular ones) aren't drawn at all; one put away in the middle is drawn at no size.
   */
  private drawnCount(): number {
    let n = this.shown.length;
    while (n > 0 && this.hiddenCopies.has(n - 1)) n--;
    return n;
  }

  /** Shows copy `i`, or hides it (an overflow seat's desk, put away). */
  show(i: number, on: boolean) {
    if (on) this.hiddenCopies.delete(i);
    else this.hiddenCopies.add(i);
    const count = this.drawnCount();
    for (const m of this.meshes) {
      m.setMatrixAt(i, on ? this.shown[i] : Instances.hidden);
      m.instanceMatrix.needsUpdate = true;
      m.count = count;
    }
  }
}

/** An empty group placed and turned as `like` is: for what's merged into Kit.still from there. */
export function placedLike(like: THREE.Object3D): THREE.Group {
  const g = new THREE.Group();
  g.position.copy(like.position);
  g.rotation.copy(like.rotation);
  return g;
}

/** Where a copy goes: at (x, y, z), turned `rotY`, stretched by `scale`. */
export function placeAt(x: number, y: number, z: number, rotY = 0, scale: THREE.Vector3Like = { x: 1, y: 1, z: 1 }): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(scale.x, scale.y, scale.z));
}

/**
 * Where the "+" over a free seat goes: an empty group the office shows and hides (DeskView.vacancy).
 * Every "+" is drawn by one instanced mesh, from where those groups are and whether they're shown (see Markers).
 */
export function vacancyMarker(y: number): THREE.Group {
  const g = new THREE.Group();
  g.position.y = y;
  return g;
}

/** Every free seat's "+", in one draw call: each frame, one copy at each vacancy group that's showing. */
export class Markers {
  readonly mesh: THREE.InstancedMesh;

  constructor(
    group: THREE.Group,
    private seats: () => Iterable<DeskView>,
    count: number,
  ) {
    const plus = mergeGeometries([box(0.28, 0.08, 0.08), box(0.08, 0.28, 0.08)])!;
    this.mesh = new THREE.InstancedMesh(plus, toon('#7cf29a', { emissive: '#1f7a3a' }), Math.max(1, count));
    this.mesh.name = 'icathos:vacancy';
    this.mesh.count = 0;
    // They move about (bob, come and go): never culled as a whole, which costs one draw call at most.
    this.mesh.frustumCulled = false;
    group.add(this.mesh);
  }

  update() {
    let n = 0;
    for (const d of this.seats()) {
      if (d.def.station || !d.group.visible || !d.vacancy.visible) continue;
      d.vacancy.updateWorldMatrix(true, false);
      this.mesh.setMatrixAt(n++, d.vacancy.matrixWorld);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Clicks land on it, but it's never drawn (no draw call): what you aim at to use a desk. */
export const PICK = new THREE.MeshBasicMaterial({ visible: false });
