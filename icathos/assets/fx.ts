// Glow helpers for the tech assets: a soft ground glow that fades to nothing at its rim, flat rings for halos,
// and small crystal shards. Colours still come only from the palette.
import * as THREE from 'three';
import type { PaletteKey } from './palette.js';
import { PALETTE } from './palette.js';

const fadeCache = new Map<string, THREE.MeshBasicMaterial>();

/**
 * An additive glow whose strength fades with the vertex alpha: the mockup's radial ground glow under the
 * obelisk (cyan, 0.55 at the centre to 0 at the rim). One shared material per palette colour.
 */
export function glowFadeMaterial(key: PaletteKey): THREE.MeshBasicMaterial {
  let m = fadeCache.get(key);
  if (m) return m;
  m = new THREE.MeshBasicMaterial({
    color: PALETTE[key],
    vertexColors: true,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  m.name = `icathos/fade:${key}`;
  m.userData.paletteKey = key;
  m.userData.kind = 'fade';
  fadeCache.set(key, m);
  return m;
}

/** Every fade material made so far. */
export const fadeMaterials = (): THREE.Material[] => [...fadeCache.values()];

const discCache = new Map<string, THREE.BufferGeometry>();

/** A flat disc on the ground (y = 0), its vertex alpha falling from 1 at the centre to 0 at the rim. */
export function glowDiscGeometry(radius: number, segments = 32): THREE.BufferGeometry {
  const key = `${radius}:${segments}`;
  let g = discCache.get(key);
  if (g) return g;
  const pos: number[] = [];
  const col: number[] = [];
  const rings = [0, 0.45, 1];
  const alpha = (f: number) => (1 - f) * (1 - f);
  for (let r = 0; r < rings.length - 1; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    for (let k = 0; k < segments; k++) {
      const t0 = (k / segments) * Math.PI * 2;
      const t1 = ((k + 1) / segments) * Math.PI * 2;
      const p = (f: number, t: number): [number, number, number] => [Math.cos(t) * f * radius, 0, Math.sin(t) * f * radius];
      // Wound counter-clockwise seen from above, so the disc faces up.
      const quad: [number, number][] = a === 0 ? [[0, t0], [b, t1], [b, t0]] : [[a, t0], [a, t1], [b, t1], [a, t0], [b, t1], [b, t0]];
      for (const [f, t] of quad) {
        pos.push(...p(f, t));
        col.push(1, 1, 1, alpha(f));
      }
    }
  }
  g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  discCache.set(key, g);
  return g;
}

/** A flat ring (a halo) lying in the ground plane at height y, position only. */
export function flatRing(inner: number, outer: number, y = 0, segments = 32): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(inner, outer, segments, 1).toNonIndexed();
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}

/** A small crystal shard: an octahedron stretched upright, position only. */
export function shard(radius: number, stretch = 1.8, x = 0, y = 0, z = 0): THREE.BufferGeometry {
  const o = new THREE.OctahedronGeometry(radius, 0);
  const g = o.index ? o.toNonIndexed() : o;
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g.scale(1, stretch, 1);
  g.translate(x, y, z);
  return g;
}
