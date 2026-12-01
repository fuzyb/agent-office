// The ruins: carved pillars (whole and broken), the arch (whole and broken) and broken walls.
//
// Every factory returns a new THREE.Group whose origin is the centre of the asset's footprint on the ground
// (y = 0), +y up, the long side along +x. Sizes follow the mockup's renderVals(): a pillar is 0.7 x 0.7 tiles,
// the arch spans 3.1 tiles at 110 px with an 18 px lintel, the low wall is 1.6 x 0.6 tiles at 26 px.
// Geometry is cached per variant, materials are shared (materials.ts), so copies cost nothing new.
import * as THREE from 'three';
import { PX, Parts, assemble, between, box, chamferRing, patch, place, prismFromRings, rng, taperedBox } from './geometry.js';

/** The mockup's footprints, in tiles. */
export const FOOTPRINT = {
  pillar: { w: 0.7, d: 0.7 },
  arch: { w: 3.1, d: 0.7 },
  wall: { w: 1.6, d: 0.6 },
} as const;

export type RuneColor = 'cyan' | 'violet' | 'none';

export interface PillarOptions {
  /** Height in mockup pixels (the mockup uses 60 to 140). Default 120. */
  height?: number;
  /** Snapped off, with a jagged top and fallen pieces at its foot. */
  broken?: boolean;
  /** A glowing inlay carved into its two visible faces. Default cyan for whole pillars, violet for broken. */
  rune?: RuneColor;
  /** Moss on the plinth and the top. Default true. */
  moss?: boolean;
  /** Varies the break, the moss and the fallen pieces. */
  seed?: number;
}

const PLINTH = 0.2;
const SHAFT = 0.64;
const CHAMFER = 0.07;

/** Adds the shaft's carved inlay (a rune) to the two faces the camera sees, +x and +z. */
function addRune(p: Parts, color: RuneColor, y0: number, len: number, half: number): void {
  if (color === 'none' || len < 0.3) return;
  const key = color === 'cyan' ? 'cyan' : 'violet';
  const t = 0.012; // stands just proud of the face
  const bar = 0.045;
  const tick = 0.16;
  for (const face of ['x', 'z'] as const) {
    const g: THREE.BufferGeometry[] = [];
    // A vertical stroke, two crossbars and a diamond notch, roughly a glyph.
    g.push(box(bar, len, t, 0, y0, 0));
    g.push(box(tick, bar, t, 0, y0 + len * 0.28, 0));
    g.push(box(tick * 0.7, bar, t, 0, y0 + len * 0.62, 0));
    const s = bar * 1.8;
    g.push(box(s, s, t, 0, -s / 2, 0).rotateZ(Math.PI / 4).translate(0, y0 + len + 0.07, 0));
    for (const geo of g) {
      if (face === 'z') geo.translate(0, 0, half + t / 2);
      else {
        geo.rotateY(Math.PI / 2);
        geo.translate(half + t / 2, 0, 0);
      }
    }
    p.addAs(key, 'glow', ...g);
  }
}

/** The plinth: two stepped slabs, the lower one chamfered. */
function addPlinth(p: Parts, x = 0, z = 0): void {
  p.add('stoneLight', taperedBox(0.9, PLINTH * 0.55, 0.9, 0.94, x, 0, z));
  p.add('stoneTop', taperedBox(0.8, PLINTH * 0.45, 0.8, 0.95, x, PLINTH * 0.55, z));
}

/** Carved bands round the shaft, a darker stone standing proud of it. */
function addBands(p: Parts, y0: number, len: number, x = 0, z = 0, upTo = Infinity): void {
  for (const f of [0.14, 0.86]) {
    const y = y0 + len * f;
    if (len * f < 0.15 || y + 0.1 > upTo) continue;
    const ring = chamferRing(SHAFT + 0.1, SHAFT + 0.1, CHAMFER + 0.02, 0);
    p.add('stoneAlt', prismFromRings(ring, ring.map((q) => q.clone().setY(0.09)), x, y, z));
  }
}

/** The shaft: a chamfered square prism. */
function shaft(y0: number, len: number, x = 0, z = 0): THREE.BufferGeometry {
  const ring = chamferRing(SHAFT, SHAFT, CHAMFER, 0);
  return prismFromRings(ring, ring.map((q) => q.clone().setY(len)), x, y0, z);
}

/** A jagged broken top: the shaft's square cross-section ending at uneven heights. */
function brokenShaft(r: () => number, y0: number, top: number, x = 0, z = 0): THREE.BufferGeometry {
  const bottom = chamferRing(SHAFT, SHAFT, CHAMFER, y0, 2);
  const lean = between(r, 0, Math.PI * 2);
  const upper = bottom.map((q, k) => {
    // A slanted break with chips: high on one side, low on the other, each point jittered.
    const slope = Math.cos(Math.atan2(q.z, q.x) - lean) * 0.22;
    const chip = k % 3 === 1 ? between(r, -0.24, -0.06) : between(r, -0.06, 0.06);
    return new THREE.Vector3(q.x, top + slope + chip, q.z);
  });
  return prismFromRings(bottom, upper, x, 0, z);
}

/** A fallen chunk of carved stone, lying tilted on the ground. */
function chunk(r: () => number, size: number, x: number, z: number): THREE.BufferGeometry {
  const s = size * between(r, 0.7, 1.1);
  const g = taperedBox(s * between(r, 0.9, 1.4), s * 0.7, s, between(r, 0.7, 0.9));
  return place(g, x, 0, z, between(r, 0, Math.PI), between(r, -0.25, 0.25));
}

function pillarParts(o: Required<PillarOptions>, p: Parts, x = 0, z = 0, capital = true): number {
  const r = rng(o.seed * 7919 + (o.broken ? 1 : 0));
  const h = Math.max(o.height * PX, 0.8);
  addPlinth(p, x, z);
  if (o.broken) {
    const top = h * between(r, 0.55, 0.8);
    p.add('stoneTop', brokenShaft(r, PLINTH, top, x, z));
    addBands(p, PLINTH, top - PLINTH, x, z, top - 0.3);
    addRune(p, o.rune, PLINTH + 0.25, Math.min(0.9, (top - PLINTH) * 0.5), SHAFT / 2);
    // The pieces that fell off, by the plinth on the two sides the camera sees.
    p.add('stoneTop', chunk(r, 0.24, x + 0.62, z + between(r, -0.2, 0.25)), chunk(r, 0.18, x + between(r, -0.3, 0.2), z + 0.66));
    if (o.moss) {
      p.add('moss', patch(r, 0.2, x + between(r, -0.08, 0.08), top - 0.05, z + between(r, -0.08, 0.08), 0.05, 6));
    }
    return top;
  }
  const capH = 0.2;
  const shaftLen = h - PLINTH - capH;
  p.add('stoneTop', shaft(PLINTH, shaftLen, x, z));
  addBands(p, PLINTH, shaftLen, x, z);
  addRune(p, o.rune, PLINTH + shaftLen * 0.3, shaftLen * 0.38, SHAFT / 2);
  if (capital) {
    p.add('stoneLight', taperedBox(0.72, capH * 0.45, 0.72, 1.12, x, h - capH, z));
    p.add('stoneTop', box(0.84, capH * 0.55, 0.84, x, h - capH * 0.55, z));
    if (o.moss) p.add('moss', patch(r, 0.22, x - 0.12, h, z - 0.08, 0.04, 6));
  }
  if (o.moss) {
    // Moss gathers on the plinth's step, round the back corner, where the rain collects.
    p.add('moss', patch(r, 0.17, x - 0.3, PLINTH, z - 0.28, 0.035, 6), patch(r, 0.12, x + 0.3, PLINTH, z - 0.32, 0.03, 5));
  }
  return h;
}

function pillarDefaults(o: PillarOptions): Required<PillarOptions> {
  const broken = o.broken ?? false;
  return { height: o.height ?? 120, broken, rune: o.rune ?? (broken ? 'violet' : 'cyan'), moss: o.moss ?? true, seed: o.seed ?? 1 };
}

/** A carved ruin pillar: plinth, banded shaft, capital and a glowing rune; or broken off, with its pieces. */
export function createPillar(options: PillarOptions = {}): THREE.Group {
  const o = pillarDefaults(options);
  const name = o.broken ? 'pillar-broken' : 'pillar';
  return assemble(name, `${name}:${JSON.stringify(o)}`, () => {
    const p = new Parts();
    pillarParts(o, p);
    return p;
  });
}

export interface ArchOptions {
  /** Outside width along x, in tiles. Default 3.1 (the mockup's gate). */
  span?: number;
  /** Height of the lintel's underside, in mockup pixels. Default 110. */
  height?: number;
  /** The lintel snapped, its end on the ground, the keystone gone. */
  broken?: boolean;
  seed?: number;
}

/** The arch: two pillars, stepped corbels, a lintel and a keystone with a cyan rune (the district gate). */
export function createArch(options: ArchOptions = {}): THREE.Group {
  const o = { span: options.span ?? FOOTPRINT.arch.w, height: options.height ?? 110, broken: options.broken ?? false, seed: options.seed ?? 3 };
  const name = o.broken ? 'arch-broken' : 'arch';
  return assemble(name, `${name}:${JSON.stringify(o)}`, () => {
    const p = new Parts();
    const r = rng(o.seed * 104729);
    const h = o.height * PX;
    const lintelH = 18 * PX + 0.04;
    const xL = -o.span / 2 + 0.35;
    const xR = o.span / 2 - 0.35;
    for (const x of [xL, xR]) {
      pillarParts({ height: o.height, broken: false, rune: 'none', moss: true, seed: o.seed + (x > 0 ? 1 : 0) }, p, x, 0, false);
      // The impost block the lintel rests on.
      p.add('stoneLight', box(0.8, 0.1, 0.78, x, h - 0.1, 0));
    }
    // Stepped corbels: two courses reaching in from each side, so the opening reads as an arch.
    const inner = (xR - xL) / 2 - SHAFT / 2;
    for (const side of [-1, 1]) {
      const base = side < 0 ? xL + SHAFT / 2 : xR - SHAFT / 2;
      if (o.broken && side > 0) continue;
      p.add('stoneTop', box(inner * 0.34, 0.14, 0.56, base - side * inner * 0.17, h - 0.28, 0));
      p.add('stoneTop', box(inner * 0.18, 0.14, 0.56, base - side * (inner * 0.34 + inner * 0.09), h - 0.14, 0));
    }
    if (!o.broken) {
      p.add('stoneTop', box(o.span, lintelH, 0.7, 0, h, 0));
      // A thin cornice on top, and the keystone standing proud in the middle.
      p.add('stoneLight', box(o.span + 0.1, 0.06, 0.78, 0, h + lintelH, 0));
      p.add('stoneTop', taperedBox(0.42, lintelH + 0.26, 0.8, 0.86, 0, h - 0.12, 0));
      // The gate's mark: a cyan rune on the keystone's front.
      p.addAs('cyan', 'glow', box(0.05, 0.3, 0.012, 0, h + 0.0, 0.4 + 0.006), box(0.2, 0.05, 0.012, 0, h + 0.18, 0.406));
      p.addAs('violet', 'glow', box(0.012, 0.22, 0.05, 0.21 + 0.006, h + 0.02, 0));
      p.add('moss', patch(r, 0.24, -o.span * 0.28, h + lintelH + 0.06, -0.1, 0.04, 7, 0.7), patch(r, 0.16, o.span * 0.33, h + lintelH + 0.06, 0.12, 0.035, 6, 0.8));
    } else {
      // The lintel snapped at about 60%: the left part still on its pillar, ending in a ragged break.
      const keep = o.span * 0.58;
      const x0 = -o.span / 2;
      const bottom = [
        new THREE.Vector3(x0, h, -0.35),
        new THREE.Vector3(x0 + keep, h, -0.35),
        new THREE.Vector3(x0 + keep - 0.18, h, 0.35),
        new THREE.Vector3(x0, h, 0.35),
      ];
      const top = [
        new THREE.Vector3(x0, h + lintelH, -0.35),
        new THREE.Vector3(x0 + keep - 0.28, h + lintelH, -0.35),
        new THREE.Vector3(x0 + keep - 0.06, h + lintelH, 0.35),
        new THREE.Vector3(x0, h + lintelH, 0.35),
      ];
      p.add('stoneTop', prismFromRings(bottom, top));
      p.add('stoneLight', box(keep - 0.25, 0.06, 0.78, x0 + (keep - 0.25) / 2, h + lintelH, 0));
      // The fallen end, lying across the gate's foot, and rubble.
      const fallen = box(o.span * 0.4, lintelH, 0.66, 0, 0, 0);
      p.add('stoneTop', place(fallen, xR - 0.55, 0, 0.55, 0.5, 0.12));
      for (let k = 0; k < 3; k++) p.add('stoneTop', chunk(r, 0.2, between(r, -0.4, 0.7), between(r, 0.3, 0.8)));
      p.add('moss', patch(r, 0.26, x0 + 0.5, h + lintelH + 0.06, 0, 0.04, 7, 0.7), patch(r, 0.2, xR - 0.4, 0.02, 0.85, 0.03, 6));
      p.addAs('violet', 'glow', box(0.05, 0.26, 0.012, xL, h - 0.6, 0.35 + 0.012));
    }
    return p;
  });
}

export interface WallOptions {
  /** Length along x, in tiles. Default 1.6. */
  length?: number;
  /** Height in mockup pixels. Default 26 (the mockup's low wall); up to about 90 reads as a ruined wall. */
  height?: number;
  /** Thickness along z, in tiles. Default 0.6. */
  depth?: number;
  seed?: number;
}

/** A broken wall: courses of cut blocks, the top course half gone, moss and rubble at its foot. */
export function createBrokenWall(options: WallOptions = {}): THREE.Group {
  const o = { length: options.length ?? FOOTPRINT.wall.w, height: options.height ?? 26, depth: options.depth ?? FOOTPRINT.wall.d, seed: options.seed ?? 5 };
  return assemble('wall-broken', `wall:${JSON.stringify(o)}`, () => {
    const p = new Parts();
    const r = rng(o.seed * 15485863);
    const H = Math.max(o.height * PX, 0.3);
    const courses = Math.max(2, Math.round(H / 0.3));
    const ch = H / courses;
    const gap = 0.025;
    const x0 = -o.length / 2;
    for (let c = 0; c < courses; c++) {
      const top = c === courses - 1;
      let x = x0 - (c % 2 ? between(r, 0.1, 0.25) : 0);
      while (x < o.length / 2 - 0.05) {
        const len = between(r, 0.4, 0.75);
        const a = Math.max(x, x0);
        const b = Math.min(x + len, o.length / 2);
        x += len;
        if (b - a < 0.1) continue;
        // The top course has lost most of its blocks, and the ones left lean and sit unevenly.
        if (top && r() < 0.45) continue;
        if (c === courses - 2 && b > o.length * 0.25 && r() < 0.3) continue;
        const inset = between(r, 0, 0.04);
        const blockH = ch - gap + (top ? between(r, -0.06, 0.02) : 0);
        const g = taperedBox(b - a - gap, blockH, o.depth - inset * 2, top ? between(r, 0.82, 0.95) : 0.97);
        place(g, (a + b) / 2, c * ch, between(r, -0.02, 0.02), top ? between(r, -0.08, 0.08) : 0);
        p.add(r() < 0.25 ? 'wallSide' : 'wall', g);
        if (top && r() < 0.5) p.add('moss', patch(r, 0.12, (a + b) / 2, c * ch + blockH, 0, 0.03, 5));
      }
    }
    // Rubble and moss at the foot of the wall, in front of it.
    for (let k = 0; k < 4; k++) p.add('wall', chunk(r, 0.17, between(r, x0 + 0.1, -x0 - 0.1), o.depth / 2 + between(r, 0.08, 0.3)));
    p.add('moss', patch(r, 0.24, between(r, x0, 0), 0.01, o.depth / 2 + 0.15, 0.025, 7, 0.6));
    return p;
  });
}
