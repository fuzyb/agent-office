// A workstation from the Art desk's kit (icathos/assets/workstation.ts, #27) at its mockup position, with its
// conduit from the obelisk and a bead of light that runs along the conduit while its unit works. It shows exactly
// the state it is given (from the event feed: working, needs you or done), or idle; Stage 2 has no paused look,
// and the kit gives every other value the idle look.
import * as THREE from 'three';
import { createConduitPulse, createConduitRun, pointAlongConduit } from '../../assets/conduit.js';
import { createWorkstation, setWorkstationState, updateWorkstation } from '../../assets/workstation.js';
import type { Station } from '../layout.js';
import type { ShownState } from '../palette.js';

export interface StationVisual {
  id: string;
  object: THREE.Group;
  /** The state of the unit working here, or null when the station is idle. */
  setState(state: ShownState | null): void;
  readonly state: ShownState | null;
  /** Ambient and state motion (the screen's bob and needs-you pulse, the conduit's bead while working). */
  update(seconds: number, reducedMotion: boolean): void;
}

export function createStation(s: Station, obelisk: [number, number]): StationVisual {
  const g = new THREE.Group();
  g.name = `station-${s.id}`;
  const { desk } = s;

  // the desk: the kit's origin is its centre on the ground, its unit at +z (where the mockup stands it)
  const ws = createWorkstation('idle');
  ws.position.set(desk.i + desk.w / 2, 0, desk.j + desk.d / 2);
  g.add(ws);

  // the conduit from the obelisk to the desk's front edge, and the bead that runs along it while working
  g.add(createConduitRun(obelisk, s.socket));
  const pulse = createConduitPulse();
  pulse.visible = false;
  g.add(pulse);

  let state: ShownState | null = null;
  return {
    id: s.id,
    object: g,
    get state() {
      return state;
    },
    setState(next) {
      state = next;
      setWorkstationState(ws, next ?? 'idle');
    },
    update(seconds, reducedMotion) {
      updateWorkstation(ws, reducedMotion ? 0 : seconds);
      const flowing = state === 'working' && !reducedMotion;
      pulse.visible = flowing;
      if (flowing) pulse.position.copy(pointAlongConduit(obelisk, s.socket, (seconds * 0.45 + s.socket[0] * 0.13) % 1));
    },
  };
}
