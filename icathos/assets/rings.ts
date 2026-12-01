// Status rings: the glowing ring at a unit's feet that tells its state at a glance (the mockup's 16 x 7 px
// ellipse round each unit, thicker when selected).
//
// Stage 2 has three rings: working (cyan, with three arcs circling it), needs you (gold, with a ripple
// spreading out) and done (green, steady). Any other state (paused, idle, whatever the feed sends) shows no
// ring in Stage 2: ringStateFor() returns null for it. Every ring is unlit and drawn from shared palette materials.
// This is the kit's own display rule, not the API's state list (icathos/api, #21), which it never redefines.
import * as THREE from 'three';
import { flatRing, glowFadeMaterial } from './fx.js';
import { Parts } from './geometry.js';
import { material } from './materials.js';
import type { PaletteKey } from './palette.js';

/** The states that have a ring in Stage 2. */
export type RingState = 'working' | 'needs-you' | 'done';
export const RING_STATES: readonly RingState[] = ['working', 'needs-you', 'done'];

export const RING_KEY: Record<RingState, PaletteKey> = { working: 'working', 'needs-you': 'needsYou', done: 'done' };

/** The ring a unit in this state shows: working, needs you or done; null for any other state (no ring in Stage 2). */
export function ringStateFor(state: string): RingState | null {
  return (RING_STATES as readonly string[]).includes(state) ? (state as RingState) : null;
}

/** The mockup's ring: 16 px across on the artboard (rx 16, ry 7 is a circle seen at 30 degrees). */
export const RING = {
  radius: 16 / (34 * Math.SQRT2),
  width: 0.045,
  /** A selected unit's ring gets a second band just outside the first, as the mockup thickens it. */
  selectScale: 1.15,
  y: 0.012,
} as const;

/** One geometry, made once, with flat normals. */
function once(build: () => THREE.BufferGeometry): () => THREE.BufferGeometry {
  let g: THREE.BufferGeometry | undefined;
  return () => (g ??= build());
}
const baked = (geos: THREE.BufferGeometry[]) => new Parts().addAs('working', 'glow', ...geos).bake()[0].geometry;

/** The ring band. */
export const ringGeometry = once(() => baked([flatRing(RING.radius - RING.width / 2, RING.radius + RING.width / 2, RING.y, 32)]));

/** Working: three short arcs just outside the ring, which updateStatusRing() turns. */
export const dashGeometry = once(() =>
  baked(
    [0, 1, 2].map((k) => {
      const g = new THREE.RingGeometry(RING.radius + 0.045, RING.radius + 0.07, 8, 1, (k * 2 * Math.PI) / 3, Math.PI / 4.5).toNonIndexed();
      g.deleteAttribute('normal');
      g.deleteAttribute('uv');
      g.rotateX(-Math.PI / 2);
      return g.translate(0, RING.y, 0);
    }),
  ),
);

/** Needs you: three thin bands fading outwards (vertex alpha), which updateStatusRing() spreads and repeats. */
export const rippleGeometry = once(() => {
  const pos: number[] = [];
  const col: number[] = [];
  const bands = [
    { r: RING.radius + 0.06, a: 0.9 },
    { r: RING.radius + 0.12, a: 0.55 },
    { r: RING.radius + 0.18, a: 0.25 },
  ];
  const seg = 24;
  for (const b of bands) {
    const r0 = b.r - 0.012;
    const r1 = b.r + 0.012;
    for (let k = 0; k < seg; k++) {
      const t0 = (k / seg) * Math.PI * 2;
      const t1 = ((k + 1) / seg) * Math.PI * 2;
      // Two triangles a segment, wound to face up.
      for (const [r, t] of [[r0, t0], [r1, t1], [r1, t0], [r0, t0], [r0, t1], [r1, t1]] as [number, number][]) {
        pos.push(Math.cos(t) * r, RING.y, Math.sin(t) * r);
        col.push(1, 1, 1, b.a);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
});

/** The ring's shared unlit material for a state. */
export const ringMaterial = (state: RingState): THREE.Material => material(RING_KEY[state], 'glow');
/** The needs-you ripple's shared fading material. */
export const rippleMaterial = (): THREE.Material => glowFadeMaterial('needsYou');

export interface StatusRingOptions {
  /** The selected unit's ring: a second band just outside, as the mockup draws it thicker. */
  selected?: boolean;
}

/** A status ring on the ground at its origin. Children: band, select (if selected), dashes (working), ripple (needs you). */
export function createStatusRing(state: RingState, options: StatusRingOptions = {}): THREE.Group {
  if (!RING_STATES.includes(state)) throw new Error(`icathos/assets: no ${String(state)} ring in Stage 2 (only working, needs you and done have one)`);
  const g = new THREE.Group();
  g.name = 'status-ring';
  g.userData.icathosAsset = `ring-${state}`;
  g.userData.state = state;
  const mat = ringMaterial(state);
  const band = new THREE.Mesh(ringGeometry(), mat);
  band.name = 'band';
  g.add(band);
  if (options.selected) {
    const sel = new THREE.Mesh(ringGeometry(), mat);
    sel.name = 'select';
    sel.scale.setScalar(RING.selectScale);
    g.add(sel);
  }
  if (state === 'working') {
    const d = new THREE.Mesh(dashGeometry(), mat);
    d.name = 'dashes';
    g.add(d);
  }
  if (state === 'needs-you') {
    const r = new THREE.Mesh(rippleGeometry(), rippleMaterial());
    r.name = 'ripple';
    r.renderOrder = 1;
    g.add(r);
  }
  return g;
}

/** How a ring moves at time t: the working arcs' turn, the needs-you ripple's spread, and the band's pulse. */
export function ringMotion(state: RingState, seconds: number): { turn: number; spread: number; pulse: number } {
  if (state === 'working') return { turn: seconds * 1.6, spread: 1, pulse: 1 };
  if (state === 'needs-you') {
    const f = (((seconds * 0.7) % 1) + 1) % 1; // 0..1, repeating
    return { turn: 0, spread: 0.85 + 0.55 * f, pulse: 1 + 0.05 * Math.sin(seconds * Math.PI * 2 * 0.7) };
  }
  return { turn: 0, spread: 1, pulse: 1 };
}

/** Moves a ring to time t (transforms only; t = 0 for reduced motion). */
export function updateStatusRing(ring: THREE.Object3D, seconds: number): void {
  const m = ringMotion(ring.userData.state as RingState, seconds);
  ring.getObjectByName('band')?.scale.setScalar(m.pulse);
  const dashes = ring.getObjectByName('dashes');
  if (dashes) dashes.rotation.y = m.turn;
  ring.getObjectByName('ripple')?.scale.setScalar(m.spread);
}
