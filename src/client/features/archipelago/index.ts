/**
 * The archipelago overview (Icathos I6): every floor of the building at once, each an island, from the
 * commander view. In the commander view, F (or the wheel turned out past its farthest) brings it up;
 * click an island, its label or its row in the floors panel to fly down to it and go there (with reduced
 * motion, straight there); F, Esc or the wheel turned in go back to the floor you're on.
 *
 * Everything it shows is the office's own: the floors and, on each, how many workers there are, how many
 * are at work and how many are waiting on you (FloorInfo, which the office sends everyone whenever any of
 * it changes). It's drawn as a scene of its own instead of the floor (ctx.view's scene), so none of the
 * office is drawn under it; about ten draw calls in all (see world.ts).
 *
 * It belongs to the commander view, which hands it the keys, the clicks and the wheel while it's up
 * (see features/commander): install it before the commander, so its camera and scene come first.
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { hintTitle, key } from '../../core/hint';
import type { Parts } from '../../core/parts';
import { store } from '../../state';
import { toast } from '../../ui/dom';
import { holdStill } from '../../world/icathos/motion';
import { ELEVATION, yawOf } from '../commander/rig';
import { extent, layOut } from './layout';
import { ArchipelagoUi } from './ui';
import { ArchipelagoScene } from './world';

/** How long the flight down to an island takes (s). */
export const FLY_TIME = 0.9;
/** How far back the camera stands (m): further than the commander's, as the islands spread far wider than a floor. */
const DISTANCE = 600;
/** How much of the view's height the islands fill, framed (a margin round them, and room for the labels). */
const FRAME = 1.35;

/** The commander view's own keys (panning, the cut, lite, centring, the selected desk's): taken and ignored while this is up. */
const COMMANDER_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Home', 'BracketLeft', 'BracketRight', 'KeyZ', 'Enter', 'NumpadEnter', 'KeyP', 'KeyR', 'KeyX', 'KeyB', 'KeyO', 'KeyL']);

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

export interface Overview {
  /** Whether it's up. */
  active(): boolean;
  /** Brings it up, looking from the commander's corner (`step`, see yawOf). */
  open(step: number): void;
  /** Takes it down (back to the commander view of the floor you're on). */
  close(): void;
  /** A key while it's up: true when it took it. C isn't taken: the commander leaves, and takes this down with it. */
  key(e: KeyboardEvent): boolean;
  /** A click at (x, y) pixels over the canvas. */
  click(x: number, y: number): void;
  /** The wheel: turned in (negative), back to the floor. */
  wheel(deltaY: number): void;
  /** What the hint bar says while it's up. */
  hint(): (HTMLElement | string)[];
}

export function installArchipelago(ctx: Ctx, parts: Pick<Parts, 'travel'>): Overview {
  const world = new ArchipelagoScene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, DISTANCE * 2.5);
  camera.name = 'archipelago';
  const ui = new ArchipelagoUi((id) => go(id));
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const label = new THREE.Vector3();

  let on = false;
  let step = 0;
  /** Where the view looks and how much of the sea it takes in (half its height, m): what's shown, and where it's headed. */
  const shown = { x: 0, z: 0, size: 40, yaw: yawOf(0) };
  const want = { ...shown };
  /** The flight down to an island under way: where from, which floor, how far through (0–1). */
  let flight: { from: typeof shown; to: typeof shown; floorId: string; k: number } | null = null;

  const aspect = () => ctx.camera.aspect || 1;
  const still = () => holdStill() || ctx.reduceMotion.matches;

  /** The islands as the floors are now, the labels and the panel with them. */
  function refresh() {
    const islands = layOut(store.floors);
    world.set(islands, store.floor);
    ui.render(islands, store.floor);
  }

  /** Frames every island. */
  function frame() {
    const e = extent(world.list);
    want.x = e.x;
    want.z = e.z;
    // Seen from a corner at 30°, the spread runs up to its diagonal across the screen (half the view's
    // width is size × aspect) and half of it up the screen (its depth foreshortened by the 30°).
    want.size = Math.max(25, (e.reach * FRAME * Math.SQRT2) / aspect(), e.reach * FRAME * 0.75);
    want.yaw = yawOf(step);
  }

  store.on('floors', () => on && refresh());
  store.on('floor', () => on && refresh());

  function open(fromStep: number) {
    if (on) return;
    on = true;
    step = fromStep;
    flight = null;
    refresh();
    frame();
    // From close in over the floor you're on, out to all of them (or straight there, holding still).
    const here = world.list.find((i) => i.floor.id === store.floor);
    Object.assign(shown, here && !still() ? { x: here.x, z: here.z, size: here.radius * 1.5, yaw: want.yaw } : want);
    ui.show(true);
    ctx.hint.invalidate();
  }

  function close() {
    if (!on) return;
    on = false;
    flight = null;
    ui.show(false);
    ctx.hint.invalidate();
  }

  /** Goes to floor `id`: flies down to its island, then the office takes you there (see travel.switchFloor). */
  function go(id: string) {
    const isl = world.list.find((i) => i.floor.id === id);
    if (!isl) return;
    if (isl.floor.cloning) return void toast(`${isl.floor.name} is still being cloned`);
    if (id === store.floor) return close();
    if (still()) return arrive(id);
    flight = { from: { ...shown }, to: { x: isl.x, z: isl.z, size: isl.radius * 1.3, yaw: shown.yaw }, floorId: id, k: 0 };
  }

  function arrive(id: string) {
    close();
    parts.travel.switchFloor(id);
  }

  // The view, the flight, the crystals and the labels, while it's up.
  ctx.ticks.add('hud', ({ dt, t }) => {
    if (!on) return;
    if (flight) {
      flight.k = Math.min(1, flight.k + dt / FLY_TIME);
      const k = ease(flight.k);
      const { from, to } = flight;
      shown.x = from.x + (to.x - from.x) * k;
      shown.z = from.z + (to.z - from.z) * k;
      shown.size = Math.exp(Math.log(from.size) + (Math.log(to.size) - Math.log(from.size)) * k);
      if (flight.k >= 1) {
        const id = flight.floorId;
        flight = null;
        return arrive(id);
      }
    } else {
      const k = still() ? 1 : 1 - Math.exp(-6 * dt);
      shown.x += (want.x - shown.x) * k;
      shown.z += (want.z - shown.z) * k;
      shown.size = Math.exp(Math.log(shown.size) + (Math.log(want.size) - Math.log(shown.size)) * k);
      shown.yaw += (want.yaw - shown.yaw) * k;
    }
    const a = aspect();
    camera.left = -shown.size * a;
    camera.right = shown.size * a;
    camera.top = shown.size;
    camera.bottom = -shown.size;
    camera.updateProjectionMatrix();
    const flat = Math.cos(ELEVATION) * DISTANCE;
    camera.position.set(shown.x + Math.sin(shown.yaw) * flat, Math.sin(ELEVATION) * DISTANCE, shown.z + Math.cos(shown.yaw) * flat);
    camera.lookAt(shown.x, 0, shown.z);
    camera.updateMatrixWorld();
    world.update(t, still());
    // Each label over its island, just above its crystal.
    const w = ctx.canvas.clientWidth;
    const h = ctx.canvas.clientHeight;
    ui.place((i) => {
      const isl = world.list[i];
      label.set(isl.x, 11, isl.z).project(camera);
      if (Math.abs(label.x) > 1.1 || Math.abs(label.y) > 1.1) return null;
      return { x: ((label.x + 1) / 2) * w, y: ((1 - label.y) / 2) * h };
    });
  });

  // While it's up, the frame is its scene through its camera.
  ctx.view.add({ camera: () => (on ? camera : null), scene: () => (on ? world.scene : null) });

  return {
    active: () => on,
    open,
    close,
    key(e) {
      if (e.code === 'Escape' || e.code === 'KeyF') {
        if (!e.repeat) close();
        return true;
      }
      if (e.code === 'KeyQ' || e.code === 'KeyE') {
        if (!e.repeat && !flight) {
          step += e.code === 'KeyQ' ? -1 : 1;
          frame();
        }
        return true;
      }
      // What would move or act in the commander view under it means nothing out here; C is the
      // commander's (it leaves, and this goes too); the office's own keys (T, Tab, N, H…) are its own.
      return COMMANDER_KEYS.has(e.code);
    },
    click(x, y) {
      if (flight) return;
      ndc.set((x / Math.max(1, ctx.canvas.clientWidth)) * 2 - 1, -(y / Math.max(1, ctx.canvas.clientHeight)) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const i = world.pick(raycaster);
      if (i !== null) go(world.list[i].floor.id);
    },
    wheel(deltaY) {
      if (deltaY < 0 && !flight) close();
    },
    hint: () => [hintTitle('🏝️ All floors'), key('Click', 'Go to a floor'), key('Q E', 'Turn'), key('F / Esc', 'Back to this floor'), key('C', 'Leave')],
  };
}
