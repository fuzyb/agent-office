/**
 * Every laptop's body drawn together: one instanced mesh per part (the base, the keyboard, the trackpad,
 * the lid and its sticker) for all of them, instead of five meshes, and two shadows, per laptop. Each
 * laptop still has its own groups (its root on the desk, its lid on the hinge: see laptop.ts), which the
 * office places, opens, shuts and shrinks as before; once a frame (sync) each part of each laptop takes its
 * place from them. Only the screen, with its own terminal on it, stays a mesh of each laptop's own.
 *
 * Twenty laptops were about 135 draw calls a frame (100 meshes, their outlines and 40 shadows); batched
 * they're 5, plus 2 shadows, plus the screens that are drawn (see Laptop.update's `shown`). The parts
 * skip the toon outline: three's OutlineEffect works out an outline's offset without the instance's own
 * place, so an instanced part's outline would be drawn in the wrong spot.
 */
import * as THREE from 'three';
import { roundedBox, toon } from '../../world/toon';

/** The most laptops there can be at once (the instanced meshes are made this big once). */
const MAX = 128;

/** A laptop as the batch sees it: where its base and its lid are. */
export interface Batched {
  readonly root: THREE.Object3D;
  readonly lid: THREE.Object3D;
}

interface Part {
  mesh: THREE.InstancedMesh;
  /** Where it sits on the laptop (on its base, or on its lid). */
  local: THREE.Matrix4;
  onLid: boolean;
}

const at = (x: number, y: number, z: number, rx = 0, ry = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, 0)), new THREE.Vector3(1, 1, 1));

export class LaptopBatch {
  /** What to put in the scene. */
  readonly group = new THREE.Group();
  private readonly parts: Part[];
  private readonly laptops = new Set<Batched>();
  private readonly m = new THREE.Matrix4();
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(private readonly scene: THREE.Object3D) {
    this.group.name = 'laptop-batch';
    const shell = toon('#c9ced6');
    // The same shapes and places as a laptop's own (see Laptop's constructor, which these replace).
    const part = (geo: THREE.BufferGeometry, mat: THREE.Material, local: THREE.Matrix4, onLid: boolean, shadow: boolean): Part => {
      const mesh = new THREE.InstancedMesh(geo, mat, MAX);
      mesh.count = 0;
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      // Its copies are all over the floor: never culled as one.
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return { mesh, local, onLid };
    };
    this.parts = [
      part(roundedBox(0.78, 0.035, 0.52, 0.04), shell, at(0, 0.018, 0.02), false, true),
      part(new THREE.BoxGeometry(0.66, 0.006, 0.24), toon('#2b2d42'), at(0, 0.037, 0), false, false),
      part(new THREE.BoxGeometry(0.2, 0.004, 0.11), toon('#aab1bb'), at(0, 0.037, 0.19), false, false),
      part(roundedBox(0.78, 0.025, 0.5, 0.04), shell, at(0, 0.25, 0, Math.PI / 2), true, true),
      part(new THREE.CircleGeometry(0.07, 20), toon('#ff8a5b'), at(0, 0.27, -0.014, 0, Math.PI), true, false),
    ];
    // No toon outline on the instanced parts (see the top of the file).
    for (const p of this.parts) p.mesh.userData.outlineParameters = { visible: false };
  }

  add(l: Batched) {
    this.laptops.add(l);
  }

  remove(l: Batched) {
    this.laptops.delete(l);
  }

  /** How many laptops it's drawing (for the checks). */
  get size(): number {
    return this.laptops.size;
  }

  /** Puts every part of every laptop that's in the scene and shown where its laptop is now. Once a frame, after they've moved. */
  sync() {
    let n = 0;
    for (const l of this.laptops) {
      if (n >= MAX || !this.shown(l.root)) continue;
      l.root.updateWorldMatrix(true, true);
      for (const p of this.parts) p.mesh.setMatrixAt(n, this.m.multiplyMatrices((p.onLid ? l.lid : l.root).matrixWorld, p.local));
      n++;
    }
    for (const p of this.parts) {
      // The ones past the count aren't drawn; the last one that was is cleared, so nothing stale lingers.
      if (n < p.mesh.count) for (let i = n; i < p.mesh.count; i++) p.mesh.setMatrixAt(i, this.hidden);
      p.mesh.count = n;
      p.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Whether `o` is in the scene and shown: every one of its parents up to the scene is visible. */
  private shown(o: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      if (!p.visible) return false;
      if (p === this.scene) return true;
    }
    return false;
  }
}
