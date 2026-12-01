// A workstation: the desk from the mockup, its glowing top, a hologram screen over it, and a glow.
// It shows exactly the state it is given (from the event feed), or idle when no unit works here.
import * as THREE from 'three';
import { heightToWorld } from '../iso.js';
import type { Station } from '../layout.js';
import { PALETTE, STATE_COLOR, type ShownState } from '../palette.js';
import { glowMaterial, spriteGlow } from './glow.js';
import { bakedMaterial, prismGeometry } from './mesh.js';
import { stationLook, type StationLook } from './station-look.js';

export interface StationVisual {
  id: string;
  object: THREE.Group;
  /** The state of the unit working here, or null when the station is idle. */
  setState(state: ShownState | null): void;
  readonly state: ShownState | null;
  /** Ambient and state motion (the needs-you pulse). */
  update(seconds: number, reducedMotion: boolean): void;
}

let screenTexture: THREE.Texture | null = null;

/** A hologram screen: a bright frame and a few lines of "text", tinted per state by the material. */
function holoTexture(): THREE.Texture {
  if (screenTexture) return screenTexture;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 72;
  const g = c.getContext('2d');
  if (!g) throw new Error('icathos: no 2D canvas for the station screen');
  g.fillStyle = 'rgba(255,255,255,0.22)';
  g.fillRect(0, 0, 128, 72);
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.lineWidth = 3;
  g.strokeRect(2, 2, 124, 68);
  g.fillStyle = 'rgba(255,255,255,0.8)';
  const widths = [84, 60, 96, 44, 70];
  widths.forEach((w, n) => g.fillRect(12, 12 + n * 11, w, 4));
  screenTexture = new THREE.CanvasTexture(c);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  return screenTexture;
}

export function createStation(s: Station): StationVisual {
  const g = new THREE.Group();
  g.name = `station-${s.id}`;
  const { desk } = s;
  g.add(new THREE.Mesh(prismGeometry({ ...desk, h: desk.h - 2 }, { top: '#1a1e30', left: PALETTE.deskSide, right: PALETTE.deskShadow }), bakedMaterial()));

  const topY = heightToWorld(desk.h);
  const topMat = new THREE.MeshBasicMaterial({ color: PALETTE.deskIdle });
  const top = new THREE.Mesh(new THREE.PlaneGeometry(desk.w - 0.08, desk.d - 0.08), topMat);
  top.rotation.x = -Math.PI / 2;
  top.position.set(desk.i + desk.w / 2, topY, desk.j + desk.d / 2);
  g.add(top);

  // the hologram, standing over the desk's back edge and facing the viewer
  const screenMat = new THREE.MeshBasicMaterial({ map: holoTexture(), color: PALETTE.cyan, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.44), screenMat);
  screen.position.set(desk.i + desk.w / 2, topY + 0.36, desk.j + 0.18);
  screen.rotation.y = Math.PI / 4; // face the camera's azimuth
  screen.renderOrder = 4;
  g.add(screen);

  const glow = spriteGlow(PALETTE.cyan, 0, 1.9);
  glow.position.set(desk.i + desk.w / 2, topY + 0.2, desk.j + desk.d / 2);
  g.add(glow);

  // a glow on the ground round the desk
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), glowMaterial(PALETTE.cyan, 0));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(desk.i + desk.w / 2, 0.014, desk.j + desk.d / 2 + 0.3);
  floor.renderOrder = 2;
  g.add(floor);

  let state: ShownState | null = null;
  let look: StationLook = stationLook(null, 0, false);
  const apply = (seconds: number, reducedMotion: boolean) => {
    look = stationLook(state, seconds, reducedMotion);
    topMat.color.set(look.top);
    const tint = state ? STATE_COLOR[state] : PALETTE.cyan;
    screenMat.color.set(tint);
    screenMat.opacity = look.screen;
    (glow.material as THREE.SpriteMaterial).color.set(tint);
    (glow.material as THREE.SpriteMaterial).opacity = look.glow;
    (floor.material as THREE.MeshBasicMaterial).color.set(tint);
    (floor.material as THREE.MeshBasicMaterial).opacity = look.floor;
    screen.visible = look.screen > 0;
  };
  apply(0, false);

  return {
    id: s.id,
    object: g,
    get state() {
      return state;
    },
    setState(next) {
      state = next;
      apply(0, true);
    },
    update(seconds, reducedMotion) {
      apply(seconds, reducedMotion);
    },
  };
}
