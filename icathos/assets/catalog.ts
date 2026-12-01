// Every asset in the kit, in one list: the preview page shows it, the tests check it, the GLB export writes it.
// `budget` is the most triangles a copy may have; the tests hold every asset to it.
import type * as THREE from 'three';
import { createRockChunk, createRockTile } from './rock.js';
import { createArch, createBrokenWall, createPillar } from './stone.js';

export interface CatalogEntry {
  id: string;
  label: string;
  /** What it is for, shown on the preview page. */
  note: string;
  create: () => THREE.Object3D;
  budget: number;
}

export const CATALOG: CatalogEntry[] = [
  { id: 'tile-stone', label: 'Rock tile', note: 'island floor, chamfered cut stone', create: () => createRockTile('stone'), budget: 32 },
  { id: 'tile-moss', label: 'Mossy tile', note: 'moss cap and tufts', create: () => createRockTile('moss'), budget: 100 },
  { id: 'tile-cracked', label: 'Cracked tile', note: 'split slab, one half sunk', create: () => createRockTile('cracked'), budget: 48 },
  { id: 'rock-chunk', label: 'Floating rock', note: 'island underside and drifting shards', create: () => createRockChunk({ radius: 0.9, seed: 9 }), budget: 130 },
  { id: 'pillar', label: 'Ruin pillar', note: 'carved bands, capital, cyan rune', create: () => createPillar({ height: 120 }), budget: 260 },
  { id: 'pillar-broken', label: 'Broken pillar', note: 'jagged break, fallen pieces, violet rune', create: () => createPillar({ height: 130, broken: true, seed: 2 }), budget: 240 },
  { id: 'arch', label: 'Arch (gate)', note: 'corbels, lintel, keystone rune', create: () => createArch(), budget: 440 },
  { id: 'arch-broken', label: 'Broken arch', note: 'snapped lintel, fallen end', create: () => createArch({ broken: true }), budget: 440 },
  { id: 'wall-broken', label: 'Broken wall', note: "the mockup's low wall, 26 px", create: () => createBrokenWall(), budget: 200 },
  { id: 'wall-ruin', label: 'Ruined wall', note: 'taller run, top course fallen', create: () => createBrokenWall({ length: 2.2, height: 80, seed: 11 }), budget: 380 },
];

export const catalogEntry = (id: string): CatalogEntry => {
  const e = CATALOG.find((c) => c.id === id);
  if (!e) throw new Error(`icathos/assets: no asset "${id}"`);
  return e;
};
