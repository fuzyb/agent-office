// The floating island's pieces: rock tiles (plain, alternate, mossy, cracked), a field of them drawn with
// instancing, and floating rock chunks for the island's underside and the fragments drifting round it.
//
// A tile's origin is the centre of its top face (y = 0), so tile (i, j) sits at (i + 0.5, 0, j + 0.5).
import * as THREE from 'three';
import { Parts, assemble, between, blobRing, fan, patch, prismFromRings, rng, taperedBox } from './geometry.js';
import { material } from './materials.js';
import type { PaletteKey } from './palette.js';

export type TileVariant = 'stone' | 'stoneAlt' | 'moss' | 'cracked';

/** How deep a tile's block is under its top face. */
export const TILE_DEPTH = 0.22;

/** The mockup's tile colours: the checkerboard's two greys, and moss on (7i + 3j) % 9 === 0. */
export function mockupTileVariant(i: number, j: number): TileVariant {
  if ((i * 7 + j * 3) % 9 === 0) return 'moss';
  return (i + j) % 2 ? 'stoneAlt' : 'stone';
}

function tileParts(variant: TileVariant, seed: number): Parts {
  const p = new Parts();
  const r = rng(seed * 2654435761 + variant.length);
  const base: PaletteKey = variant === 'stoneAlt' ? 'stoneAlt' : 'stone';
  // The block, then a chamfered top slab inset from the edges, so neighbouring tiles read as cut stones with a
  // dark seam between them (the mockup's #1d1f2c strokes).
  p.add('tileStroke', taperedBox(1, TILE_DEPTH - 0.06, 1, 1, 0, -TILE_DEPTH, 0));
  if (variant === 'cracked') {
    // Two slabs with a crack running corner to corner, one sunk a little.
    const a = [new THREE.Vector3(-0.47, 0, -0.47), new THREE.Vector3(0.47, 0, -0.47), new THREE.Vector3(0.1, 0, 0.05), new THREE.Vector3(-0.47, 0, 0.3)];
    const b = [new THREE.Vector3(0.47, 0, -0.42), new THREE.Vector3(0.47, 0, 0.47), new THREE.Vector3(-0.42, 0, 0.47), new THREE.Vector3(-0.47, 0, 0.36), new THREE.Vector3(0.14, 0, 0.1)];
    const slab = (ring: THREE.Vector3[], drop: number) =>
      prismFromRings(
        ring.map((q) => new THREE.Vector3(q.x * 1.02, -0.07 - drop, q.z * 1.02)),
        ring.map((q) => new THREE.Vector3(q.x * 0.97, -drop, q.z * 0.97)),
      );
    p.add(base, slab(a, 0), slab(b, 0.025));
    return p;
  }
  p.add(base, taperedBox(0.98, 0.07, 0.98, 0.94, 0, -0.07, 0));
  if (variant === 'moss') {
    // A moss cap over most of the slab, ragged at the edge, with a few tufts.
    // The mockup paints moss tiles solid green, so the cap covers most of the slab, kept inside the tile.
    const cap = patch(r, 0.58, between(r, -0.03, 0.03), 0, between(r, -0.03, 0.03), 0.03, 10);
    const pos = cap.getAttribute('position');
    for (let n = 0; n < pos.count; n++) {
      pos.setX(n, THREE.MathUtils.clamp(pos.getX(n), -0.47, 0.47));
      pos.setZ(n, THREE.MathUtils.clamp(pos.getZ(n), -0.47, 0.47));
    }
    p.add('moss', cap);
    for (let k = 0; k < 3; k++) {
      const x = between(r, -0.3, 0.3);
      const z = between(r, -0.3, 0.3);
      const ring = blobRing(r, 0.07, 4, x, 0.02, z);
      p.add('moss', prismFromRings(ring, ring.map((q) => new THREE.Vector3(x + (q.x - x) * 0.3, 0.07, z + (q.z - z) * 0.3))));
    }
  } else if (r() < 0.5) {
    // An occasional fleck of moss in a corner of a plain tile.
    const cx = r() < 0.5 ? -0.32 : 0.32;
    p.add('moss', patch(r, 0.1, cx, 0, -0.32, 0.02, 5));
  }
  return p;
}

/** One island tile, a 1 x 1 stone block with a chamfered top, in one of four looks. */
export function createRockTile(variant: TileVariant = 'stone', seed = 1): THREE.Group {
  return assemble(`tile-${variant}`, `tile:${variant}:${seed}`, () => tileParts(variant, seed));
}

export interface TileCell {
  i: number;
  j: number;
  variant?: TileVariant;
}

/**
 * A whole field of tiles as instanced meshes: one draw call per variant and material, whatever the count.
 * Each cell is placed at (i + 0.5, 0, j + 0.5); with no variant it takes the mockup's pattern.
 */
export function createTileField(cells: TileCell[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tile-field';
  const byVariant = new Map<TileVariant, TileCell[]>();
  for (const c of cells) {
    const v = c.variant ?? mockupTileVariant(c.i, c.j);
    let list = byVariant.get(v);
    if (!list) byVariant.set(v, (list = []));
    list.push(c);
  }
  const m = new THREE.Matrix4();
  for (const [variant, list] of byVariant) {
    const proto = createRockTile(variant);
    for (const child of proto.children) {
      const mesh = child as THREE.Mesh;
      const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, list.length);
      inst.name = `tile-field:${variant}:${mesh.name.split(':').pop()}`;
      list.forEach((c, k) => {
        // A quarter turn per cell, so the moss and the cracks don't repeat in step.
        m.makeRotationY(((c.i * 5 + c.j * 3) % 4) * (Math.PI / 2));
        m.setPosition(c.i + 0.5, 0, c.j + 0.5);
        inst.setMatrixAt(k, m);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      group.add(inst);
    }
  }
  return group;
}

/** The mockup's island: the 12 x 12 tiles kept where (i - 5.5)^2 + (j - 5.5)^2 <= 38. */
export function mockupIslandCells(): TileCell[] {
  const out: TileCell[] = [];
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) if ((i - 5.5) ** 2 + (j - 5.5) ** 2 <= 38) out.push({ i, j });
  return out;
}

export interface RockChunkOptions {
  /** Radius of the top face, in tiles. Default 1. */
  radius?: number;
  /** How far it hangs below the top, in tiles. Default 1.6 x radius. */
  depth?: number;
  /** A mossy cap on top. Default true. */
  moss?: boolean;
  seed?: number;
}

/**
 * A floating rock: a flat top, jagged strata narrowing to a point below. Big ones make the island's underside;
 * small ones drift round it.
 */
export function createRockChunk(options: RockChunkOptions = {}): THREE.Group {
  const o = { radius: options.radius ?? 1, depth: options.depth ?? (options.radius ?? 1) * 1.6, moss: options.moss ?? true, seed: options.seed ?? 9 };
  return assemble('rock-chunk', `rock:${JSON.stringify(o)}`, () => {
    const p = new Parts();
    const r = rng(o.seed * 40503);
    const sides = 9;
    // Rings from the top down: each narrower and jittered, so the faces catch the light unevenly.
    const levels = [
      { y: 0, s: 1 },
      { y: -0.12, s: 0.96 },
      { y: -0.38, s: 0.78 },
      { y: -0.68, s: 0.5 },
      { y: -0.9, s: 0.22 },
    ];
    const turn = r() * Math.PI;
    const rings = levels.map((l, n) =>
      Array.from({ length: sides }, (_, k) => {
        const a = turn + (k / sides) * Math.PI * 2 + (n ? between(r, -0.12, 0.12) : 0);
        const rad = o.radius * l.s * (n ? between(r, 0.8, 1.08) : between(r, 0.9, 1.02));
        const y = l.y * o.depth + (n && n < levels.length - 1 ? between(r, -0.06, 0.06) * o.depth : 0);
        return new THREE.Vector3(Math.cos(a) * rad, y, Math.sin(a) * rad);
      }),
    );
    // Top slab first (so its colour can differ), then each band of strata.
    p.add('stoneAlt', prismFromRings(rings[1], rings[0], 0, 0, 0, 'top'));
    for (let n = 1; n < rings.length - 1; n++) p.add(n % 2 ? 'stone' : 'underside', prismFromRings(rings[n + 1], rings[n], 0, 0, 0, 'none'));
    // The tip.
    const tip = new THREE.Vector3(between(r, -0.1, 0.1) * o.radius, -o.depth, between(r, -0.1, 0.1) * o.radius);
    p.add('underside', fan(rings[rings.length - 1], tip, -1));
    if (o.moss) p.add('moss', patch(r, o.radius * 0.6, between(r, -0.15, 0.15) * o.radius, 0, between(r, -0.15, 0.15) * o.radius, 0.04, 8));
    return p;
  });
}

/** The tile field's shared materials, exposed for callers that build their own instanced copies. */
export const tileMaterials = (): THREE.Material[] => [material('stone'), material('stoneAlt'), material('moss'), material('tileStroke')];
