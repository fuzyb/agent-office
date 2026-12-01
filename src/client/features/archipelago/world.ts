/**
 * The archipelago's scene: every floor's island at once, floating in the dark, joined by dotted bridges
 * of light. Its own scene (drawn instead of the floor you're on: see ctx.view's scene), with its own
 * lights and no shadows, so none of the office is drawn while it's up.
 *
 * Every kind of thing is ONE instanced mesh, however many floors there are: each part of I2's island and
 * obelisk (world/icathos/assets.ts, where the real models will go), the crystals over the obelisks (in
 * each floor's status colour), the little figures for its workers (in theirs), the bridges' dots and the
 * stars. About ten draw calls for the lot.
 */
import * as THREE from 'three';
import { CRYSTAL_Y, crystal, icathosMats, island, obelisk, type Part } from '../../world/icathos/assets';
import { BASE_RADIUS, STATE, bridges, figures, type Island } from './layout';

/** The most of each kind there can be (floors, figures, dots): the instanced meshes are made this big once. */
const MAX_ISLANDS = 64;
const MAX_FIGURES = MAX_ISLANDS * 12;
const MAX_DOTS = 2400;
/** The bridges' dots: how far apart, and how big. */
const DOT_STEP = 1.6;
const DOT_SIZE = 0.28;
/** The palette: I2's blockout greys, the plan's navy for the sky and cyan for the bridges. */
const PALETTE = { stone: '#9a9a9f', floor: '#7d7d84', trim: '#5c5c63', glow: '#2fd3e8' };
const SKY = '#1c1b29';
const SELECT = '#c9b8ff';
const FIGURE_COLOR = { 'needs-you': '#ef476f', working: '#2fd3e8', idle: '#d8c39a' } as const;

/** Copies of one part, one per island: its geometry and material, stretched to each island's size. */
function instanced(part: Part, max: number): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(part.geo, part.mat, max);
  m.count = 0;
  m.frustumCulled = false;
  return m;
}

export class ArchipelagoScene {
  readonly scene = new THREE.Scene();
  /** The islands' tops, which a click lands on (instance i is island i). */
  readonly pickable: THREE.InstancedMesh;
  private readonly mats = icathosMats(PALETTE);
  private readonly islandParts: THREE.InstancedMesh[];
  private readonly obeliskParts: THREE.InstancedMesh[];
  private readonly crystals: THREE.InstancedMesh;
  private readonly figures: THREE.InstancedMesh;
  private readonly dots: THREE.InstancedMesh;
  private readonly ring: THREE.Mesh;
  private islands: Island[] = [];
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly color = new THREE.Color();

  constructor() {
    const scene = this.scene;
    scene.background = new THREE.Color(SKY);
    scene.add(new THREE.HemisphereLight('#e8f4ff', '#20202c', 2.2), new THREE.AmbientLight('#ffffff', 0.35));
    const sun = new THREE.DirectionalLight('#fff1d6', 1.6);
    sun.position.set(-30, 60, 40);
    scene.add(sun);
    // Stars: one draw call, a sphere of points well behind everything.
    const stars = new Float32Array(1500 * 3);
    for (let i = 0; i < 1500; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(260 + Math.random() * 40);
      stars.set([v.x, v.y * 0.6 - 40, v.z], i * 3);
    }
    const starGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(stars, 3));
    scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: '#cfe8ff', size: 1.6, sizeAttenuation: false })));

    this.islandParts = island(this.mats).map((p) => instanced(p, MAX_ISLANDS));
    this.pickable = this.islandParts[0];
    this.obeliskParts = obelisk(this.mats).map((p) => instanced(p, MAX_ISLANDS));
    this.crystals = instanced({ geo: crystal(), mat: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), shadow: false }, MAX_ISLANDS);
    this.figures = instanced({ geo: new THREE.CapsuleGeometry(0.42, 0.7, 3, 8).translate(0, 0.77, 0), mat: new THREE.MeshToonMaterial({ color: '#ffffff' }), shadow: false }, MAX_FIGURES);
    this.dots = instanced({ geo: new THREE.SphereGeometry(DOT_SIZE, 8, 6), mat: new THREE.MeshBasicMaterial({ color: '#2fd3e8', toneMapped: false }), shadow: false }, MAX_DOTS);
    scene.add(...this.islandParts, ...this.obeliskParts, this.crystals, this.figures, this.dots);
    // The ring round the floor you're on.
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.93, 1, 64), new THREE.MeshBasicMaterial({ color: SELECT, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.visible = false;
    scene.add(this.ring);
  }

  /** The islands as laid out (see layout.ts), the same order as the instances. */
  get list(): readonly Island[] {
    return this.islands;
  }

  /** Lays the islands out anew: on a new list of floors, or new counts on them. `current` is the floor you're on. */
  set(islands: Island[], current: string | null) {
    this.islands = islands.slice(0, MAX_ISLANDS);
    const { m4, q, v, s, color } = this;
    q.identity();
    let figureCount = 0;
    this.islands.forEach((isl, i) => {
      // The island part is 2 by 2: stretched to the island's size; its depth grows a little with it.
      const k = isl.radius;
      m4.compose(v.set(isl.x, 0, isl.z), q, s.set(k, 0.6 + k / BASE_RADIUS / 2, k));
      for (const part of this.islandParts) part.setMatrixAt(i, m4);
      // The obelisk at the island's back corner, its crystal over it in the floor's colour.
      const ox = isl.x - k * 0.55;
      const oz = isl.z - k * 0.55;
      m4.compose(v.set(ox, 0, oz), q, s.set(0.8, 0.8, 0.8));
      for (const part of this.obeliskParts) part.setMatrixAt(i, m4);
      m4.compose(v.set(ox, CRYSTAL_Y * 0.8, oz), q, s.set(1.3, 1.3, 1.3));
      this.crystals.setMatrixAt(i, m4);
      this.crystals.setColorAt(i, color.set(STATE[isl.state].color));
      // A figure for each worker (up to a dozen), in rows across the island's front.
      const people = figures(isl.floor);
      people.forEach((state, j) => {
        if (figureCount >= MAX_FIGURES) return;
        const cols = Math.min(4, people.length);
        const col = j % cols;
        const row = Math.floor(j / cols);
        const fx = isl.x + (col - (cols - 1) / 2) * (k * 0.42);
        const fz = isl.z + k * 0.1 + row * (k * 0.3) - 0.2;
        m4.compose(v.set(fx, 0, fz), q, s.set(1, 1, 1));
        this.figures.setMatrixAt(figureCount, m4);
        this.figures.setColorAt(figureCount, color.set(FIGURE_COLOR[state]));
        figureCount++;
      });
    });
    // The bridges: a dotted line of light from edge to edge.
    let dotCount = 0;
    for (const [a, b] of bridges(this.islands)) {
      const A = this.islands[a];
      const B = this.islands[b];
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const len = Math.hypot(dx, dz);
      const from = A.radius * 0.95;
      const to = len - B.radius * 0.95;
      for (let t = from; t <= to && dotCount < MAX_DOTS; t += DOT_STEP) {
        m4.compose(v.set(A.x + (dx / len) * t, 0.2, A.z + (dz / len) * t), q, s.set(1, 1, 1));
        this.dots.setMatrixAt(dotCount++, m4);
      }
    }
    const n = this.islands.length;
    for (const part of [...this.islandParts, ...this.obeliskParts, this.crystals]) {
      part.count = n;
      part.instanceMatrix.needsUpdate = true;
      if (part.instanceColor) part.instanceColor.needsUpdate = true;
      part.computeBoundingSphere();
    }
    this.figures.count = figureCount;
    this.figures.instanceMatrix.needsUpdate = true;
    if (this.figures.instanceColor) this.figures.instanceColor.needsUpdate = true;
    this.dots.count = dotCount;
    this.dots.instanceMatrix.needsUpdate = true;
    const here = this.islands.find((isl) => isl.floor.id === current);
    this.ring.visible = !!here;
    if (here) {
      this.ring.position.set(here.x, 0.15, here.z);
      this.ring.scale.setScalar(here.radius * 1.55);
    }
  }

  /** Turns the crystals and pulses the floors that need you; nothing moves when `still`. */
  update(t: number, still: boolean) {
    const { m4, q, v, s } = this;
    this.islands.forEach((isl, i) => {
      const k = isl.radius;
      const bob = still ? 0 : Math.sin(t * 1.6 + i) * 0.25;
      const pulse = still || isl.state !== 'needs-you' ? 1 : 1 + Math.abs(Math.sin(t * 4)) * 0.35;
      q.setFromAxisAngle(v.set(0, 1, 0), still ? 0 : t * 0.8 + i);
      m4.compose(v.set(isl.x - k * 0.55, CRYSTAL_Y * 0.8 + bob, isl.z - k * 0.55), q, s.setScalar(1.3 * pulse));
      this.crystals.setMatrixAt(i, m4);
    });
    this.crystals.instanceMatrix.needsUpdate = true;
  }

  /** The island (its index) a ray lands on, if any. */
  pick(ray: THREE.Raycaster): number | null {
    const hit = ray.intersectObject(this.pickable, false)[0];
    return hit?.instanceId ?? null;
  }
}
