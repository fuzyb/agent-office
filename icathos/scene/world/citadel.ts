// The citadel: the floating island, its ruins and arch, the obelisk with its glow, and the conduits to the
// workstations. Shapes and positions follow the mockup's renderVals() (see layout.ts); colours are the
// mockup's palette, baked into the vertices so the scene reads exactly like the approved artboard.
import * as THREE from 'three';
import { S, heightToWorld } from '../iso.js';
import { ARCH, GRID, OBELISK, PILLARS, RUBBLE, STATIONS, WALL, islandTiles, onIsland, type Prism } from '../layout.js';
import { PALETTE } from '../palette.js';
import { groundGlow, spriteGlow, glowMaterial } from './glow.js';
import { bakedMaterial, merge, outwardTriangles, paintByNormal, prismGeometry, shadeGeometry, type FaceColors } from './mesh.js';
import { seeded } from './shade.js';
import { createStation, type StationVisual } from './stations.js';

const STONE: FaceColors = { top: PALETTE.stoneTop, left: PALETTE.stoneLight, right: PALETTE.stoneShadow };
const STONE_DARK: FaceColors = { top: '#55586c', left: '#43455a', right: '#36384a' }; // the mockup's wall
const CARVED: FaceColors = { top: '#666a7e', left: '#545768', right: '#404252' };
const MOSS: FaceColors = { top: PALETTE.mossLight, left: PALETTE.moss, right: '#25392f' };
const RIM: FaceColors = { top: PALETTE.stone, left: '#2b2d3d', right: '#222433' };

const TILE_COLOR = { stone: PALETTE.stone, 'stone-alt': PALETTE.stoneAlt, moss: PALETTE.moss } as const;
/** How deep the island's slab is, under its tiles. */
const SLAB = 0.38;

export interface Citadel {
  group: THREE.Group;
  stations: StationVisual[];
  /** The obelisk's world position at its base. */
  obeliskBase: THREE.Vector3;
  /** Advance ambient motion (the crystal's hover). Not a state: nothing here says anything about work. */
  update(seconds: number, reducedMotion: boolean): void;
}

export function buildCitadel(): Citadel {
  const group = new THREE.Group();
  group.name = 'citadel';
  const mat = bakedMaterial();

  group.add(named(new THREE.Mesh(merge([tilesGeometry(), rimGeometry(), ...ruinGeometries()]), mat), 'island'));
  group.add(named(new THREE.LineSegments(tileEdges(), new THREE.LineBasicMaterial({ color: PALETTE.tileStroke })), 'tile-edges'));
  group.add(named(new THREE.Mesh(merge([undersideGeometry(), ...fragmentGeometries()]), mat), 'rock'));

  const stations = STATIONS.map((s) => createStation(s));
  for (const s of stations) group.add(s.object);

  group.add(conduits());

  const ob = obelisk();
  group.add(ob.object);

  return {
    group,
    stations,
    obeliskBase: new THREE.Vector3(OBELISK.i, 0, OBELISK.j),
    update(seconds, reducedMotion) {
      ob.update(seconds, reducedMotion);
    },
  };
}

function named<T extends THREE.Object3D>(o: T, name: string): T {
  o.name = name;
  return o;
}

/** The tiles, flat at y = 0, in the mockup's checkerboard with its moss pattern. */
function tilesGeometry(): THREE.BufferGeometry {
  const tiles = islandTiles();
  const pos = new Float32Array(tiles.length * 18);
  const col = new Float32Array(tiles.length * 18);
  const c = new THREE.Color();
  tiles.forEach((t, n) => {
    const { i, j } = t;
    // two triangles, counter-clockwise seen from above (normal +y)
    const quad = [i, 0, j, i, 0, j + 1, i + 1, 0, j + 1, i, 0, j, i + 1, 0, j + 1, i + 1, 0, j];
    pos.set(quad, n * 18);
    c.set(TILE_COLOR[t.kind]);
    for (let v = 0; v < 6; v++) c.toArray(col, n * 18 + v * 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** The tile outlines (the mockup strokes every tile in #1d1f2c), each edge once, lifted a hair off the ground. */
function tileEdges(): THREE.BufferGeometry {
  const seen = new Set<string>();
  const pts: number[] = [];
  const y = 0.004;
  const edge = (a: [number, number], b: [number, number]) => {
    const k = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? `${a}-${b}` : `${b}-${a}`;
    if (seen.has(k)) return;
    seen.add(k);
    pts.push(a[0], y, a[1], b[0], y, b[1]);
  };
  for (const { i, j } of islandTiles()) {
    edge([i, j], [i + 1, j]);
    edge([i + 1, j], [i + 1, j + 1]);
    edge([i, j + 1], [i + 1, j + 1]);
    edge([i, j], [i, j + 1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

/** The island's slab: a skirt down every outer tile edge, so the tiles read as cut stone, not paper. */
function rimGeometry(): THREE.BufferGeometry {
  const has = (i: number, j: number) => i >= 0 && j >= 0 && i < GRID && j < GRID && onIsland(i, j);
  const tris: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [];
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const wall = (ax: number, az: number, bx: number, bz: number) => {
    tris.push([V(ax, 0, az), V(bx, 0, bz), V(bx, -SLAB, bz)], [V(ax, 0, az), V(bx, -SLAB, bz), V(ax, -SLAB, az)]);
  };
  for (const { i, j } of islandTiles()) {
    if (!has(i, j + 1)) wall(i, j + 1, i + 1, j + 1);
    if (!has(i + 1, j)) wall(i + 1, j, i + 1, j + 1);
    if (!has(i, j - 1)) wall(i, j, i + 1, j);
    if (!has(i - 1, j)) wall(i, j, i, j + 1);
  }
  // each wall faces away from its own tile: wind against the island's centre, edge by edge
  const g = outwardTriangles(tris, new THREE.Vector3(6, 0, 6), true);
  return paintByNormal(g, (nx, _ny, nz) => (nz > 0.5 ? RIM.left : nx > 0.5 ? RIM.right : RIM.right));
}

/** The floating rock under the island: jagged rings narrowing to a point, darker towards the tip. */
function undersideGeometry(): THREE.BufferGeometry {
  const rand = seeded(7);
  const cx = 6;
  const cz = 6;
  const seg = 30;
  const rings: { r: number; y: number; jitter: number; dx: number; dz: number }[] = [
    { r: 5.95, y: -SLAB + 0.02, jitter: 0.12, dx: 0, dz: 0 },
    { r: 5.5, y: -1.2, jitter: 0.45, dx: 0.1, dz: 0.1 },
    { r: 4.3, y: -2.5, jitter: 0.6, dx: 0.3, dz: 0.35 },
    { r: 2.8, y: -3.9, jitter: 0.5, dx: 0.6, dz: 0.7 },
    { r: 1.3, y: -5.2, jitter: 0.35, dx: 0.8, dz: 1.0 },
  ];
  const ring = rings.map((rg) =>
    Array.from({ length: seg }, (_, s) => {
      const th = (s / seg) * Math.PI * 2;
      const r = rg.r + (rand() - 0.5) * 2 * rg.jitter;
      const y = rg.y + (rand() - 0.5) * 0.5;
      return new THREE.Vector3(cx + rg.dx + r * Math.cos(th), y, cz + rg.dz + r * Math.sin(th));
    }),
  );
  const tip = new THREE.Vector3(cx + 1.0, -6.6, cz + 1.3);
  const pos: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, centre: THREE.Vector3) => {
    const n = new THREE.Vector3().subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b));
    const out = new THREE.Vector3().addVectors(a, b).add(c).divideScalar(3).sub(centre);
    out.y = 0;
    if (n.dot(out) < 0) pos.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
    else pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  const centre = new THREE.Vector3(cx, 0, cz);
  for (let k = 0; k < ring.length - 1; k++) {
    for (let s = 0; s < seg; s++) {
      const a = ring[k][s];
      const b = ring[k][(s + 1) % seg];
      const c = ring[k + 1][(s + 1) % seg];
      const d = ring[k + 1][s];
      tri(a, b, c, centre);
      tri(a, c, d, centre);
    }
  }
  const last = ring[ring.length - 1];
  for (let s = 0; s < seg; s++) tri(last[s], last[(s + 1) % seg], tip, centre);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return shadeGeometry(g, '#2a2d42', (_x, y) => Math.min(0.62, Math.max(0, -y / 9)));
}

/** Loose fragments of rock drifting below the island (the mockup's second, darker shard). */
function fragmentGeometries(): THREE.BufferGeometry[] {
  const rand = seeded(23);
  const chunks: [number, number, number, number][] = [
    [-1.6, -2.6, 8.6, 0.75],
    [12.9, -2.0, 3.2, 0.55],
    [10.8, -4.4, 12.6, 0.9],
    [-0.4, -5.2, 12.4, 0.45],
  ];
  return chunks.map(([x, y, z, s]) => {
    const g = new THREE.IcosahedronGeometry(s, 0).toNonIndexed();
    const p = g.getAttribute('position');
    for (let v = 0; v < p.count; v++) p.setY(v, p.getY(v) * (p.getY(v) < 0 ? 1.8 : 0.6));
    // jitter whole triangles' shared corners consistently: scale per corner by a seeded amount keyed on its position
    const jitter = new Map<string, number>();
    for (let v = 0; v < p.count; v++) {
      const k = `${p.getX(v).toFixed(3)},${p.getY(v).toFixed(3)},${p.getZ(v).toFixed(3)}`;
      if (!jitter.has(k)) jitter.set(k, 0.8 + rand() * 0.4);
      const f = jitter.get(k)!;
      p.setXYZ(v, p.getX(v) * f + x, p.getY(v) * f + y, p.getZ(v) * f + z);
    }
    return shadeGeometry(g, '#242638', (_x, yy) => Math.min(0.5, Math.max(0.15, -yy / 10)));
  });
}

/** Ruins: the rim pillars (broken tops, a carved band, moss), the arch, the low wall and rubble. */
function ruinGeometries(): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  const rand = seeded(11);
  const pillar = (p: Prism, broken: boolean, moss: boolean) => {
    parts.push(prismGeometry(p, STONE));
    // a carved band a quarter of the way up
    const band = Math.round(p.h * 0.22);
    parts.push(prismGeometry({ i: p.i - 0.05, j: p.j - 0.05, w: p.w + 0.1, d: p.d + 0.1, h: 7, z0: p.z0 + band }, CARVED));
    // a plinth
    parts.push(prismGeometry({ i: p.i - 0.08, j: p.j - 0.08, w: p.w + 0.16, d: p.d + 0.16, h: 6, z0: p.z0 }, STONE_DARK));
    if (broken) {
      // a broken stub on top: a smaller block, off-centre
      const w = 0.3 + rand() * 0.15;
      const d = 0.3 + rand() * 0.15;
      parts.push(prismGeometry({ i: p.i + rand() * (p.w - w), j: p.j + rand() * (p.d - d), w, d, h: 8 + Math.round(rand() * 10), z0: p.z0 + p.h }, STONE));
    }
    if (moss) parts.push(prismGeometry({ i: p.i + 0.04, j: p.j + 0.04, w: p.w - 0.25, d: p.d - 0.08, h: 3, z0: p.z0 + p.h }, MOSS));
  };
  PILLARS.forEach((p, n) => pillar(p, n % 2 === 0, n % 3 === 1));
  pillar(ARCH.left, false, false);
  pillar(ARCH.right, false, true);
  parts.push(prismGeometry(ARCH.lintel, STONE));
  // the keystone over the gate
  parts.push(prismGeometry({ i: ARCH.lintel.i + 1.35, j: ARCH.lintel.j - 0.05, w: 0.4, d: 0.8, h: 14, z0: ARCH.lintel.z0 + ARCH.lintel.h }, CARVED));
  parts.push(prismGeometry(WALL, STONE_DARK));
  parts.push(prismGeometry({ i: WALL.i + 0.2, j: WALL.j + 0.05, w: 0.6, d: 0.5, h: 10, z0: WALL.h }, STONE_DARK));
  for (const r of RUBBLE) parts.push(prismGeometry(r, STONE));
  return parts;
}

/** The conduits: glowing lines in the ground from the obelisk to each workstation. */
function conduits(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'conduits';
  const core = new THREE.MeshBasicMaterial({ color: PALETTE.cyan, transparent: true, opacity: 0.55, depthWrite: false });
  const halo = glowMaterial(PALETTE.cyan, 0.18);
  for (const s of STATIONS) {
    const a = new THREE.Vector2(OBELISK.i, OBELISK.j);
    const b = new THREE.Vector2(s.socket[0], s.socket[1]);
    const len = a.distanceTo(b);
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const line = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.05), core);
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.32), halo);
    for (const m of [line, glow]) {
      m.rotation.set(-Math.PI / 2, 0, -ang);
      m.position.set(mid.x, 0.008, mid.y);
      m.renderOrder = 1;
      g.add(m);
    }
  }
  return g;
}

/** The crystal obelisk: a plinth, the faceted crystal hovering over it, its halo and the glow it casts. */
function obelisk(): { object: THREE.Group; update(seconds: number, reducedMotion: boolean): void } {
  const g = new THREE.Group();
  g.name = 'obelisk';
  const { i, j } = OBELISK;
  const plinth = merge([
    prismGeometry({ i: i - 0.65, j: j - 0.65, w: 1.3, d: 1.3, h: 8, z0: 0 }, STONE_DARK),
    prismGeometry({ i: i - 0.45, j: j - 0.45, w: 0.9, d: 0.9, h: 6, z0: 8 }, CARVED),
  ]);
  g.add(new THREE.Mesh(plinth, bakedMaterial()));

  // The crystal: four corners at its base (the screen-left and screen-right ones 18 px out, as in the mockup),
  // narrowing to 10 px at the shoulder (160 px up) and to a point at 190 px.
  const side = 18 / (Math.SQRT2 * S); // 18 artboard px across the screen
  const depth = 0.12;
  const base = [new THREE.Vector3(-side, 0, side), new THREE.Vector3(depth, 0, depth), new THREE.Vector3(side, 0, -side), new THREE.Vector3(-depth, 0, -depth)];
  const k = OBELISK.shoulderHalfWidth / OBELISK.halfWidth;
  const sh = heightToWorld(OBELISK.shoulder);
  const top = heightToWorld(OBELISK.height);
  const shoulder = base.map((v) => new THREE.Vector3(v.x * k, sh, v.z * k));
  const apex = new THREE.Vector3(0, top, 0);
  const bottom = new THREE.Vector3(0, -0.18, 0);
  const tris: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [];
  for (let n = 0; n < 4; n++) {
    const a = base[n];
    const b = base[(n + 1) % 4];
    const c = shoulder[(n + 1) % 4];
    const d = shoulder[n];
    tris.push([a, b, c], [a, c, d]); // sides
    tris.push([d, c, apex]); // tip
    tris.push([a, b, bottom]); // the point underneath
  }
  const crystalGeo = outwardTriangles(tris, new THREE.Vector3(0, sh / 2, 0));
  // screen-left faces (towards -i,+j) in the mockup's light cyan, screen-right ones darker
  paintByNormal(crystalGeo, (nx, ny, nz) => (ny < -0.3 ? '#14607a' : nz - nx > 0 ? PALETTE.cyanDeep : PALETTE.cyanDark));
  const crystal = new THREE.Group();
  crystal.add(new THREE.Mesh(crystalGeo, bakedMaterial()));
  // the mockup's soft pale sheen over the left face
  const sheen = spriteGlow(PALETTE.cyanPale, 0.35, 1);
  sheen.scale.set(0.55, top * 0.95, 1);
  sheen.position.set(-0.12, top * 0.5, 0.12);
  crystal.add(sheen);
  const crown = spriteGlow(PALETTE.cyan, 0.5, 2.4);
  crown.position.set(0, top * 0.82, 0);
  crystal.add(crown);
  const base0 = heightToWorld(14) + 0.22;
  crystal.position.set(i, base0, j);
  g.add(crystal);

  // its glow on the ground: the mockup's 150 x 75 px ellipse, a circle of 150 px on the ground
  g.add(groundGlow(i, 0.012, j, 150 / S, PALETTE.cyan, 0.55));
  const halo = spriteGlow(PALETTE.cyan, 0.22, 4.2);
  halo.position.set(i, top * 0.45, j);
  g.add(halo);

  return {
    object: g,
    update(seconds, reducedMotion) {
      crystal.position.y = base0 + (reducedMotion ? 0 : Math.sin(seconds * 1.4) * 0.06);
    },
  };
}
