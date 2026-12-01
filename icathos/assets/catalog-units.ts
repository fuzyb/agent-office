// Part 3 of the kit: hooded units and status rings. Its own file, like catalog-tech.ts, so the three parts merge
// in any order; a follow-up joins the catalogues once all three are on main.
import * as THREE from 'three';
import { createStatusRing } from './rings.js';
import { createUnit, createUnitCrowd } from './units.js';
import type { UnitState } from './palette.js';
import type { Provider } from './palette.js';
import type { Role } from './units.js';

export interface UnitsEntry {
  id: string;
  label: string;
  note: string;
  create: () => THREE.Object3D;
  budget: number;
  draws: number;
  /** Written to glb/ (false for runtime-only constructs such as the instanced crowd). */
  glb?: boolean;
}

/** Turned to face the camera (45 degrees round), as the mockup draws its units. */
function facingCamera(o: THREE.Object3D): THREE.Object3D {
  o.rotation.y = Math.PI / 4;
  return new THREE.Group().add(o);
}

/** 20 units in a loose formation, every provider, state and role: the crowd the scene must stay fast with. */
export function demoCrowd(): THREE.Object3D {
  const crowd = createUnitCrowd(20);
  const states: UnitState[] = ['working', 'working', 'needs-you', 'done', 'paused'];
  const providers: Provider[] = ['claude', 'codex'];
  const roles: Role[] = ['builder', 'reviewer', 'designer', 'builder', 'chief'];
  for (let k = 0; k < 20; k++) {
    const row = Math.floor(k / 5);
    const col = k % 5;
    crowd.set(k, {
      provider: providers[(k + row) % 2],
      state: states[(k * 3) % 5],
      role: roles[(k + row) % 5],
      x: (col - 2) * 0.8 + (row % 2) * 0.4,
      z: (row - 1.5) * 0.8,
      facing: Math.PI / 4,
      selected: k === 7,
    });
  }
  return crowd;
}

export const UNITS_CATALOG: UnitsEntry[] = [
  { id: 'unit-claude-working', label: 'Claude unit · working', note: 'builder mark, cyan ring', create: () => facingCamera(createUnit({ provider: 'claude', role: 'builder', state: 'working' })), budget: 280, draws: 7 },
  { id: 'unit-codex-working', label: 'Codex unit · working', note: 'reviewer mark', create: () => facingCamera(createUnit({ provider: 'codex', role: 'reviewer', state: 'working' })), budget: 280, draws: 7 },
  { id: 'unit-codex-needs-you', label: 'Codex chief · needs you', note: 'gold visor and ring, ripple', create: () => facingCamera(createUnit({ provider: 'codex', role: 'chief', state: 'needs-you' })), budget: 360, draws: 7 },
  { id: 'unit-claude-done', label: 'Claude designer · done', note: 'green ring, steady', create: () => facingCamera(createUnit({ provider: 'claude', role: 'designer', state: 'done' })), budget: 220, draws: 6 },
  { id: 'unit-claude-paused', label: 'Claude unit · paused', note: 'grey visor, no ring in Stage 2', create: () => facingCamera(createUnit({ provider: 'claude', role: 'builder', state: 'paused' })), budget: 160, draws: 5 },
  { id: 'unit-selected', label: 'Selected unit', note: 'the ring doubled, as the mockup thickens it', create: () => facingCamera(createUnit({ provider: 'claude', role: 'builder', state: 'working', selected: true })), budget: 340, draws: 8 },
  { id: 'ring-working', label: 'Ring · working', note: 'cyan, three arcs circling', create: () => createStatusRing('working'), budget: 120, draws: 2 },
  { id: 'ring-needs-you', label: 'Ring · needs you', note: 'gold, a ripple spreading', create: () => createStatusRing('needs-you'), budget: 220, draws: 2 },
  { id: 'ring-done', label: 'Ring · done', note: 'green, steady', create: () => createStatusRing('done'), budget: 70, draws: 1 },
  { id: 'crowd-20', label: '20 units, instanced', note: 'every provider, state and role', create: demoCrowd, budget: 5200, draws: 17, glb: false },
];
