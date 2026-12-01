// The crystal obelisk at the citadel's heart: a stepped stone dais with runes, the floating crystal in the
// mockup's shape (190 px to the tip, its shoulder at 160 px), its pale sheen, a cyan and a violet halo, orbiting
// shards, and the mockup's radial ground glow (150 x 75 px, 3.1 tiles across).
//
// Origin: the crystal's axis on the ground. The mockup puts it at P(5.75, 5.75).
// The crystal is unlit: its faces carry the mockup's own colours (left #2bb8d6, right #1b7f9c, sheen #9ff3ff),
// so it glows the same by day or night. updateObelisk() animates it; with no call it simply stands still.
import * as THREE from 'three';
import { flatRing, glowDiscGeometry, glowFadeMaterial, shard } from './fx.js';
import { PX, Parts, assemble, box, chamferRing, prismFromRings } from './geometry.js';
import type { PaletteKey } from './palette.js';

/** The mockup's measurements, in world units. */
export const OBELISK = {
  /** Tip of the crystal: 190 px. */
  tip: 190 * PX,
  /** The shoulder where the faces turn into the point: 160 px. */
  shoulder: 160 * PX,
  /** The crystal is 36 px across at its foot on the artboard: a 0.53-tile square seen corner-on. */
  width: 36 / 68,
  /** The ground glow's radius: the mockup's 150 px ellipse. */
  glow: 150 / (34 * Math.SQRT2),
  /** The dais's top. */
  dais: 0.34,
} as const;

/** The crystal's faces, coloured by which way they face, as the mockup draws them. */
function crystalParts(p: Parts): void {
  const half = OBELISK.width / 2;
  const foot = OBELISK.dais + 0.5; // where the crystal is widest; below it, a point hangs over the dais
  const s = 0.62; // the shoulder's width as a fraction of the foot's
  const ring = (w: number, y: number) => [
    new THREE.Vector3(-w, y, -w),
    new THREE.Vector3(w, y, -w),
    new THREE.Vector3(w, y, w),
    new THREE.Vector3(-w, y, w),
  ];
  const lower = ring(half, foot);
  const upper = ring(half * s, OBELISK.shoulder);
  const tip = new THREE.Vector3(0, OBELISK.tip, 0);
  const root = new THREE.Vector3(0, OBELISK.dais + 0.08, 0);
  // Face k runs from corner k to corner k+1: 0 is -z, 1 is +x, 2 is +z, 3 is -x.
  const side: PaletteKey[] = ['cyanDeep', 'cyanDark', 'cyanDeep', 'cyanDark'];
  const point: PaletteKey[] = ['cyanDeep', 'cyanDark', 'cyanPale', 'cyanDark'];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, centre: THREE.Vector3) => {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    const out = new THREE.Vector3().addVectors(a, b).add(c).divideScalar(3).sub(centre);
    const [q, r] = n.dot(out) < 0 ? [c, b] : [b, c];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([a.x, a.y, a.z, q.x, q.y, q.z, r.x, r.y, r.z], 3));
    return g;
  };
  const mid = new THREE.Vector3(0, (foot + OBELISK.shoulder) / 2, 0);
  for (let k = 0; k < 4; k++) {
    const k2 = (k + 1) % 4;
    p.addAs(side[k], 'glow', tri(lower[k], lower[k2], upper[k2], mid), tri(lower[k], upper[k2], upper[k], mid));
    p.addAs(point[k], 'glow', tri(upper[k], upper[k2], tip, new THREE.Vector3(0, OBELISK.shoulder, 0)));
    // The point below: violet on the faces the camera sees, the crystal's second colour.
    p.addAs(k === 1 || k === 2 ? 'violet' : 'cyanDark', 'glow', tri(lower[k], lower[k2], root, new THREE.Vector3(0, foot, 0)));
  }
  // The pale sheen on the left (+z) face, as the mockup's blurred highlight: a translucent sliver just in front.
  const e = 0.006;
  const sheen = [
    new THREE.Vector3(-half * 0.7, foot + 0.2, half + e),
    new THREE.Vector3(half * 0.2, foot + 0.2, half + e),
    new THREE.Vector3(half * s * 0.1, OBELISK.shoulder - 0.3, half * s + e),
    new THREE.Vector3(-half * s * 0.6, OBELISK.shoulder - 0.3, half * s + e),
  ];
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute([sheen[0], sheen[1], sheen[2], sheen[0], sheen[2], sheen[3]].flatMap((v) => [v.x, v.y, v.z]), 3));
  p.addAs('cyanPale', 'holo', sg);
}

/** The dais: three octagonal steps, runes on the two faces the camera sees, and two crystal shards at its foot. */
function daisParts(p: Parts): void {
  const steps = [
    { w: 1.5, h: 0.12, key: 'stoneLight' as const },
    { w: 1.18, h: 0.12, key: 'stoneTop' as const },
    { w: 0.86, h: 0.1, key: 'stoneTop' as const },
  ];
  let y = 0;
  for (const s of steps) {
    const r = chamferRing(s.w, s.w, s.w * 0.22, 0);
    p.add(s.key, prismFromRings(r, r.map((q) => q.clone().setY(s.h)), 0, y, 0));
    y += s.h;
  }
  // Cyan inlay along the middle step's +x and +z faces, violet marks on the bottom step's corners.
  const t = 0.012;
  const mid = 1.18 / 2;
  p.addAs('cyan', 'glow', box(0.5, 0.03, t, 0, 0.165, mid + t / 2), box(t, 0.03, 0.5, mid + t / 2, 0.165, 0));
  p.addAs('violet', 'glow', box(0.1, 0.05, t, 0.42, 0.035, 0.75 + t / 2), box(t, 0.05, 0.1, 0.75 + t / 2, 0.035, 0.42));
  // Two crystals grown out of the dais.
  p.addAs('violet', 'glow', shard(0.07, 2.4, 0.5, 0.25, 0.3).rotateZ(-0.25));
  p.addAs('violet', 'glow', shard(0.05, 2.2, -0.32, 0.22, 0.52));
}

/** The two halos round the crystal: violet near the shoulder, cyan lower down. */
function haloParts(p: Parts): void {
  // Slightly tilted, so turning them about the crystal makes them sway.
  p.addAs('violet', 'holo', flatRing(0.66, 0.71, 0, 24).rotateZ(0.16).translate(0, 2.9, 0));
  p.addAs('cyan', 'holo', flatRing(0.9, 0.95, 0, 24).rotateX(-0.12).translate(0, 1.55, 0));
}

/** Three shards orbiting the crystal. */
function orbitParts(p: Parts): void {
  p.addAs('cyanPale', 'glow', shard(0.07, 1.8, 0.95, 2.2, 0), shard(0.05, 1.8, -0.55, 1.4, -0.8), shard(0.06, 1.8, -0.45, 2.7, 0.85));
}

export interface ObeliskParts {
  dais: THREE.Object3D;
  crystal: THREE.Object3D;
  halo: THREE.Object3D;
  orbit: THREE.Object3D;
  glow: THREE.Mesh;
}

/** The crystal obelisk. Its moving parts are children named crystal, halo, orbit and ground-glow. */
export function createObelisk(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'obelisk';
  const dais = assemble('obelisk-dais', 'obelisk:dais', () => {
    const p = new Parts();
    daisParts(p);
    return p;
  });
  const crystal = assemble('obelisk-crystal', 'obelisk:crystal', () => {
    const p = new Parts();
    crystalParts(p);
    return p;
  });
  crystal.name = 'crystal';
  const halo = assemble('obelisk-halo', 'obelisk:halo', () => {
    const p = new Parts();
    haloParts(p);
    return p;
  });
  halo.name = 'halo';
  const orbit = assemble('obelisk-orbit', 'obelisk:orbit', () => {
    const p = new Parts();
    orbitParts(p);
    return p;
  });
  orbit.name = 'orbit';
  const glow = new THREE.Mesh(glowDiscGeometry(OBELISK.glow, 28), glowFadeMaterial('cyan'));
  glow.name = 'ground-glow';
  glow.position.y = 0.012;
  glow.renderOrder = 1;
  // A flat light on the ground, not part of the obelisk's silhouette: framing and picking can skip it.
  glow.userData.decal = true;
  g.add(glow, dais, crystal, halo, orbit);
  g.userData.icathosAsset = 'obelisk';
  return g;
}

/** The obelisk's named parts. */
export function obeliskParts(o: THREE.Object3D): ObeliskParts {
  const get = (name: string) => {
    const c = o.getObjectByName(name);
    if (!c) throw new Error(`icathos/assets: obelisk has no ${name}`);
    return c;
  };
  return { dais: o.children.find((c) => c.name === 'obelisk-dais')!, crystal: get('crystal'), halo: get('halo'), orbit: get('orbit'), glow: get('ground-glow') as THREE.Mesh };
}

/**
 * Moves the obelisk to time `seconds`: the crystal hovers, the halos turn, the shards orbit. `energy` (0 to 1,
 * default 1) sizes the ground glow and halos, so the scene can brighten the obelisk as the day's work lands.
 * Only transforms change, never the shared materials. Pass seconds = 0 for reduced motion.
 */
export function updateObelisk(o: THREE.Object3D, seconds: number, energy = 1): void {
  const p = obeliskParts(o);
  const e = THREE.MathUtils.clamp(energy, 0, 1);
  p.crystal.position.y = Math.sin(seconds * 1.1) * 0.05;
  p.halo.rotation.y = seconds * 0.35;
  p.halo.position.y = Math.sin(seconds * 0.8 + 1) * 0.04;
  p.orbit.rotation.y = 0 - seconds * 0.5; // 0 - x, so t = 0 gives +0, not -0
  const glow = 0.7 + 0.3 * e;
  p.glow.scale.setScalar(glow * (1 + Math.sin(seconds * 1.6) * 0.03 * e));
  p.halo.scale.setScalar(0.85 + 0.15 * e);
}
