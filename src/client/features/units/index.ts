/**
 * Icathos worker units: U swaps the office's little Claude workers for Sky's hooded Icathos worker, on
 * whichever map is up, and back. Until this browser picks a look, it follows the map: units on the Icathos
 * map (the default), the classic workers elsewhere (see core/looks.ts). They sit at their desks typing, resting or with a hand up when they're
 * waiting on you, stand at a board agent's kiosk, and walk in and out with the model's walk; a glow over
 * each visor is its status, in the colours of the classic worker's bulb.
 *
 * Every unit shares one geometry, one texture and one material; the visor glows are one instanced mesh,
 * one draw call for all of them. Lite mode (U again) holds poses still between a few updates a second,
 * eases nothing, and casts no shadows; with reduced motion asked for, nothing bobs, waves or breathes.
 * What the model doesn't act out (a cell in the dungeon, dancing on the desk) the classic worker still
 * does, in its place, until it's over. Everything else the office does with a worker (where it sits,
 * its name tag and bubble, walking it in and out) is the same: a unit is only how one looks.
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import type { Parts } from '../../core/parts';
import { noOutline } from '../../core/outline';
import { toast } from '../../ui/dom';
import { STATUS_BULB } from '../../world/character/worker-badges';
import type { Worker } from '../../world/character';
import { loadModel, model } from '../../world/models';
import { toonUnique } from '../../world/toon';
import { lookFor, nextLook, savedLook, type Look } from './look';
import { LOOK_KEY } from '../../core/looks';
import { DEFAULT_MAP } from '../../../shared/maps';
import { store } from '../../state';
import { poseFor } from './pose';
import { Unit } from './unit';
import { nearCut, wideView } from '../../core/viewscale';
import { icathosLiteNow } from '../../world/icathos/motion';

const SAY: Record<Look, string> = { classic: 'Workers: the classic look', units: 'Workers: Icathos units', lite: 'Workers: Icathos units, lite' };
/** Closer than this to your camera (meters), a walking unit glides instead of playing the walk clip. */
export const CLOSE_UP = 3.2;
/** In lite mode, how often (s) a unit that isn't walking is posed again. */
const LITE_EVERY = 0.12;
/** The most units with a glow at once. */
const MAX_GLOWS = 96;
/**
 * How near where you're looking (meters: see ctx.view's focus) a unit casts a shadow, in a view that isn't
 * wide (core/viewscale.ts: in a wide one, none do). Each shadow is a draw call of its own; far off, or a
 * whole floor in the commander view, they're too small to see.
 */
export const SHADOW_NEAR = 12;
/** The most units casting a shadow at once: the nearest (see SHADOW_NEAR), however close the desks are packed. */
export const SHADOW_MAX = 6;

/** The look chosen in this browser, if one is. */
function loadLook(): Look | null {
  try {
    return savedLook(localStorage.getItem(LOOK_KEY));
  } catch {
    return null;
  }
}

export function installUnits(ctx: Ctx, parts: Pick<Parts, 'views' | 'worlds'>) {
  let chosen = loadLook();
  const wanted = () => lookFor(chosen, store.map.pick === DEFAULT_MAP);
  let look = wanted();
  /** The model has loaded (or failed to: then there are no units, and the classic workers stay). */
  let ready = false;
  let failed = false;
  let material: THREE.MeshToonMaterial | null = null;
  const units = new Map<Worker, { unit: Unit; lastT: number }>();

  const glows = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 16, 10),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false, toneMapped: false }),
    MAX_GLOWS,
  );
  glows.name = 'unit-visor-glows';
  glows.count = 0;
  glows.frustumCulled = false;
  glows.renderOrder = 2;
  noOutline(glows);
  ctx.scene.add(glows);

  function load() {
    if (ready || failed) return;
    failed = true; // until it loads: asked for once
    loadModel('icathos-worker').then(
      (m) => {
        // One material for every copy: the office's toon shading, with the model's own texture.
        const made = m.scene.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh | undefined;
        material = toonUnique('#ffffff');
        material.map = (made?.material as THREE.MeshStandardMaterial | undefined)?.map ?? null;
        material.name = 'icathos-worker';
        failed = false;
        ready = true;
      },
      (err: unknown) => console.error('the Icathos worker model didn’t load', err),
    );
  }
  if (look !== 'classic') load();

  function setLook(next: Look) {
    look = chosen = next;
    try {
      localStorage.setItem(LOOK_KEY, look);
    } catch {
      // storage blocked: it's just not remembered
    }
    if (look !== 'classic') load();
    for (const { unit } of units.values()) unit.shadows = look === 'units';
    toast(SAY[look]);
  }

  // Onto another map, or this browser's choice forgotten ("Back to classic"): the look follows the map again.
  store.on('map', () => {
    chosen = loadLook();
    look = wanted();
    if (look !== 'classic') load();
  });

  // U: round the looks (see the help).
  ctx.keys.bind({ code: 'KeyU', repeat: false, run: () => setLook(nextLook(look)) });

  const at = new THREE.Vector3();
  const visor = new THREE.Vector3();
  const headQ = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const m4 = new THREE.Matrix4();
  const color = new THREE.Color();
  const live = new Set<Worker>();
  /** This frame's units, and how far each is from where you're looking: for which cast shadows. */
  const shaded: Unit[] = [];
  const shadedAt: number[] = [];
  const shadowScratch: number[] = [];

  /**
   * Shadows from the nearest units to where you're looking (SHADOW_NEAR, at most SHADOW_MAX); none in a wide
   * view, in units lite, or with Icathos lite on (where nothing on the map casts one).
   */
  function shade(wide: boolean) {
    const any = look === 'units' && !wide && !icathosLiteNow();
    const cut = any ? nearCut(shadedAt, SHADOW_NEAR, SHADOW_MAX, shadowScratch) : 0;
    for (let i = 0; i < shaded.length; i++) shaded[i].shadows = shadedAt[i] < cut;
  }

  /** Whether `o` is still in the scene: a worker sent home stays, walking out, after it's off the floor's list. */
  const inScene = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === ctx.scene) return true;
    return false;
  };

  /**
   * Shows `w` as a unit this frame (or as itself, when it's off or acting out what a unit doesn't), posed
   * standing (at a kiosk, packing up to go) or sitting, and its glow as glow `n`: how many glows that makes.
   */
  function show(w: Worker, standing: boolean, f: { dt: number; t: number; on: boolean; motion: 'full' | 'reduced' | 'lite'; focus: THREE.Vector3; wide: boolean }, n: number): number {
    let entry = units.get(w);
    // In a cell or up on its desk dancing, the classic worker acts it out.
    if (!f.on || w.jailed || w.dancing) {
      w.body.visible = true;
      if (entry) entry.unit.scene.visible = false;
      return n;
    }
    if (!entry) {
      const copy = model('icathos-worker');
      if (!copy) {
        w.body.visible = true;
        return n;
      }
      entry = { unit: new Unit(copy, material!), lastT: -1 };
      entry.unit.shadows = look === 'units';
      w.root.add(entry.unit.scene);
      units.set(w, entry);
    }
    const { unit } = entry;
    w.body.visible = false;
    unit.scene.visible = true;
    // Whether it casts a shadow is settled once every unit is placed (see shade).
    w.root.getWorldPosition(at);
    shaded.push(unit);
    shadedAt.push(Math.hypot(at.x - f.focus.x, at.z - f.focus.z));
    const walking = w.walking;
    // Lite: a unit that isn't walking is posed a few times a second, not every frame.
    if (f.motion !== 'lite' || walking || f.t - entry.lastT >= LITE_EVERY || entry.lastT < 0) {
      const dt = entry.lastT < 0 ? f.dt : Math.min(0.25, Math.max(f.dt, f.t - entry.lastT));
      unit.update(dt, f.t, { pose: walking ? 'stand' : poseFor(w.status, standing), walking, closeUp: at.distanceTo(ctx.camera.position) < CLOSE_UP, motion: f.motion });
      entry.lastT = f.t;
    }
    // Its status, over its visor.
    if (n >= MAX_GLOWS) return n;
    unit.visor(visor);
    unit.head.getWorldQuaternion(headQ);
    // Sized by the unit as it's drawn (its seat's scale and its own), not its head bone's: the armature has a scale of its own inside.
    unit.scene.getWorldScale(scale);
    const s = scale.x * (w.status === 'needs_input' && f.motion === 'full' ? 1 + Math.abs(Math.sin(f.t * 8)) * 0.35 : 1);
    m4.compose(visor, headQ, scale.set(0.12 * s, 0.085 * s, 0.035 * s));
    glows.setMatrixAt(n, m4);
    glows.setColorAt(n, color.set(STATUS_BULB[w.status] ?? STATUS_BULB.idle));
    return n + 1;
  }

  // After the workers have moved (see installWorkerViews), each unit is posed where its worker is.
  ctx.ticks.add('others', ({ dt, t }) => {
    const f = { dt, t, on: look !== 'classic' && ready && !!material, motion: (look === 'lite' ? 'lite' : ctx.reduceMotion.matches ? 'reduced' : 'full') as 'full' | 'reduced' | 'lite', focus: ctx.view.focus(ctx.camera.position), wide: wideView(ctx) };
    let n = 0;
    live.clear();
    shaded.length = 0;
    shadedAt.length = 0;
    for (const v of parts.views.workerViews.values()) {
      live.add(v.model);
      n = show(v.model, !!parts.worlds.plan().byId.get(v.deskId)?.station || !!v.model.leaving, f, n);
    }
    // The board agents waiting by their kiosks before anyone has asked them anything: units too, on their feet.
    for (const a of parts.worlds.idleAgents()) {
      live.add(a.model);
      n = show(a.model, true, f, n);
    }
    // Off the floor's list but still in the scene: sent home and on its way out. Once it's gone, its unit goes too.
    for (const [w, { unit }] of units) {
      if (live.has(w)) continue;
      if (inScene(w.root)) n = show(w, true, f, n);
      else {
        unit.dispose();
        units.delete(w);
      }
    }
    shade(f.wide);
    glows.count = n;
    glows.instanceMatrix.needsUpdate = true;
    if (glows.instanceColor) glows.instanceColor.needsUpdate = true;
  });

  return {
    /** How workers look now. */
    look: () => look,
    setLook,
    /** How many units there are, and whether the model's in. */
    count: () => units.size,
    /** Where each unit playing its walk is (for headless checks: see the PR's screenshots). */
    walkers: () => [...units.values()].filter(({ unit }) => unit.scene.visible && unit.walkWeight > 0.5).map(({ unit }) => unit.scene.getWorldPosition(new THREE.Vector3())),
    ready: () => ready,
  };
}
