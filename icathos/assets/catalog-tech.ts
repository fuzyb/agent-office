// The tech half of the kit (stage 2, part 2): the obelisk, conduits and workstations. Same shape as the stone
// catalogue (catalog.ts, PR #25), kept in its own file so the two halves merge in either order; part 3 joins them.
import * as THREE from 'three';
import { createConduit, createConduitRun } from './conduit.js';
import { createObelisk } from './obelisk.js';
import { createWorkstation } from './workstation.js';

export interface TechEntry {
  id: string;
  label: string;
  note: string;
  create: () => THREE.Object3D;
  budget: number;
  /** Most draw calls a copy may need. */
  draws: number;
}

export const TECH_CATALOG: TechEntry[] = [
  { id: 'obelisk', label: 'Crystal obelisk', note: 'dais, floating crystal, halos, ground glow', create: () => createObelisk(), budget: 360, draws: 13 },
  { id: 'conduit-run', label: 'Conduit run', note: 'obelisk to desk, any angle, sockets', create: () => new THREE.Group().add(createConduitRun([-1.2, 0.9], [1.2, -0.9])), budget: 120, draws: 5 },
  { id: 'conduit-straight', label: 'Conduit, straight', note: 'one tile, along x', create: () => createConduit('straight'), budget: 60, draws: 4 },
  { id: 'conduit-corner', label: 'Conduit, corner', note: 'one tile, socket at the turn', create: () => createConduit('corner'), budget: 140, draws: 5 },
  { id: 'conduit-tee', label: 'Conduit, tee', note: 'one tile, three arms', create: () => createConduit('tee'), budget: 180, draws: 5 },
  { id: 'conduit-violet', label: 'Conduit, violet cross', note: 'the second colour, four arms', create: () => createConduit('cross', 'violet'), budget: 220, draws: 5 },
  { id: 'workstation-working', label: 'Workstation · working', note: 'cyan top and screen', create: () => createWorkstation('working'), budget: 200, draws: 8 },
  { id: 'workstation-needs-you', label: 'Workstation · needs you', note: 'gold, the screen pulses', create: () => createWorkstation('needs-you'), budget: 200, draws: 8 },
  { id: 'workstation-done', label: 'Workstation · done', note: 'green', create: () => createWorkstation('done'), budget: 200, draws: 8 },
  { id: 'workstation-paused', label: 'Workstation · paused', note: 'grey, the screen blank', create: () => createWorkstation('paused'), budget: 200, draws: 8 },
];
