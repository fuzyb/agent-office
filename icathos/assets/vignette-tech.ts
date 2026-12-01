// A demo composition for the preview page only: the obelisk, the six workstations and their conduits at the
// mockup's positions (renderVals()), in the mockup's states, on a plain stone floor. The real world is the
// Scene desk's; nothing here is the scene.
import * as THREE from 'three';
import { createConduitRun } from './conduit.js';
import { material } from './materials.js';
import { createObelisk, updateObelisk } from './obelisk.js';
import { type StationState, createWorkstation, updateWorkstation } from './workstation.js';

/** The mockup's six desks (footprint corner, 1.1 x 0.7), their stations and the states of its sample units
 * (the sixth is idle: Stage 2 shows no paused cue). */
export const MOCKUP_DESKS: { i: number; j: number; station: [number, number]; state: StationState }[] = [
  { i: 3, j: 4, station: [3.5, 5], state: 'working' },
  { i: 3, j: 7, station: [3.5, 8], state: 'working' },
  { i: 7.2, j: 3, station: [7.7, 4], state: 'needs-you' },
  { i: 8.2, j: 6.4, station: [8.7, 7.4], state: 'working' },
  { i: 4.8, j: 8.6, station: [5.3, 9.6], state: 'done' },
  { i: 7.6, j: 8.4, station: [8.1, 9.4], state: 'idle' },
];

/** The obelisk's place: P(5.75, 5.75). */
export const MOCKUP_OBELISK: [number, number] = [5.75, 5.75];

export function createTechVignette(): { group: THREE.Group; update: (seconds: number) => void } {
  const g = new THREE.Group();
  g.name = 'vignette-tech';
  // A plain floor: the island's mask, as one flat stone disc (the tiles are the stone kit's, PR #25).
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(6.2, 5.9, 0.2, 40), material('stone'));
  floor.position.set(6, -0.1, 6);
  g.add(floor);
  const obelisk = createObelisk();
  obelisk.position.set(MOCKUP_OBELISK[0], 0, MOCKUP_OBELISK[1]);
  g.add(obelisk);
  const stations = MOCKUP_DESKS.map((d) => {
    const ws = createWorkstation(d.state);
    ws.position.set(d.i + 0.55, 0, d.j + 0.35);
    g.add(ws);
    // The mockup runs each conduit from the obelisk to its station's point (i, j - 0.3): the desk's front.
    g.add(createConduitRun(MOCKUP_OBELISK, [d.station[0], d.station[1] - 0.3]));
    return ws;
  });
  const update = (s: number) => {
    updateObelisk(obelisk, s);
    for (const ws of stations) updateWorkstation(ws, s);
  };
  update(0);
  return { group: g, update };
}
