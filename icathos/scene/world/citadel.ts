// The citadel: the floating island, its ruins and arch, the obelisk, and the workstations with their conduits,
// built from the Art desk's kit (icathos/assets, #25 #27 #28) and placed at the approved mockup's positions
// (layout.ts). The kit's origin is the centre of each footprint on the ground, one world unit per tile, heights
// in the mockup's pixels; its shared materials are calibrated for createIsoLights(), which the citadel carries.
import * as THREE from 'three';
import { TILE_DEPTH, createArch, createBrokenWall, createIsoLights, createPillar, createRockChunk, createTileField, mockupIslandCells } from '../../assets/index.js';
import { createObelisk, updateObelisk } from '../../assets/obelisk.js';
import { easeEnergy } from '../daylight.js';
import { ARCH, OBELISK, PILLARS, STATIONS, WALL, type Prism } from '../layout.js';
import { createStation, type StationVisual } from './stations.js';

export interface Citadel {
  group: THREE.Group;
  stations: StationVisual[];
  /** The obelisk's world position at its base. */
  obeliskBase: THREE.Vector3;
  /** Advance ambient motion (the crystal's hover, the halos). Not a state: nothing here says anything about work. */
  update(seconds: number, reducedMotion: boolean): void;
  /** The time of day's light: multiplies the kit's calibrated lights (1 = the day look, exactly). */
  setDaylight(light: number): void;
  /**
   * The obelisk's energy (daylight.ts obeliskEnergy): the share of tasks done, or null to keep the kit's default.
   * It eases there over about two seconds, at once with reduced motion.
   */
  setEnergy(target: number | null): void;
  /** The obelisk's energy now (for tests and the test hooks). */
  readonly energy: number;
}

/** The centre of a layout box's footprint, on the ground: where the kit's pieces stand. */
const centre = (p: Prism): [number, number, number] => [p.i + p.w / 2, 0, p.j + p.d / 2];

export function buildCitadel(): Citadel {
  const group = new THREE.Group();
  group.name = 'citadel';
  const lights = createIsoLights();
  group.add(lights);
  // the kit's calibrated intensities, which the time of day scales
  const lightBase = new Map<THREE.Light, number>();
  lights.traverse((o) => {
    if (o instanceof THREE.Light) lightBase.set(o, o.intensity);
  });

  // the island: the mockup's tiles, and the rock it floats on (its flat top just under the tiles)
  group.add(createTileField(mockupIslandCells()));
  const underside = createRockChunk({ radius: 6.1, depth: 6.2, moss: false, seed: 7 });
  underside.position.set(6, -TILE_DEPTH, 6);
  group.add(underside);
  // shards drifting round it (the mockup's second, darker shard and a few more)
  for (const [x, y, z, r, seed] of [
    [-1.6, -2.6, 8.6, 0.75, 11],
    [12.9, -2.0, 3.2, 0.55, 12],
    [10.8, -4.4, 12.6, 0.9, 13],
    [-0.4, -5.2, 12.4, 0.45, 14],
  ] as const) {
    const shard = createRockChunk({ radius: r, seed });
    shard.position.set(x, y, z);
    group.add(shard);
  }

  // the ruined pillars at the mockup's positions and heights: the tall ones whole, the short ones snapped
  PILLARS.forEach((p, n) => {
    const pillar = createPillar({ height: p.h, broken: p.h < 100, seed: n + 1 });
    pillar.position.set(...centre(p));
    group.add(pillar);
  });
  // the arch: the gate units come and go by; and the low wall
  const arch = createArch({ span: ARCH.lintel.w, height: ARCH.lintel.z0 });
  arch.position.set(...centre(ARCH.lintel));
  group.add(arch);
  const wall = createBrokenWall({ length: WALL.w, depth: WALL.d, height: WALL.h });
  wall.position.set(...centre(WALL));
  group.add(wall);

  // the workstations, each with its conduit from the obelisk
  const stations = STATIONS.map((s) => createStation(s, [OBELISK.i, OBELISK.j]));
  for (const s of stations) group.add(s.object);

  const obelisk = createObelisk();
  obelisk.position.set(OBELISK.i, 0, OBELISK.j);
  group.add(obelisk);

  const DEFAULT_ENERGY = 1; // the kit's own default
  let energy = DEFAULT_ENERGY;
  let target = DEFAULT_ENERGY;
  let last: number | null = null;
  let measured = false;
  return {
    group,
    stations,
    obeliskBase: new THREE.Vector3(OBELISK.i, 0, OBELISK.j),
    get energy() {
      return energy;
    },
    update(seconds, reducedMotion) {
      // the obelisk brightens as tasks land (setEnergy, from the feed's snapshots), eased, or at once with reduced motion
      energy = easeEnergy(energy, target, last === null ? 0 : seconds - last, reducedMotion);
      if (last === null && energy !== target && reducedMotion) energy = target;
      last = seconds;
      updateObelisk(obelisk, reducedMotion ? 0 : seconds, energy);
    },
    setDaylight(light) {
      for (const [l, base] of lightBase) l.intensity = base * light;
    },
    setEnergy(next) {
      target = next ?? DEFAULT_ENERGY;
      // the first measure is where it starts; later ones (work landing) ease there
      if (!measured) energy = target;
      measured = true;
    },
  };
}
