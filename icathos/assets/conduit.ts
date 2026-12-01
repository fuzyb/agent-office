// Conduits: the glowing channels that carry the obelisk's light to every workstation (the mockup's cyan lines
// from the crystal to each desk). A stone-lipped channel cut into the floor, a bright core and a soft glow over
// it, with a socket at each end.
//
// - createConduitRun(from, to): a straight run between two ground points (x, z), any direction;
// - createConduit(kind): one-tile pieces for grid layouts (straight, corner, tee, cross, end), centred on the
//   tile, their arms reaching the tile's edge midpoints (straight runs along x);
// - createConduitPulse(): a bead of light the scene can slide along a run (pointAlongConduit).
import * as THREE from 'three';
import { Parts, assemble, box, chamferRing, prismFromRings } from './geometry.js';
import { shard } from './fx.js';

export type ConduitColor = 'cyan' | 'violet';

/** The channel's cross-section, in tiles. */
export const CONDUIT = { width: 0.24, lip: 0.05, core: 0.05, glow: 0.3 } as const;

/** A channel `length` long along +x from x = 0, centred on z = 0. */
function channel(p: Parts, length: number, color: ConduitColor, x0 = 0): void {
  if (length <= 0.01) return;
  const cx = x0 + length / 2;
  const off = CONDUIT.width / 2 - CONDUIT.lip / 2;
  p.add('stoneLight', box(length, 0.045, CONDUIT.lip, cx, 0, -off), box(length, 0.045, CONDUIT.lip, cx, 0, off));
  p.add('tileStroke', box(length, 0.012, CONDUIT.width - CONDUIT.lip * 2, cx, 0, 0));
  p.addAs(color, 'glow', box(length, 0.022, CONDUIT.core, cx, 0.006, 0));
  // The soft light spilling over the lips: a translucent strip, a little wider than the channel.
  const glow = new THREE.PlaneGeometry(length, CONDUIT.glow).toNonIndexed();
  glow.deleteAttribute('normal');
  glow.deleteAttribute('uv');
  glow.rotateX(-Math.PI / 2);
  glow.translate(cx, 0.05, 0);
  p.addAs(color, 'holo', glow);
}

/** A socket: an octagonal stone collar with a glowing cap, where a run starts, ends or branches. */
function socket(p: Parts, color: ConduitColor, x = 0, z = 0): void {
  const r = chamferRing(0.34, 0.34, 0.09, 0);
  p.add('stoneTop', prismFromRings(r, r.map((q) => new THREE.Vector3(q.x * 0.9, 0.08, q.z * 0.9)), x, 0, z));
  p.addAs(color, 'glow', box(0.14, 0.03, 0.14, x, 0.08, z));
}

/** A straight run between two ground points, with sockets at both ends. Equal lengths share geometry. */
export function createConduitRun(from: [number, number], to: [number, number], color: ConduitColor = 'cyan'): THREE.Group {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const length = Math.hypot(dx, dz);
  const len = Math.round(length * 100) / 100;
  const run = assemble('conduit-run', `conduit-run:${len}:${color}`, () => {
    const p = new Parts();
    channel(p, len, color);
    socket(p, color, 0, 0);
    socket(p, color, len, 0);
    return p;
  });
  run.position.set(from[0], 0, from[1]);
  run.rotation.y = -Math.atan2(dz, dx);
  run.userData.from = from;
  run.userData.to = to;
  return run;
}

export type ConduitKind = 'straight' | 'corner' | 'tee' | 'cross' | 'end';

/** Which tile edges each piece reaches: +x, +z, -x, -z. */
const ARMS: Record<ConduitKind, [boolean, boolean, boolean, boolean]> = {
  straight: [true, false, true, false],
  corner: [true, true, false, false],
  tee: [true, true, true, false],
  cross: [true, true, true, true],
  end: [true, false, false, false],
};

/** A one-tile conduit piece, centred on the tile. Rotate it in quarter turns to fit a layout. */
export function createConduit(kind: ConduitKind = 'straight', color: ConduitColor = 'cyan'): THREE.Group {
  return assemble(`conduit-${kind}`, `conduit:${kind}:${color}`, () => {
    const p = new Parts();
    const arms = ARMS[kind];
    if (kind === 'straight') {
      channel(p, 1, color, -0.5);
      return p;
    }
    arms.forEach((on, k) => {
      if (!on) return;
      const arm = new Parts();
      channel(arm, 0.5, color, 0);
      // Rotate the arm (built along +x) to its edge.
      for (const b of arm.bake()) {
        b.geometry.deleteAttribute('normal');
        b.geometry.rotateY((-k * Math.PI) / 2);
        p.addAs(b.key, b.kind, b.geometry);
      }
    });
    socket(p, color, 0, 0);
    return p;
  });
}

/** A bead of light to slide along a conduit, 8 triangles. */
export function createConduitPulse(color: 'cyanPale' | 'violet' = 'cyanPale'): THREE.Group {
  return assemble('conduit-pulse', `conduit-pulse:${color}`, () => new Parts().addAs(color, 'glow', shard(0.06, 1, 0, 0.08, 0)));
}

/** The point a fraction f (0 to 1) of the way along a run, on the ground: where to put a pulse. */
export function pointAlongConduit(from: [number, number], to: [number, number], f: number): THREE.Vector3 {
  const t = THREE.MathUtils.clamp(f, 0, 1);
  return new THREE.Vector3(from[0] + (to[0] - from[0]) * t, 0, from[1] + (to[1] - from[1]) * t);
}
