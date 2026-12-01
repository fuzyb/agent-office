import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ICATHOS_SIZE } from '../../../shared/maps/icathos-props';
import { loadModel, type ModelName } from '../models';
import { toonUnique } from '../toon';
import { lit } from '../station/kit';

/*
 * What every repeated thing on an Icathos map looks like: ONE place per kind of thing. Each kind has a
 * shape built in code (what's drawn at once, and all there is of the walkways and the obelisk), and
 * the island, the desk, the arch and the pylon have a model too (MODELS below: src/client/models/icathos/,
 * generated for Sky with Higgsfield), which takes its place once it has loaded. The builder (./index.ts)
 * only places them.
 *
 * Each asset is a list of parts, one per material, in the asset's own frame: standing on y = 0 at
 * its spot, facing +z. The builder draws every copy of a part as one instanced mesh, so a kind of
 * thing costs one draw call per part however many there are. A model that replaces a placeholder
 * should keep that: few materials, its pivot at its base, the size in ICATHOS_SIZE.
 */

/** A piece of an asset in one material. `shadow`: it casts one (the builder leaves that off in lite mode). */
export interface Part {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  shadow: boolean;
}

/** The map's few materials: greys for the blockout, and the cyan glow for runes and status. */
export interface IcathosMats {
  /** Worked stone: the islands' tops, the desks, the arch. */
  stone: THREE.MeshToonMaterial;
  /** Raw rock: under the islands, the desks' pedestals, the pylons. */
  rock: THREE.MeshToonMaterial;
  /** Darker stone: the obelisk's shaft, the walkways' rails, board frames. */
  trim: THREE.MeshToonMaterial;
  /** Runes, holograms, crystals: unlit cyan. */
  glow: THREE.MeshBasicMaterial;
}

/** The map's own materials (not the shared cache: setLook recolors the trim), freed with it. */
export function icathosMats(pal: { stone: string; floor: string; trim: string; glow: string }): IcathosMats {
  return { stone: toonUnique(pal.stone), rock: toonUnique(pal.floor), trim: toonUnique(pal.trim), glow: lit(pal.glow) };
}

/** Pieces in the same material, as one geometry. */
function merged(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g)))!;
  for (const g of geos) g.dispose();
  return out;
}

const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/**
 * A floating island, 2 by 2 (the builder stretches it to each island's size: x by width/2, z by
 * length/2): a slab whose top is the ground at y = 0, and a rock tapering away under it.
 */
export function island(m: IcathosMats): Part[] {
  const depth = ICATHOS_SIZE.islandDepth;
  const slab = box(2, 0.8, 2, 0, -0.4, 0);
  // A four-sided cone, point down, its square base the slab's underside.
  const rock = new THREE.ConeGeometry(Math.SQRT2, depth, 4, 1).rotateY(Math.PI / 4).rotateX(Math.PI).translate(0, -0.8 - depth / 2, 0);
  return [
    { geo: slab, mat: m.stone, shadow: false },
    { geo: rock, mat: m.rock, shadow: false },
  ];
}

/** A walkway 1 by 1 (stretched to each one's size), its top just under the islands', a low rail down each side. */
export function bridge(m: IcathosMats): Part[] {
  return [
    { geo: box(1, 0.35, 1, 0, -0.185, 0), mat: m.stone, shadow: false },
    { geo: merged([-1, 1].map((s) => box(0.03, 0.45, 1, s * 0.485, 0.2, 0))), mat: m.trim, shadow: true },
  ];
}

/** How high a desk's top is, and the stool's seat (where the worker sits: see the seat anchors). */
export const DESK_TOP = 0.78;
export const STOOL_TOP = 0.45;

/**
 * A desk at one seat, in the seat's frame (DeskDef: the worker sits 0.85 out along +z, facing -z):
 * a slab on a pedestal, a stool, and the hologram over its far edge that'll show the worker's status.
 */
export function desk(m: IcathosMats): Part[] {
  const { width, depth } = ICATHOS_SIZE.desk;
  return [
    { geo: box(width, 0.08, depth, 0, DESK_TOP - 0.04, 0), mat: m.stone, shadow: true },
    {
      geo: merged([box(width - 0.4, DESK_TOP - 0.08, 0.3, 0, (DESK_TOP - 0.08) / 2, -0.15), new THREE.CylinderGeometry(0.22, 0.27, STOOL_TOP, 8).translate(0, STOOL_TOP / 2, 0.85)]),
      mat: m.rock,
      shadow: true,
    },
    // Clear above the open laptop's lid.
    { geo: box(0.42, 0.12, 0.02, 0, 1.85, -0.34), mat: m.glow, shadow: false },
  ];
}

/** The ruin arch: two pillars and a lintel across them, a rune on its keystone. Faces +z (the way through). */
export function arch(m: IcathosMats): Part[] {
  const { width, opening, height, depth } = ICATHOS_SIZE.arch;
  const pillar = (width - opening) / 2;
  const off = (width + opening) / 4;
  return [
    {
      geo: merged([...[-1, 1].map((s) => box(pillar, height - 0.8, depth, s * off, (height - 0.8) / 2, 0)), box(width, 0.8, depth, 0, height - 0.4, 0), box(width + 0.4, 0.3, depth + 0.3, 0, 0.15, 0)]),
      mat: m.stone,
      shadow: true,
    },
    { geo: merged([-1, 1].map((s) => box(0.5, 0.5, 0.04, 0, height - 0.4, s * (depth / 2 + 0.02)))), mat: m.glow, shadow: false },
  ];
}

/** How high over the obelisk's base its crystal floats (its middle). */
export const CRYSTAL_Y = 0.8 + ICATHOS_SIZE.obelisk.shaft + 1.1;

/**
 * The obelisk beacon (code-built, not a model): a stepped base, a tapered four-sided shaft with cyan
 * rune strips up each face and two bands round it. Its crystal floats over it: see crystal().
 */
export function obelisk(m: IcathosMats): Part[] {
  const { base, shaft } = ICATHOS_SIZE.obelisk;
  const bottom = 0.75;
  const top = 0.32;
  // A four-sided cylinder of radius r is a square r/√2 to each side, once it's turned to the axes.
  const half = (y: number) => (bottom + ((top - bottom) * y) / shaft) / Math.SQRT2;
  const runes: THREE.BufferGeometry[] = [];
  const lean = Math.atan2((bottom - top) / Math.SQRT2, shaft);
  for (let k = 0; k < 4; k++) {
    const strip = box(0.12, shaft * 0.7, 0.03)
      .rotateX(-lean)
      .translate(0, 0.8 + shaft * 0.45, half(shaft * 0.45) + 0.01)
      .rotateY((k * Math.PI) / 2);
    runes.push(strip);
  }
  for (const y of [shaft * 0.15, shaft * 0.85]) runes.push(box(half(y) * 2 + 0.06, 0.1, half(y) * 2 + 0.06, 0, 0.8 + y, 0));
  return [
    { geo: merged([box(base, 0.4, base, 0, 0.2, 0), box(base * 0.72, 0.4, base * 0.72, 0, 0.6, 0)]), mat: m.stone, shadow: true },
    { geo: new THREE.CylinderGeometry(top, bottom, shaft, 4, 1).rotateY(Math.PI / 4).translate(0, 0.8 + shaft / 2, 0), mat: m.trim, shadow: true },
    { geo: merged(runes), mat: m.glow, shadow: false },
  ];
}

/** The obelisk's floating crystal: an octahedron, centred on its own middle (it bobs and turns). */
export function crystal(): THREE.BufferGeometry {
  return new THREE.OctahedronGeometry(ICATHOS_SIZE.obelisk.crystal, 0).scale(1, 1.6, 1);
}

/** An energy pylon: a six-sided shaft on a plinth, a collar near the top, and a glowing core over it. */
export function pylon(m: IcathosMats): Part[] {
  const { radius, height } = ICATHOS_SIZE.pylon;
  return [
    {
      geo: merged([
        new THREE.CylinderGeometry(radius, radius * 1.15, 0.3, 6).translate(0, 0.15, 0),
        new THREE.CylinderGeometry(radius * 0.36, radius * 0.56, height - 0.9, 6).translate(0, 0.3 + (height - 0.9) / 2, 0),
        new THREE.CylinderGeometry(radius * 0.7, radius * 0.7, 0.14, 6).translate(0, height - 0.75, 0),
      ]),
      mat: m.rock,
      shadow: true,
    },
    { geo: new THREE.OctahedronGeometry(radius * 0.5, 0).translate(0, height - 0.25, 0), mat: m.glow, shadow: false },
  ];
}

/** Every kind of asset, by name: what the builder places, and what a model replaces. */
export const ASSETS = { island, bridge, desk, arch, obelisk, pylon } as const;
export type AssetKind = keyof typeof ASSETS;

// ---- The models ---------------------------------------------------------------------------------------

/**
 * Where an island model's walkable ground is, in its own frame (as prep_icathos_glb.mjs left it, see
 * the models' README): inside its walls on the -x and -z sides, to its edges on the others. It's
 * stretched so that this is the island's ground, as the placeholder's 2 by 2 top is.
 */
export const ISLAND_GROUND = { minX: -0.386, maxX: 0.5, minZ: -0.331, maxZ: 0.474 } as const;
/** How many meters a unit of the island model's height is (its walls stand about 4.6 m, its rock hangs 6.7 m). */
export const ISLAND_HEIGHT = 14;

/**
 * A kind's model: which one (world/models.ts loads it, the first time it's asked for), how it sits in
 * the asset's frame, whether it casts a shadow, how much it glows of itself (its texture as emissive
 * light, for the crystal), and what of the code-built shape stays with it (the desk's stool).
 */
export interface AssetModel {
  name: ModelName;
  frame: THREE.Matrix4;
  shadow: boolean;
  glow?: number;
  keep?: (m: IcathosMats) => Part[];
}

export const MODELS: Partial<Record<AssetKind, AssetModel>> = {
  island: {
    name: 'icathos-island',
    // Its ground onto the placeholder's 2 by 2, its height in meters.
    frame: new THREE.Matrix4()
      .makeScale(2 / (ISLAND_GROUND.maxX - ISLAND_GROUND.minX), ISLAND_HEIGHT, 2 / (ISLAND_GROUND.maxZ - ISLAND_GROUND.minZ))
      .multiply(new THREE.Matrix4().makeTranslation(-(ISLAND_GROUND.minX + ISLAND_GROUND.maxX) / 2, 0, -(ISLAND_GROUND.minZ + ISLAND_GROUND.maxZ) / 2)),
    shadow: false,
  },
  // Its top's front edge on the seat's line (the model's top is 8 cm short of its plinth's middle), and a stool to sit on.
  desk: { name: 'icathos-desk', frame: new THREE.Matrix4().makeTranslation(0, 0, 0.08), shadow: true, keep: (m) => [{ geo: new THREE.CylinderGeometry(0.22, 0.27, STOOL_TOP, 8).translate(0, STOOL_TOP / 2, 0.85), mat: m.rock, shadow: true }] },
  arch: { name: 'icathos-arch', frame: new THREE.Matrix4(), shadow: true },
  pylon: { name: 'icathos-pylon', frame: new THREE.Matrix4(), shadow: true, glow: 0.7 },
};

/**
 * A kind's model as parts to draw, in the asset's frame, or null if it has none or it didn't load. The
 * geometry and the material are this map's own copies (freed with it); the texture is shared, and kept.
 * Its normals are left out of the file: it's shaded flat, as cut stone and crystal are.
 */
export async function modelParts(kind: AssetKind, m: IcathosMats): Promise<{ parts: Part[]; textures: THREE.Texture[] } | null> {
  const spec = MODELS[kind];
  if (!spec) return null;
  let scene: THREE.Object3D;
  try {
    scene = (await loadModel(spec.name)).scene;
  } catch (err) {
    console.error(`${spec.name}.glb didn't load: the placeholder stays`, err);
    return null;
  }
  const parts: Part[] = [];
  const textures: THREE.Texture[] = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld).applyMatrix4(spec.frame);
    const from = mesh.material as THREE.MeshStandardMaterial;
    const mat = new THREE.MeshStandardMaterial({ map: from.map, color: from.color, roughness: 0.9, metalness: 0, flatShading: true });
    if (from.map) {
      from.map.colorSpace = THREE.SRGBColorSpace;
      textures.push(from.map);
    }
    if (spec.glow && from.map) {
      mat.emissive = new THREE.Color('#ffffff');
      mat.emissiveMap = from.map;
      mat.emissiveIntensity = spec.glow;
    }
    parts.push({ geo, mat, shadow: spec.shadow });
  });
  return { parts: [...parts, ...(spec.keep?.(m) ?? [])], textures };
}
