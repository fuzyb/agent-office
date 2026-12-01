// Workstations: the mockup's desk (1.1 x 0.7 tiles, 16 px high, its top lit in the unit's state colour) as a
// stone-plinthed console with a keyboard, an emitter post and a holo screen. The unit works at the front (+z),
// as the mockup stands each unit at (i, j + 0.9) of its station; the screen faces it, and the camera.
//
// The state look is a material swap on three meshes (the top, the screen and its frame), always to shared
// palette materials: working is cyan, needs-you gold, done green. Every other value (paused, idle, unknown,
// starting, anything a feed sends) gets the idle look, dark with the screen off: Stage 2 has no paused cue.
// updateWorkstation() adds the motion (a gentle screen bob, the needs-you pulse) through transforms only.
import * as THREE from 'three';
import { PX, Parts, assemble, box, taperedBox } from './geometry.js';
import { material } from './materials.js';
import { STATE_KEY } from './palette.js';

/** The looks a station has. Anything else a caller passes is shown as idle. */
export type StationState = 'working' | 'needs-you' | 'done' | 'idle';

const SHOWN = new Set<string>(['working', 'needs-you', 'done']);

/** Maps any state value to a look: working, needs-you and done show; every other value is idle. */
export function stationState(state: unknown): StationState {
  return typeof state === 'string' && SHOWN.has(state) ? (state as StationState) : 'idle';
}

/** The mockup's desk, in tiles. */
export const DESK = { w: 1.1, d: 0.7, h: 16 * PX } as const;

const SCREEN = { w: 0.92, h: 0.5, y: 0.78, z: -0.24, tilt: -0.2 } as const;

function staticParts(): Parts {
  const p = new Parts();
  const top = DESK.h;
  // A stone plinth, the console body (overhung by its top), a dark keyboard inset with key rows.
  p.add('stoneLight', taperedBox(DESK.w + 0.14, 0.05, DESK.d + 0.14, 0.97));
  p.add('deskSide', taperedBox(DESK.w - 0.06, top - 0.09, DESK.d - 0.06, 1.0, 0, 0.05, 0));
  p.add('tileStroke', box(0.62, 0.012, 0.2, 0, top, 0.17));
  p.addAs('cyanPale', 'glow', box(0.54, 0.008, 0.025, 0, top + 0.012, 0.12), box(0.54, 0.008, 0.025, 0, top + 0.012, 0.2), box(0.3, 0.008, 0.025, 0, top + 0.012, 0.25));
  // The front lip's light strip, the edge the unit faces.
  p.addAs('cyanPale', 'glow', box(DESK.w - 0.1, 0.016, 0.012, 0, top - 0.07, DESK.d / 2 - 0.03 + 0.006));
  // The emitter post at the back that projects the screen.
  p.add('deskSide', box(0.07, SCREEN.y - top - 0.05, 0.07, 0, top, SCREEN.z));
  p.addAs('cyanPale', 'glow', box(0.12, 0.04, 0.1, 0, SCREEN.y - 0.06, SCREEN.z));
  return p;
}

/** The top, inset into the console: the face the mockup paints in the state colour. */
const topGeometry = (() => {
  let g: THREE.BufferGeometry | undefined;
  return () => {
    if (!g) {
      g = box(DESK.w, 0.035, DESK.d, 0, DESK.h - 0.035, 0);
      g.computeVertexNormals();
    }
    return g;
  };
})();

/** The screen's frame: a top and a bottom bar. Built in the screen's own frame (centre at the origin). */
const frameGeometry = (() => {
  let g: THREE.BufferGeometry | undefined;
  return () => {
    if (!g) {
      const p = new Parts().addAs('cyan', 'glow', box(SCREEN.w, 0.018, 0.012, 0, SCREEN.h / 2, 0), box(SCREEN.w, 0.018, 0.012, 0, -SCREEN.h / 2 - 0.018, 0));
      g = p.bake()[0].geometry;
    }
    return g;
  };
})();

const panelGeometry = (() => {
  let g: THREE.BufferGeometry | undefined;
  return () => {
    if (!g) {
      g = new THREE.PlaneGeometry(SCREEN.w, SCREEN.h).toNonIndexed();
      g.deleteAttribute('uv');
    }
    return g;
  };
})();

/** The screen's content: a heading bar, text lines and a progress bar, standing just proud of the panel. */
function contentParts(): Parts {
  const p = new Parts();
  const x0 = -SCREEN.w / 2 + 0.07;
  const line = (w: number, y: number, h = 0.022) => box(w, h, 0.008, x0 + w / 2, y, 0.01);
  // One colour, so the content is one draw: a heading, four lines of text and a progress bar.
  p.addAs('cyanPale', 'glow', line(0.34, 0.16, 0.034), line(0.62, 0.08), line(0.5, 0.03), line(0.56, -0.02), line(0.3, -0.07), line((SCREEN.w - 0.14) * 0.65, -0.16, 0.03));
  return p;
}

/** A workstation: console, keyboard, emitter and holo screen, in a state. Origin: the desk's centre, on the ground. */
export function createWorkstation(state: StationState | string = 'idle'): THREE.Group {
  const g = new THREE.Group();
  g.name = 'workstation';
  g.add(assemble('workstation-body', 'workstation:body', staticParts));
  const top = new THREE.Mesh(topGeometry(), material('deskShadow'));
  top.name = 'state-top';
  const screen = new THREE.Group();
  screen.name = 'screen';
  screen.position.set(0, SCREEN.y + SCREEN.h / 2, SCREEN.z);
  screen.rotation.x = SCREEN.tilt;
  const panel = new THREE.Mesh(panelGeometry(), material('cyan', 'holo'));
  panel.name = 'screen-panel';
  panel.renderOrder = 2;
  const frame = new THREE.Mesh(frameGeometry(), material('cyan', 'glow'));
  frame.name = 'screen-frame';
  const content = assemble('screen-content', 'workstation:content', contentParts);
  screen.add(panel, frame, content);
  g.add(top, screen);
  g.userData.icathosAsset = 'workstation';
  setWorkstationState(g, state);
  return g;
}

/**
 * Sets the station's look: the top, the screen's tint and its frame in the state's colour for working, needs-you
 * and done. Any other value (paused included, so Stage 2 shows no paused cue) gets the idle look.
 */
export function setWorkstationState(ws: THREE.Object3D, value: StationState | string): void {
  const state = stationState(value);
  const top = ws.getObjectByName('state-top') as THREE.Mesh;
  const panel = ws.getObjectByName('screen-panel') as THREE.Mesh;
  const frame = ws.getObjectByName('screen-frame') as THREE.Mesh;
  const content = ws.getObjectByName('screen-content');
  const screen = ws.getObjectByName('screen');
  if (!top || !panel || !frame || !content || !screen) throw new Error('icathos/assets: not a workstation');
  ws.userData.state = state;
  if (state === 'idle') {
    top.material = material('deskShadow');
    screen.visible = false;
    return;
  }
  const key = STATE_KEY[state as Exclude<StationState, 'idle'>];
  top.material = material(key, 'glow');
  panel.material = material(key, 'holo');
  frame.material = material(key, 'glow');
  screen.visible = true;
  content.visible = true;
}

/**
 * Moves the station to time `seconds`: the screen bobs a little; needs-you makes it pulse in size, so it catches
 * the eye. Only this station's transforms change. Pass seconds = 0 for reduced motion.
 */
export function updateWorkstation(ws: THREE.Object3D, seconds: number): void {
  const screen = ws.getObjectByName('screen');
  if (!screen) return;
  screen.position.y = SCREEN.y + SCREEN.h / 2 + Math.sin(seconds * 1.3 + ws.id) * 0.015;
  const pulse = ws.userData.state === 'needs-you' ? 1 + 0.06 * (0.5 + 0.5 * Math.sin(seconds * Math.PI * 2 * 0.8)) : 1;
  screen.scale.setScalar(pulse);
}
