import * as THREE from 'three';
import { toon } from '../../world/toon';

// The code stack in the scene: a stack of stone tablets beside the island's obelisk, as tall as the
// floor's code would be printed out (a foot of paper is six tablets, 1.2 m), with a glowing cyan slab at
// every whole foot, and a burst of light off the top when it passes one. Two instanced meshes, whatever
// the height, and the burst's points only while it's on.

/** A tablet's size (m): across, deep, thick. */
export const TABLET = { width: 1.5, depth: 1.0, height: 0.2 } as const;
/** How many tablets stand for a foot of paper. */
export const TABLETS_PER_FOOT = 6;
/** The tallest a stack is drawn (12 m: a 10-foot stack of paper), whatever's printed. */
export const MAX_TABLETS = 60;
/** How long a burst lasts (s), and its sparks. */
const BURST_S = 1.4;
const SPARKS = 40;

/** How many tablets `feet` of paper come to: at least one for anything counted, at most MAX_TABLETS. */
export function tabletsFor(feet: number): number {
  if (!(feet > 0)) return 0;
  return Math.min(MAX_TABLETS, Math.max(1, Math.round(feet * TABLETS_PER_FOOT)));
}

/** A small fixed wobble for tablet `i`, so the stack looks laid by hand: always the same for the same tablet. */
function wobble(i: number): { turn: number; dx: number; dz: number } {
  const r = (k: number) => {
    const x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453;
    return x - Math.floor(x) - 0.5;
  };
  return { turn: r(1) * 0.22, dx: r(2) * 0.1, dz: r(3) * 0.1 };
}

export class TabletStack {
  readonly group = new THREE.Group();
  private tablets: THREE.InstancedMesh;
  private markers: THREE.InstancedMesh;
  private sparks: THREE.Points;
  private velocities = new Float32Array(SPARKS * 3);
  private burstLeft = 0;
  private shown = -1;

  constructor() {
    this.group.name = 'codestack';
    const slab = new THREE.BoxGeometry(TABLET.width, TABLET.height * 0.92, TABLET.depth);
    this.tablets = new THREE.InstancedMesh(slab, toon('#d8c39a'), MAX_TABLETS);
    this.tablets.castShadow = this.tablets.receiveShadow = true;
    this.tablets.count = 0;
    const band = new THREE.BoxGeometry(TABLET.width * 1.04, TABLET.height * 0.35, TABLET.depth * 1.04);
    const glow = new THREE.MeshBasicMaterial({ color: '#2fd3e8', toneMapped: false });
    glow.userData.outlineParameters = { visible: false };
    this.markers = new THREE.InstancedMesh(band, glow, Math.ceil(MAX_TABLETS / TABLETS_PER_FOOT));
    this.markers.count = 0;
    const pos = new THREE.BufferGeometry();
    pos.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3));
    const sparkMat = new THREE.PointsMaterial({ color: '#7ff3ff', size: 0.22, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    sparkMat.userData.outlineParameters = { visible: false };
    this.sparks = new THREE.Points(pos, sparkMat);
    this.sparks.visible = false;
    this.sparks.frustumCulled = false;
    for (const o of [this.tablets, this.markers, this.sparks]) o.raycast = () => {};
    this.group.add(this.tablets, this.markers, this.sparks);
  }

  /** How tall the stack stands (m). */
  get height(): number {
    return this.tablets.count * TABLET.height;
  }

  /** Stands `feet` of paper's worth of tablets. */
  set(feet: number) {
    const n = tabletsFor(feet);
    if (n === this.shown) return;
    this.shown = n;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < n; i++) {
      const w = wobble(i);
      m.compose(new THREE.Vector3(w.dx, (i + 0.5) * TABLET.height, w.dz), q.setFromAxisAngle(up, w.turn), one);
      this.tablets.setMatrixAt(i, m);
    }
    this.tablets.count = n;
    this.tablets.instanceMatrix.needsUpdate = true;
    this.tablets.computeBoundingSphere();
    // A glowing band at the top of each whole foot's tablets.
    const feetShown = Math.floor(n / TABLETS_PER_FOOT);
    for (let k = 0; k < feetShown; k++) {
      const i = (k + 1) * TABLETS_PER_FOOT - 1;
      const w = wobble(i);
      m.compose(new THREE.Vector3(w.dx, (i + 1) * TABLET.height - TABLET.height * 0.2, w.dz), q.setFromAxisAngle(up, w.turn), one);
      this.markers.setMatrixAt(k, m);
    }
    this.markers.count = feetShown;
    this.markers.instanceMatrix.needsUpdate = true;
    this.markers.computeBoundingSphere();
  }

  /** A burst of sparks off the top of the stack: it's passed another whole foot. */
  burst() {
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const top = this.height;
    for (let i = 0; i < SPARKS; i++) {
      const a = (i / SPARKS) * Math.PI * 2 + Math.sin(i * 7.3) * 0.3;
      const out = 1.2 + ((i * 37) % 10) / 10;
      this.velocities.set([Math.cos(a) * out, 2.2 + ((i * 53) % 10) / 6, Math.sin(a) * out], i * 3);
      pos.setXYZ(i, 0, top, 0);
    }
    pos.needsUpdate = true;
    this.burstLeft = BURST_S;
    this.sparks.visible = true;
  }

  /** Moves a burst on; `dt` in seconds. */
  update(dt: number) {
    if (this.burstLeft <= 0) return;
    this.burstLeft -= dt;
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < SPARKS; i++) {
      this.velocities[i * 3 + 1] -= 3.5 * dt;
      pos.setXYZ(i, pos.getX(i) + this.velocities[i * 3] * dt, pos.getY(i) + this.velocities[i * 3 + 1] * dt, pos.getZ(i) + this.velocities[i * 3 + 2] * dt);
    }
    pos.needsUpdate = true;
    (this.sparks.material as THREE.PointsMaterial).opacity = Math.max(0, this.burstLeft / BURST_S);
    if (this.burstLeft <= 0) this.sparks.visible = false;
  }

  /** Whether a burst is going. */
  bursting(): boolean {
    return this.burstLeft > 0;
  }
}
