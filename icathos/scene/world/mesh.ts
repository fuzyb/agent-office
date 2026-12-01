// Geometry helpers: boxes in the mockup's units, and baked-shade colouring for any shape.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightToWorld } from '../iso.js';
import type { Prism } from '../layout.js';
import { brightness, hexToRgb } from './shade.js';

/** A box's three visible face colours, as the mockup gives them: top, the +j face (left), the +i face (right). */
export interface FaceColors {
  top: string;
  left: string;
  right: string;
}

const linear = (hex: string): THREE.Color => new THREE.Color(hex); // Color converts sRGB hex to the working (linear) space

/** A box from the layout (tile corner, footprint, pixel height and base), non-indexed, with per-face vertex colours. */
export function prismGeometry(p: Prism, colors: FaceColors): THREE.BufferGeometry {
  const h = heightToWorld(p.h);
  const g = new THREE.BoxGeometry(p.w, h, p.d).toNonIndexed();
  g.translate(p.i + p.w / 2, heightToWorld(p.z0) + h / 2, p.j + p.d / 2);
  return paintByNormal(g, (_nx, ny, nz) => {
    if (ny > 0.5) return colors.top;
    if (nz > 0.5) return colors.left;
    return colors.right; // +i, and the faces the camera never sees
  });
}

/** Colour every triangle of a non-indexed geometry by its face normal. */
export function paintByNormal(g: THREE.BufferGeometry, pick: (nx: number, ny: number, nz: number) => string): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const cache = new Map<string, THREE.Color>();
  for (let v = 0; v < pos.count; v += 3) {
    a.fromBufferAttribute(pos, v);
    b.fromBufferAttribute(pos, v + 1);
    c.fromBufferAttribute(pos, v + 2);
    n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    const hex = pick(n.x, n.y, n.z);
    let col = cache.get(hex);
    if (!col) cache.set(hex, (col = linear(hex)));
    for (let k = 0; k < 3; k++) col.toArray(colors, (v + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

/**
 * Colour a non-indexed geometry with one base colour under the mockup's fixed light (see shade.ts), with an
 * optional per-vertex darkening (0 = none, 1 = black), used to fade the rock towards its tip.
 */
export function shadeGeometry(g: THREE.BufferGeometry, baseHex: string, darken?: (x: number, y: number, z: number) => number): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const [r, gr, bl] = hexToRgb(baseHex);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const col = new THREE.Color();
  for (let v = 0; v < pos.count; v += 3) {
    a.fromBufferAttribute(pos, v);
    b.fromBufferAttribute(pos, v + 1);
    c.fromBufferAttribute(pos, v + 2);
    n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    const lit = brightness(n.x, n.y, n.z);
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? a : k === 1 ? b : c;
      const f = lit * (1 - (darken ? darken(p.x, p.y, p.z) : 0));
      col.setRGB(r * f, gr * f, bl * f, THREE.SRGBColorSpace);
      col.toArray(colors, (v + k) * 3);
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * A geometry from loose triangles, each wound so its face points away from `centre` (measured in the
 * ground plane only when `horizontal` is set), so nothing is culled however the triangles were listed.
 */
export function outwardTriangles(tris: [THREE.Vector3, THREE.Vector3, THREE.Vector3][], centre: THREE.Vector3, horizontal = false): THREE.BufferGeometry {
  const pos: number[] = [];
  const n = new THREE.Vector3();
  const out = new THREE.Vector3();
  for (const [a, b, c] of tris) {
    n.subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b));
    out.addVectors(a, b).add(c).divideScalar(3).sub(centre);
    if (horizontal) out.y = 0;
    const [p, q, r] = n.dot(out) < 0 ? [a, c, b] : [a, b, c];
    pos.push(p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/** Merge geometries that all carry position and colour (normals and uvs dropped), for one draw call. */
export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const clean = parts.map((g) => {
    const geo = g.index ? g.toNonIndexed() : g;
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', geo.getAttribute('position'));
    out.setAttribute('color', geo.getAttribute('color'));
    return out;
  });
  const merged = mergeGeometries(clean, false);
  if (!merged) throw new Error('icathos: geometries could not be merged');
  return merged;
}

/** The flat, unlit material every baked mesh uses. */
export function bakedMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ vertexColors: true });
}
