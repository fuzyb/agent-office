// Low-poly geometry helpers shared by every factory. Pure Three.js, no DOM, so the tests run in Node.
//
// Units: one world unit is one island tile; x = the mockup's i, z = its j, y is up. Heights in the mockup are
// artboard pixels: PX converts them (the same projection the scene uses: 34 * sqrt(2) * cos(30 deg) px a unit).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { material, type MaterialKind } from './materials.js';
import type { PaletteKey } from './palette.js';

/** World units per mockup pixel of height. */
export const PX = 1 / (34 * Math.SQRT2 * Math.cos(Math.PI / 6));

/** A small deterministic random generator (mulberry32), so a seed always gives the same stones. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random number in [a, b). */
export const between = (r: () => number, a: number, b: number): number => a + (b - a) * r();

type V = THREE.Vector3;
const v = (x: number, y: number, z: number): V => new THREE.Vector3(x, y, z);

/** A geometry from triangles, each wound so its face points away from `centre` (or up/down for caps). */
export function triangles(tris: [V, V, V][], centre: V, horizontal = false): THREE.BufferGeometry {
  const pos: number[] = [];
  const n = new THREE.Vector3();
  const out = new THREE.Vector3();
  const e = new THREE.Vector3();
  for (const [a, b, c] of tris) {
    n.subVectors(b, a).cross(e.subVectors(c, a));
    out.addVectors(a, b).add(c).divideScalar(3).sub(centre);
    if (horizontal) out.y = 0;
    const [p, q, r] = n.dot(out) < 0 ? [a, c, b] : [a, b, c];
    pos.push(p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/**
 * An axis-aligned box from its size and the centre of its base. Like every solid here it has no bottom face:
 * the camera always looks down, so a face pointing straight down is never seen (10 triangles, not 12).
 */
export function box(w: number, h: number, d: number, x = 0, y = 0, z = 0): THREE.BufferGeometry {
  return taperedBox(w, h, d, 1, x, y, z);
}

/** A box tapering from its base size to `top` times that size (a frustum), e.g. a chamfered slab or a plinth. */
export function taperedBox(w: number, h: number, d: number, top: number, x = 0, y = 0, z = 0): THREE.BufferGeometry {
  const b = [v(-w / 2, 0, -d / 2), v(w / 2, 0, -d / 2), v(w / 2, 0, d / 2), v(-w / 2, 0, d / 2)];
  const t = b.map((p) => v(p.x * top, h, p.z * top));
  return prismFromRings(b, t, x, y, z);
}

/**
 * A solid between a bottom ring and a top ring of the same length (both listed in order around the solid),
 * with flat caps. Used for jagged broken tops, tapered blocks and rock.
 */
export function prismFromRings(bottom: V[], top: V[], x = 0, y = 0, z = 0, caps: 'both' | 'top' | 'none' = 'top'): THREE.BufferGeometry {
  const n = bottom.length;
  const tris: [V, V, V][] = [];
  for (let k = 0; k < n; k++) {
    const k2 = (k + 1) % n;
    tris.push([bottom[k], bottom[k2], top[k2]], [bottom[k], top[k2], top[k]]);
  }
  const centre = ringMid(bottom).add(ringMid(top)).multiplyScalar(0.5);
  const parts = [triangles(tris, centre, true)];
  if (caps !== 'none') parts.push(cap(top, 1));
  if (caps === 'both') parts.push(cap(bottom, -1));
  const g = mergePositions(parts);
  g.translate(x, y, z);
  return g;
}

/** The average of a ring's points. */
export const ringMid = (ring: V[]): V => ring.reduce((s, p) => s.add(p), v(0, 0, 0)).divideScalar(ring.length);

/** A ring's cap: flat rings fan from their first point (n - 2 triangles), uneven ones from their middle. */
export function cap(ring: V[], dir: 1 | -1): THREE.BufferGeometry {
  const flat = ring.every((p) => Math.abs(p.y - ring[0].y) < 1e-6);
  if (!flat) return fan(ring, ringMid(ring), dir);
  return fan(ring.slice(1), ring[0], dir, false);
}

/** A fan of triangles from `hub` around `ring` (closed unless `closed` is false), facing up (dir 1) or down (dir -1). */
export function fan(ring: V[], hub: V, dir: 1 | -1, closed = true): THREE.BufferGeometry {
  const pos: number[] = [];
  const n = new THREE.Vector3();
  const e = new THREE.Vector3();
  for (let k = 0; k < (closed ? ring.length : ring.length - 1); k++) {
    const a = ring[k];
    const b = ring[(k + 1) % ring.length];
    n.subVectors(a, hub).cross(e.subVectors(b, hub));
    const [p, q] = n.y * dir < 0 ? [b, a] : [a, b];
    pos.push(hub.x, hub.y, hub.z, p.x, p.y, p.z, q.x, q.y, q.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/** A square ring of `perSide` points a side, `w` by `d`, at height y, starting at the (-x, -z) corner. */
export function squareRing(w: number, d: number, perSide: number, y = 0): V[] {
  const out: V[] = [];
  const corners = [v(-w / 2, y, -d / 2), v(w / 2, y, -d / 2), v(w / 2, y, d / 2), v(-w / 2, y, d / 2)];
  for (let s = 0; s < 4; s++) {
    const a = corners[s];
    const b = corners[(s + 1) % 4];
    for (let k = 0; k < perSide; k++) out.push(a.clone().lerp(b, k / perSide));
  }
  return out;
}

/**
 * A rectangle with its corners cut by `c` (an octagon), at height y, each long edge split into `split` pieces:
 * the cross-section of a carved shaft, whose chamfers catch the light between the two faces' shades.
 */
export function chamferRing(w: number, d: number, c: number, y = 0, split = 1): V[] {
  const x = w / 2;
  const z = d / 2;
  const corners = [v(-x + c, y, -z), v(x - c, y, -z), v(x, y, -z + c), v(x, y, z - c), v(x - c, y, z), v(-x + c, y, z), v(-x, y, z - c), v(-x, y, -z + c)];
  const out: V[] = [];
  for (let k = 0; k < 8; k++) {
    const a = corners[k];
    const b = corners[(k + 1) % 8];
    const pieces = k % 2 === 0 ? split : 1; // even edges are the long faces, odd ones the chamfers
    for (let s = 0; s < pieces; s++) out.push(a.clone().lerp(b, s / pieces));
  }
  return out;
}

/** An irregular flat polygon (a moss patch, a puddle of rubble) of `sides` points around (x, z). */
export function blobRing(r: () => number, radius: number, sides: number, x = 0, y = 0, z = 0, squash = 1): V[] {
  const out: V[] = [];
  const turn = r() * Math.PI * 2;
  for (let k = 0; k < sides; k++) {
    const a = turn + (k / sides) * Math.PI * 2;
    const rad = radius * between(r, 0.65, 1.05);
    out.push(v(x + Math.cos(a) * rad, y, z + Math.sin(a) * rad * squash));
  }
  return out;
}

/** A thin slab on a horizontal surface: a moss patch, `thick` high, its top slightly domed. */
export function patch(r: () => number, radius: number, x: number, y: number, z: number, thick = 0.035, sides = 7, squash = 1): THREE.BufferGeometry {
  const bottom = blobRing(r, radius, sides, x, y - 0.005, z, squash);
  const top = bottom.map((p) => v(x + (p.x - x) * 0.82, y + thick, z + (p.z - z) * 0.82));
  return prismFromRings(bottom, top);
}

/** Merge position-only geometries. */
export function mergePositions(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const clean = parts.map((g) => {
    const geo = g.index ? g.toNonIndexed() : g;
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', geo.getAttribute('position'));
    return out;
  });
  const merged = mergeGeometries(clean, false);
  if (!merged) throw new Error('icathos/assets: geometries could not be merged');
  return merged;
}

/**
 * Tilt a geometry about z, turn it about y (radians) and move it, in place. A tilted piece is lifted so its
 * lowest point is back at its base: fallen stones lie on the ground, never through it.
 */
export function place(g: THREE.BufferGeometry, x: number, y: number, z: number, rotY = 0, tilt = 0): THREE.BufferGeometry {
  if (tilt) {
    g.rotateZ(tilt);
    g.computeBoundingBox();
    g.translate(0, -g.boundingBox!.min.y, 0);
  }
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  return g;
}

/** One material slot of an asset: the palette colour, the kind, and its parts. */
type Slot = { key: PaletteKey; kind: MaterialKind; parts: THREE.BufferGeometry[] };

/**
 * Collects an asset's parts by material, then merges each material's parts into one geometry with flat
 * normals, so an asset is one draw call per material it uses.
 */
export class Parts {
  private slots = new Map<string, Slot>();

  add(key: PaletteKey, ...geos: THREE.BufferGeometry[]): this {
    return this.addAs(key, 'lit', ...geos);
  }

  addAs(key: PaletteKey, kind: MaterialKind, ...geos: THREE.BufferGeometry[]): this {
    const id = `${kind}:${key}`;
    let s = this.slots.get(id);
    if (!s) this.slots.set(id, (s = { key, kind, parts: [] }));
    s.parts.push(...geos);
    return this;
  }

  /** The merged geometry of each material slot, ready to share. */
  bake(): { key: PaletteKey; kind: MaterialKind; geometry: THREE.BufferGeometry }[] {
    return [...this.slots.values()].map((s) => {
      const g = mergePositions(s.parts);
      g.computeVertexNormals(); // non-indexed, so every face keeps its own flat normal
      g.computeBoundingBox();
      g.computeBoundingSphere();
      return { key: s.key, kind: s.kind, geometry: g };
    });
  }
}

type Baked = ReturnType<Parts['bake']>;
const bakedCache = new Map<string, Baked>();

/**
 * An asset as a new Object3D (one mesh per material) over geometry cached by `key`, so every copy of the same
 * variant shares its geometry and materials: placing 20 of them costs no new buffers.
 */
export function assemble(name: string, key: string, build: () => Parts): THREE.Group {
  let baked = bakedCache.get(key);
  if (!baked) bakedCache.set(key, (baked = build().bake()));
  const group = new THREE.Group();
  group.name = name;
  for (const b of baked) {
    const mesh = new THREE.Mesh(b.geometry, material(b.key, b.kind));
    mesh.name = `${name}:${b.kind}:${b.key}`;
    if (b.kind === 'holo') mesh.renderOrder = 2;
    group.add(mesh);
  }
  group.userData.icathosAsset = name;
  return group;
}

/** Triangles drawn by an object and its children (instanced meshes count every instance). */
export function triangleCount(o: THREE.Object3D): number {
  let n = 0;
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    const verts = g.index ? g.index.count : g.getAttribute('position').count;
    const inst = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1;
    n += (verts / 3) * inst;
  });
  return n;
}

/** Draw calls an object needs: one per mesh (an instanced mesh is one call for all its instances). */
export function drawCalls(o: THREE.Object3D): number {
  let n = 0;
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) n++;
  });
  return n;
}
