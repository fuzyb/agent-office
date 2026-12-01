// Hooded units: the workers, as the mockup draws them (a cloaked figure 36 px tall and 22 px wide at the hem,
// a dark face in the hood at 30 px with a visor bar in the state colour), in the Claude (#d9774f) or the Codex
// (#3fb8a8) cloak, with a small role mark on the chest and a status ring at the feet (rings.ts).
//
// - createUnit(spec): one unit as its own Object3D, for close-ups and the preview;
// - createUnitCrowd(capacity): any number of units as instanced meshes, 17 draw calls however many there are;
//   set(index, spec) places and dresses each one, update(t) animates their rings.
//
// Origin: the unit's feet, facing +z (rotate with `facing`). Everything is shared palette materials.
import * as THREE from 'three';
import { glowFadeMaterial } from './fx.js';
import { PX, Parts, prismFromRings, fan, box } from './geometry.js';
import { material } from './materials.js';
import { PROVIDER_KEY, type PaletteKey, type Provider } from './palette.js';
import {
  RING,
  RING_KEY,
  RING_STATES,
  createStatusRing,
  dashGeometry,
  ringGeometry,
  ringMaterial,
  ringMotion,
  ringStateFor,
  rippleGeometry,
  updateStatusRing,
  type RingState,
} from './rings.js';

export type Role = 'chief' | 'builder' | 'reviewer' | 'designer';
export const ROLES: readonly Role[] = ['chief', 'builder', 'reviewer', 'designer'];

/** The role marks: a small glowing glyph on the chest. */
export const ROLE_KEY: Record<Role, PaletteKey> = { chief: 'gold', builder: 'cyan', reviewer: 'violet', designer: 'cyanPale' };

/** The mockup's unit, in world units. */
export const UNIT = {
  height: 36 * PX,
  /** 22 px across at the hem on the artboard: a circle of 11 / (34 sqrt 2), widened by 6.5% because a
   *  10-sided hem with folds is narrower on screen than the circle round it. */
  hem: (11 / (34 * Math.SQRT2)) * 1.065,
  /** The face's centre: 30 px up. */
  face: 30 * PX,
  /** The visor: 32 px up, 8 px wide. */
  visor: 31 * PX,
} as const;

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A ring of points round the body at height y, radius r; the hem (folds) alternates radii; `back` pulls it to -z. */
function bodyRing(n: number, y: number, r: number, folds = 0, back = 0): THREE.Vector3[] {
  return Array.from({ length: n }, (_, k) => {
    const a = (k / n) * Math.PI * 2 + Math.PI / n;
    const rr = r * (folds && k % 2 ? 1 - folds : 1);
    return V(Math.cos(a) * rr, y, Math.sin(a) * rr - back);
  });
}

/** The radius of the robe's front (+z) at height y, so marks sit on its surface. */
function frontAt(y: number): number {
  const p = [...PROFILE, { y: UNIT.height, r: 0, back: 0.05, folds: 0 }]; // up to the hood's point
  y = Math.min(Math.max(y, 0), UNIT.height);
  for (let k = 0; k < p.length - 1; k++) {
    if (y >= p[k].y && y <= p[k + 1].y) {
      const f = (y - p[k].y) / (p[k + 1].y - p[k].y);
      return p[k].r + (p[k + 1].r - p[k].r) * f - (p[k].back + (p[k + 1].back - p[k].back) * f);
    }
  }
  return 0;
}

/** The robe from hem to hood, as rings: flared hem with folds, waist, shoulders, then the hood to its point. */
const PROFILE = [
  { y: 0, r: UNIT.hem, back: 0, folds: 0.1 },
  { y: 0.28, r: UNIT.hem * 0.8, back: 0, folds: 0.06 },
  { y: 0.5, r: UNIT.hem * 0.64, back: 0, folds: 0 },
  { y: 24 * PX, r: UNIT.hem * 0.66, back: 0, folds: 0 }, // the shoulders, 24 px up, 14 px across
  { y: 0.72, r: UNIT.hem * 0.56, back: 0.012, folds: 0 },
];
const SIDES = 10;

function cloakGeometry(): THREE.BufferGeometry {
  const rings = PROFILE.map((p) => bodyRing(SIDES, p.y, p.r, p.folds, p.back));
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < rings.length - 1; k++) parts.push(prismFromRings(rings[k], rings[k + 1], 0, 0, 0, 'none'));
  // The hood's point, pulled back a little, as a hood falls.
  parts.push(fan(rings[rings.length - 1], V(0, UNIT.height, -0.05), 1));
  return new Parts().add('claude', ...parts).bake()[0].geometry;
}

function trimGeometry(): THREE.BufferGeometry {
  // A dark band round the hem: the mockup outlines every unit in #0b0d17.
  const a = bodyRing(SIDES, 0, UNIT.hem * 1.025, 0.1);
  const b = bodyRing(SIDES, 0.05, UNIT.hem * 0.97 * 1.02, 0.09);
  return new Parts().add('outline', prismFromRings(a, b, 0, 0, 0, 'none')).bake()[0].geometry;
}

/** A point on the hood's front at (x, y), just proud of the robe, so marks follow its curve instead of sticking out. */
function onSurface(x: number, y: number, proud: number): THREE.Vector3 {
  const p = [...PROFILE, { y: UNIT.height, r: 0, back: 0.05, folds: 0 }];
  const yy = Math.min(Math.max(y, 0), UNIT.height);
  let r = 0;
  let back = 0;
  for (let k = 0; k < p.length - 1; k++) {
    if (yy >= p[k].y && yy <= p[k + 1].y) {
      const f = (yy - p[k].y) / (p[k + 1].y - p[k].y);
      r = p[k].r + (p[k + 1].r - p[k].r) * f;
      back = p[k].back + (p[k + 1].back - p[k].back) * f;
    }
  }
  return V(x, y, Math.sqrt(Math.max(0, r * r - x * x)) - back + proud);
}

function faceGeometry(): THREE.BufferGeometry {
  // The dark opening of the hood: an oval (8 points round a centre) laid onto the hood's front, following it.
  const c = onSurface(0, UNIT.face, 0.004);
  const ring = Array.from({ length: 8 }, (_, k) => {
    const a = (k / 8) * Math.PI * 2;
    return onSurface(Math.cos(a) * 0.068, UNIT.face + Math.sin(a) * 0.08, 0.004);
  });
  const g = new THREE.BufferGeometry();
  const pos: number[] = [];
  for (let k = 0; k < 8; k++) {
    const p = ring[k];
    const q = ring[(k + 1) % 8];
    pos.push(c.x, c.y, c.z, p.x, p.y, p.z, q.x, q.y, q.z);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // Wind every triangle to face out of the hood (+z).
  const tri = g.getAttribute('position');
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let v = 0; v < tri.count; v += 3) {
    a.fromBufferAttribute(tri, v);
    b.fromBufferAttribute(tri, v + 1);
    d.fromBufferAttribute(tri, v + 2);
    if (new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).z < 0) {
      tri.setXYZ(v + 1, d.x, d.y, d.z);
      tri.setXYZ(v + 2, b.x, b.y, b.z);
    }
  }
  return new Parts().addAs('hood', 'glow', g).bake()[0].geometry;
}

function visorGeometry(): THREE.BufferGeometry {
  // The visor bar across the face, leaning back with the hood's slope (about 40 degrees).
  const at = onSurface(0, UNIT.visor, 0.011);
  const g = box(0.1, 0.026, 0.01, 0, -0.013, 0);
  g.rotateX(-0.62);
  g.translate(0, UNIT.visor, at.z);
  return new Parts().addAs('working', 'glow', g).bake()[0].geometry;
}

function emblemGeometry(role: Role): THREE.BufferGeometry {
  const y = 0.4;
  const z = frontAt(y) + 0.006;
  const s = 0.05;
  let g: THREE.BufferGeometry;
  if (role === 'chief') g = box(s, s, 0.008, 0, -s / 2, 0).rotateZ(Math.PI / 4); // a diamond
  else if (role === 'builder') g = box(s * 0.9, s * 0.9, 0.008, 0, -s * 0.45, 0); // a square
  else {
    // reviewer: a hexagon; designer: a triangle
    const n = role === 'reviewer' ? 6 : 3;
    const ring = Array.from({ length: n }, (_, k) => {
      const a = (k / n) * Math.PI * 2 + Math.PI / 2;
      return V(Math.cos(a) * s * 0.6, Math.sin(a) * s * 0.6, 0);
    });
    const front = ring.map((p) => p.clone().setZ(0.008));
    g = new THREE.BufferGeometry();
    const pos: number[] = [];
    for (let k = 1; k < n - 1; k++) pos.push(...front[0].toArray(), ...front[k].toArray(), ...front[k + 1].toArray());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  }
  g.rotateX(-0.12);
  g.translate(0, y, z);
  return new Parts().addAs(ROLE_KEY[role], 'glow', g).bake()[0].geometry;
}

/** Each part's geometry, made once and shared by every unit and the crowd. */
const geo = (() => {
  const cache = new Map<string, THREE.BufferGeometry>();
  const get = (k: string, make: () => THREE.BufferGeometry) => {
    let g = cache.get(k);
    if (!g) cache.set(k, (g = make()));
    return g;
  };
  return {
    cloak: () => get('cloak', cloakGeometry),
    trim: () => get('trim', trimGeometry),
    face: () => get('face', faceGeometry),
    visor: () => get('visor', visorGeometry),
    emblem: (r: Role) => get(`emblem:${r}`, () => emblemGeometry(r)),
  };
})();

export interface UnitSpec {
  provider?: Provider;
  /** The feed's state. Working, needs you and done show their colour and ring; any other state a dim visor and no ring. */
  state?: string;
  role?: Role;
  /** The selected unit: its ring gets a second band. */
  selected?: boolean;
}

/**
 * The dim, neutral visor of a unit with no shown state (anything but working, needs you or done): Stage 2 has no
 * paused cue. The palette's closest colour to Scene's #3a3f55.
 */
export const DIM_VISOR: PaletteKey = 'stoneAlt';

/** The visor's colour: the state's for working, needs you and done (as the mockup draws it), otherwise dim. */
const visorMaterial = (state: string) => {
  const rs = ringStateFor(state);
  return material(rs ? RING_KEY[rs] : DIM_VISOR, 'glow');
};

/** One hooded unit. Children: body (cloak, trim, face, role mark), visor, and a status ring for working, needs you or done. */
export function createUnit(spec: UnitSpec = {}): THREE.Group {
  const s = { provider: spec.provider ?? 'claude', state: spec.state ?? 'working', role: spec.role ?? 'builder', selected: spec.selected ?? false };
  const g = new THREE.Group();
  g.name = 'unit';
  g.userData.icathosAsset = 'unit';
  const body = new THREE.Group();
  body.name = 'body';
  const cloak = new THREE.Mesh(geo.cloak(), material(PROVIDER_KEY[s.provider]));
  cloak.name = 'cloak';
  const trim = new THREE.Mesh(geo.trim(), material('outline'));
  trim.name = 'trim';
  const face = new THREE.Mesh(geo.face(), material('hood', 'glow'));
  face.name = 'face';
  const emblem = new THREE.Mesh(geo.emblem(s.role), material(ROLE_KEY[s.role], 'glow'));
  emblem.name = 'role-mark';
  const visor = new THREE.Mesh(geo.visor(), visorMaterial(s.state));
  visor.name = 'visor';
  body.add(cloak, trim, face, emblem, visor);
  g.add(body);
  g.userData.spec = s;
  setUnitState(g, s.state, s.selected);
  return g;
}

/** Changes a unit's state (and selection): the visor's colour and the ring; any other state dims the visor and removes the ring. */
export function setUnitState(unit: THREE.Object3D, state: string, selected = unit.userData.spec?.selected ?? false): void {
  const visor = unit.getObjectByName('visor') as THREE.Mesh | undefined;
  if (!visor) throw new Error('icathos/assets: not a unit');
  visor.material = visorMaterial(state);
  const old = unit.children.find((c) => c.name === 'status-ring');
  if (old) unit.remove(old);
  const rs = ringStateFor(state);
  if (rs) unit.add(createStatusRing(rs, { selected }));
  unit.userData.spec = { ...unit.userData.spec, state, selected };
}

/** Moves a unit to time t: a slow breath and its ring's motion (transforms only; t = 0 for reduced motion). */
export function updateUnit(unit: THREE.Object3D, seconds: number): void {
  const body = unit.getObjectByName('body');
  if (body) body.scale.y = 1 + 0.012 * Math.sin(seconds * 1.4 + unit.id * 0.7);
  const ring = unit.children.find((c) => c.name === 'status-ring');
  if (ring) updateStatusRing(ring, seconds);
}

export interface CrowdUnit extends UnitSpec {
  x: number;
  z: number;
  /** Turn about y, radians; 0 faces +z. */
  facing?: number;
  visible?: boolean;
}

/**
 * Up to `capacity` units in 17 draw calls: one instanced mesh per cloak colour, the trim, the face, each visor
 * colour, each role mark and each ring part. Each mesh's instances are packed and its `count` set, so a part
 * only costs the units that wear it (twenty units are about 4,000 triangles, not one mesh's worth per slot).
 */
export class UnitCrowd extends THREE.Group {
  readonly capacity: number;
  private units: (Required<CrowdUnit> | null)[];
  private meshes = new Map<string, THREE.InstancedMesh>();
  private time = 0;

  constructor(capacity = 24) {
    super();
    this.name = 'unit-crowd';
    this.capacity = capacity;
    this.units = new Array(capacity).fill(null);
    const add = (key: string, g: THREE.BufferGeometry, mat: THREE.Material, slots = capacity) => {
      const im = new THREE.InstancedMesh(g, mat, slots);
      im.name = `crowd:${key}`;
      im.count = 0;
      im.frustumCulled = false; // the crowd spans the island and moves every frame
      this.meshes.set(key, im);
      this.add(im);
    };
    for (const p of ['claude', 'codex'] as const) add(`cloak:${p}`, geo.cloak(), material(PROVIDER_KEY[p]));
    add('trim', geo.trim(), material('outline'));
    add('face', geo.face(), material('hood', 'glow'));
    for (const s of RING_STATES) add(`visor:${s}`, geo.visor(), visorMaterial(s));
    add('visor:dim', geo.visor(), material(DIM_VISOR, 'glow'));
    for (const r of ROLES) add(`role:${r}`, geo.emblem(r), material(ROLE_KEY[r], 'glow'));
    // A unit's band plus, when selected, the second band: up to two instances a unit.
    for (const s of RING_STATES) add(`ring:${s}`, ringGeometry(), ringMaterial(s), capacity * 2);
    add('dashes', dashGeometry(), ringMaterial('working'));
    add('ripple', rippleGeometry(), glowFadeMaterial('needsYou'));
    this.meshes.get('ripple')!.renderOrder = 1;
  }

  /** The instanced mesh for a part, e.g. 'cloak:claude', 'visor:dim', 'ring:done'. */
  part(key: string): THREE.InstancedMesh {
    const m = this.meshes.get(key);
    if (!m) throw new Error(`icathos/assets: no crowd part ${key}`);
    return m;
  }

  /** How many slots hold a visible unit. */
  get count(): number {
    return this.units.filter((u) => u && u.visible).length;
  }

  /** Places and dresses the unit in slot `index`. */
  set(index: number, u: CrowdUnit): void {
    if (index < 0 || index >= this.capacity) throw new RangeError(`icathos/assets: crowd slot ${index} of ${this.capacity}`);
    this.units[index] = {
      provider: u.provider ?? 'claude',
      state: u.state ?? 'working',
      role: u.role ?? 'builder',
      selected: u.selected ?? false,
      x: u.x,
      z: u.z,
      facing: u.facing ?? 0,
      visible: u.visible ?? true,
    };
    this.rebuild();
  }

  /** Empties slot `index`. */
  unset(index: number): void {
    this.units[index] = null;
    this.rebuild();
  }

  /** Animates every ring to time t (transforms only; t = 0 for reduced motion). */
  update(seconds: number): void {
    this.time = seconds;
    this.rebuild();
  }

  /** The spec in a slot (for tests and tools). */
  unitAt(index: number): Readonly<Required<CrowdUnit>> | null {
    return this.units[index];
  }

  /** Ring state of a slot, or null (empty, hidden, or a state with no ring). */
  ringAt(index: number): RingState | null {
    const u = this.units[index];
    return u && u.visible ? ringStateFor(u.state) : null;
  }

  /** Writes every part's packed instances, in slot order, from the units and the time. */
  private rebuild(): void {
    const n = new Map<string, number>();
    for (const k of this.meshes.keys()) n.set(k, 0);
    const push = (key: string, m: THREE.Matrix4) => {
      const i = n.get(key)!;
      this.meshes.get(key)!.setMatrixAt(i, m);
      n.set(key, i + 1);
    };
    const base = new THREE.Matrix4();
    const tmp = new THREE.Matrix4();
    const local = new THREE.Matrix4();
    for (const u of this.units) {
      if (!u || !u.visible) continue;
      base.makeRotationY(u.facing).setPosition(u.x, 0, u.z);
      push(`cloak:${u.provider}`, base);
      push('trim', base);
      push('face', base);
      const rs = ringStateFor(u.state);
      push(`visor:${rs ?? 'dim'}`, base);
      push(`role:${u.role}`, base);
      if (!rs) continue; // any other state: dim visor, no ring in Stage 2
      const mo = ringMotion(rs, this.time);
      push(`ring:${rs}`, tmp.multiplyMatrices(base, local.makeScale(mo.pulse, 1, mo.pulse)));
      if (u.selected) push(`ring:${rs}`, tmp.multiplyMatrices(base, local.makeScale(RING.selectScale, 1, RING.selectScale)));
      if (rs === 'working') push('dashes', tmp.multiplyMatrices(base, local.makeRotationY(mo.turn)));
      if (rs === 'needs-you') push('ripple', tmp.multiplyMatrices(base, local.makeScale(mo.spread, 1, mo.spread)));
    }
    for (const [key, im] of this.meshes) {
      im.count = n.get(key)!;
      im.instanceMatrix.needsUpdate = true;
    }
  }
}

export const createUnitCrowd = (capacity = 24): UnitCrowd => new UnitCrowd(capacity);
