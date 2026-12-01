// A demo composition for the preview page only: the mockup's six sample units at its positions (each at
// P(i, j + 0.9) of its station), in its providers, roles and states, Builder 2 selected, drawn as one instanced
// crowd on a plain stone floor. The real world is the Scene desk's; nothing here is the scene.
import * as THREE from 'three';
import { material } from './materials.js';
import type { Provider } from './palette.js';
import { createUnitCrowd, type Role, type UnitCrowd } from './units.js';

export const MOCKUP_UNITS: { name: string; station: [number, number]; provider: Provider; role: Role; state: string; selected?: boolean }[] = [
  { name: 'Claude Chief', station: [3.5, 5], provider: 'claude', role: 'chief', state: 'working' },
  { name: 'Builder 2', station: [3.5, 8], provider: 'claude', role: 'builder', state: 'working', selected: true },
  { name: 'Codex Chief', station: [7.7, 4], provider: 'codex', role: 'chief', state: 'needs-you' },
  { name: 'Reviewer H', station: [8.7, 7.4], provider: 'codex', role: 'reviewer', state: 'working' },
  { name: 'Designer', station: [5.3, 9.6], provider: 'claude', role: 'designer', state: 'done' },
  // The mockup's R1 is paused; Stage 2 shows no paused cue, so it stands with a dim visor and no ring.
  { name: 'Galexii R1', station: [8.1, 9.4], provider: 'claude', role: 'builder', state: 'paused' },
];

export function createUnitsVignette(): { group: THREE.Group; crowd: UnitCrowd } {
  const g = new THREE.Group();
  g.name = 'vignette-units';
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(6.2, 5.9, 0.2, 40), material('stone'));
  floor.position.set(6, -0.1, 6);
  g.add(floor);
  const crowd = createUnitCrowd(MOCKUP_UNITS.length);
  MOCKUP_UNITS.forEach((u, k) =>
    crowd.set(k, { provider: u.provider, role: u.role, state: u.state, selected: u.selected, x: u.station[0], z: u.station[1] + 0.9, facing: Math.PI / 4 }),
  );
  g.add(crowd);
  return { group: g, crowd };
}
