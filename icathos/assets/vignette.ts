// A demo composition for the preview page only: the kit laid out at the mockup's positions (renderVals()),
// so its look can be compared with the mockup at the same camera. The real world is built by the Scene desk;
// nothing here is the scene.
import * as THREE from 'three';
import { createRockChunk, createTileField, mockupIslandCells } from './rock.js';
import { createArch, createBrokenWall, createPillar } from './stone.js';

/** The mockup's six ruin pillars: footprint corner (i, j) and height in px. Which ones are broken is ours. */
export const MOCKUP_PILLARS: { i: number; j: number; h: number; broken: boolean }[] = [
  { i: 1.2, j: 3.5, h: 120, broken: false },
  { i: 1.2, j: 7.5, h: 70, broken: true },
  { i: 3.5, j: 1.2, h: 140, broken: false },
  { i: 8, j: 1, h: 60, broken: true },
  { i: 10, j: 4, h: 130, broken: false },
  { i: 10, j: 8, h: 90, broken: true },
];

/** Puts an asset whose origin is its footprint's centre at a mockup footprint corner (i, j) of size w x d. */
function at(o: THREE.Object3D, i: number, j: number, w: number, d: number): THREE.Object3D {
  o.position.set(i + w / 2, 0, j + d / 2);
  return o;
}

export function createVignette(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'vignette';
  g.add(createTileField(mockupIslandCells()));
  // The rock the island floats on, and two shards drifting beside it.
  const under = createRockChunk({ radius: 6.1, depth: 5, moss: false, seed: 21 });
  under.position.set(6, -0.2, 6);
  const shardA = createRockChunk({ radius: 0.7, seed: 4 });
  shardA.position.set(12.6, -1.2, 3.4);
  const shardB = createRockChunk({ radius: 0.45, seed: 6 });
  shardB.position.set(2.6, -1.8, 12.8);
  g.add(under, shardA, shardB);
  MOCKUP_PILLARS.forEach((p, n) => g.add(at(createPillar({ height: p.h, broken: p.broken, seed: n + 1 }), p.i, p.j, 0.7, 0.7)));
  g.add(at(createArch(), 6.2, 10.2, 3.1, 0.7));
  g.add(at(createBrokenWall(), 2.4, 9.4, 1.6, 0.6));
  return g;
}
