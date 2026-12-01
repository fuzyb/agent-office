/**
 * The commander view: C flips whichever map is up (the office, the castle, the station, any of your
 * own) to an angled top-down view, like a strategy game's. An orthographic camera at the 2:1 isometric
 * angle (see rig.ts) that you pan (W A S D, the arrows, dragging, or the mouse at the screen's edge),
 * zoom (the wheel) and turn a quarter at a time (Q and E). A click selects a worker or a desk, and the
 * desk keys act on what's selected from anywhere on the floor (Enter for E). C or Esc goes back.
 *
 * Everything above a cut a little over head height is left out (the ceiling, the roof, the floors
 * above), so you see into the room on any map; it's drawn without the toon outline (see the view
 * effect below). Lite mode (Z) draws it more cheaply still: shadows held still, one pixel per pixel
 * and no easing. With reduced motion asked for, nothing eases
 * or pulses either. Walking about is just as it was: this is a view you switch to, not a new office.
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { aside, hintTitle, key } from '../../core/hint';
import type { Parts } from '../../core/parts';
import { interactionAvailable, type DeskKey } from '../../interaction';
import { isTyping } from '../../player';
import { store } from '../../state';
import { modalOpen } from '../../ui/dom';
import { CommanderRig, DISTANCE, SIZE } from './rig';
import { SelectionRing, focusOf, pick, type Selection } from './select';

/** How high above your floor the view is cut away (meters), how far [ and ] move it, and its bounds; past the top, nothing's cut. */
const CUT = { start: 2.6, step: 0.6, min: 1.4, max: 12 } as const;
/** How close (pixels) the mouse must be to the screen's edge to pan that way. */
const EDGE = 14;
/** A press that moves the mouse further than this (pixels) is a drag, not a click. */
const CLICK_SLOP = 5;
/** Where lite mode is remembered between visits. */
const LITE_KEY = 'agent-office.commander-lite';

const PAN_KEYS: Readonly<Record<string, readonly [number, number]>> = {
  KeyW: [0, 1],
  ArrowUp: [0, 1],
  KeyS: [0, -1],
  ArrowDown: [0, -1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

/** The desk keys that act on what's selected, and what each is at a desk: Enter is E here (E turns the view). */
const SELECTED_KEYS: Readonly<Record<string, DeskKey>> = { Enter: 'E', NumpadEnter: 'E', KeyP: 'P', KeyR: 'R', KeyX: 'X', KeyB: 'B', KeyO: 'O', KeyL: 'L' };

function loadLite(): boolean {
  try {
    return localStorage.getItem(LITE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveLite(on: boolean) {
  try {
    localStorage.setItem(LITE_KEY, on ? '1' : '0');
  } catch {
    // storage blocked: it's just not remembered
  }
}

export type CommanderParts = Pick<Parts, 'pointer' | 'views' | 'stage' | 'rooftop' | 'focus' | 'archipelago'>;

/** Registers C, the commander activity, its view and its frame. Install it after the key guards. */
export function installCommander(ctx: Ctx, parts: CommanderParts) {
  const { player, canvas } = ctx;
  const rig = new CommanderRig();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, DISTANCE * 3);
  camera.name = 'commander';
  const ring = new SelectionRing();
  ctx.scene.add(ring.mesh);
  const cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  const clipping = [cutPlane];
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const deskAt = new THREE.Vector3();
  /** Where the view is looking, for the laptops' screens (see focusOf), kept up to date each frame while it's up. */
  const focus = new THREE.Vector3();
  /** Where a desk stands on the map that's up, if it has it. */
  const deskSpot = (id: string, out: THREE.Vector3) => {
    const desk = ctx.world().desks.get(id);
    if (!desk) return false;
    desk.group.getWorldPosition(out);
    return true;
  };

  let on = false;
  let lite = loadLite();
  /** How high the cut is over your floor (meters), or Infinity for no cut. */
  let cut: number = CUT.start;
  /** The floor you're on (your feet's height when you came into the view, or last stood on another level). */
  let floorY = 0;
  /** Go back to looking at you, once any trip's over (you went to another floor, the map changed, you were put at a desk). */
  let recentre = false;
  let selection: Selection | null = null;
  /** The pan keys held down. */
  const held = new Set<string>();
  /** Where the mouse is over the canvas (pixels from its top left), or null off it, over a panel, or not moved since the view came up. */
  let mouse: { x: number; y: number } | null = null;
  let drag: { x: number; y: number; moved: number; id: number } | null = null;
  /** What lite mode changed, to put back. */
  let saved: { shadows: boolean; pixelRatio: number } | null = null;

  const snapping = () => lite || ctx.reduceMotion.matches;
  const aspect = () => ctx.camera.aspect || canvas.clientWidth / Math.max(1, canvas.clientHeight);

  /** Lite mode's cheaper drawing, on while the view is and lite is; off otherwise. */
  function applyLite() {
    const want = on && lite;
    const { renderer } = parts.stage;
    if (want && !saved) {
      saved = { shadows: renderer.shadowMap.autoUpdate, pixelRatio: renderer.getPixelRatio() };
      // Held still rather than switched off, so no material has to be rebuilt either way.
      renderer.shadowMap.autoUpdate = false;
      renderer.setPixelRatio(1);
    } else if (!want && saved) {
      renderer.shadowMap.autoUpdate = saved.shadows;
      renderer.setPixelRatio(saved.pixelRatio);
      saved = null;
    }
  }

  function lookAtYou(snap: boolean) {
    floorY = player.pos.y;
    rig.lookAt({ x: player.pos.x, y: floorY, z: player.pos.z }, snap);
  }

  function enter() {
    if (on) return;
    // Whatever you were in the middle of (the tee, a car, the ladder) stops, as starting anything else does.
    ctx.activities.stopAll('start');
    player.stopWalking();
    if (player.view !== 'third') player.setView('third');
    player.unlock();
    player.clearKeys();
    on = true;
    selection = null;
    // Where the mouse was before counts for nothing: it pans at the edge once it's moved.
    mouse = null;
    lookAtYou(true);
    focusOf(null, deskSpot, rig.target, focus);
    applyLite();
    document.body.classList.add('commander-active');
    ctx.hint.invalidate();
  }

  function exit() {
    if (!on) return;
    on = false;
    parts.archipelago.close();
    held.clear();
    drag = null;
    selection = null;
    ring.mesh.visible = false;
    applyLite();
    document.body.classList.remove('commander-active');
    player.setView(ctx.settings.view);
    player.enabled = !modalOpen() && !ctx.trip();
    player.clearKeys();
    ctx.hint.invalidate();
    if (!modalOpen()) setTimeout(parts.focus.backToGame, 0);
  }

  function setLite(v: boolean) {
    lite = v;
    saveLite(v);
    applyLite();
    ctx.hint.invalidate();
  }

  function setCut(v: number) {
    cut = v > CUT.max ? Infinity : Math.max(CUT.min, v);
    ctx.hint.invalidate();
  }

  /** The units on the floor: every worker the office is showing. */
  function* units() {
    for (const v of parts.views.workerViews.values()) if (v.model.root.parent) yield { root: v.model.root, deskId: v.deskId, name: v.name };
  }

  /** What a click can land on that's the map: the same as aiming does (see aimedAt in input/pointer.ts). */
  function pickables(): THREE.Object3D[] {
    const roof = parts.rooftop.roof();
    if (ctx.upTop() && roof) return roof.pickables;
    return ctx.inOffice() ? [ctx.office.group, ...ctx.usables.pickables()] : ctx.world().pickables;
  }

  /** Selects what's under the screen point (`x`, `y` pixels over the canvas), or nothing. */
  function selectAt(x: number, y: number) {
    ndc.set((x / canvas.clientWidth) * 2 - 1, -(y / canvas.clientHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    selection = pick(raycaster, { units, pickables, usable: () => parts.pointer.usable() }, cutHeight());
    ctx.hint.invalidate();
  }

  function cutHeight(): number {
    return cut === Infinity ? Infinity : floorY + cut;
  }

  /** The screen point (pixels over the canvas) as normalized device coordinates. */
  function toNdc(x: number, y: number): [number, number] {
    return [(x / Math.max(1, canvas.clientWidth)) * 2 - 1, -(y / Math.max(1, canvas.clientHeight)) * 2 + 1];
  }

  // ---- The keys -------------------------------------------------------------------------------------
  ctx.activities.add({
    id: 'commander',
    active: () => on,
    takesCamera: true,
    hidesHands: true,
    stop(why) {
      // Starting something else ends it; being taken somewhere (another floor, a desk, a new map) only moves the view.
      if (why === 'start') exit();
      else recentre = true;
    },
    key(e) {
      // Every floor at once (see features/archipelago): it has the keys first while it's up; F brings it up.
      if (parts.archipelago.active() && parts.archipelago.key(e)) return true;
      if (e.code === 'KeyF') {
        if (!e.repeat) parts.archipelago.open(rig.step);
        return true;
      }
      if (e.code === 'KeyC' || e.code === 'Escape') {
        if (!e.repeat) exit();
        return true;
      }
      if (PAN_KEYS[e.code]) {
        e.preventDefault();
        return true;
      }
      if (e.code === 'KeyQ' || e.code === 'KeyE') {
        if (!e.repeat) rig.rotate(e.code === 'KeyQ' ? -1 : 1);
        return true;
      }
      if (e.code === 'KeyZ') {
        if (!e.repeat) setLite(!lite);
        return true;
      }
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        const base = cut === Infinity ? CUT.max + CUT.step : cut;
        setCut(base + (e.code === 'BracketLeft' ? -CUT.step : CUT.step));
        return true;
      }
      if (e.code === 'Space' || e.code === 'Home') {
        e.preventDefault();
        centre();
        return true;
      }
      const deskKey = SELECTED_KEYS[e.code];
      if (deskKey && selection?.it && !e.repeat) {
        const used = parts.pointer.use(selection.it, deskKey, null);
        // P and L open a text box, which the key mustn't land in.
        if (used) e.preventDefault();
        return used;
      }
      // Anything else (N, T, H, Tab, V, the emotes…) is the office's as usual.
      return false;
    },
    hint: (el) => drawHint(el),
  });

  // C, from walking about: unless you're at a desk where C shows the worker's changes.
  ctx.keys.add('activity', (e) => {
    if (on || e.code !== 'KeyC' || e.repeat || e.shiftKey || ctx.trip()) return false;
    const at = parts.pointer.target();
    const worker = at?.deskId ? store.workerAtDesk(at.deskId) : undefined;
    if (at && interactionAvailable(at, 'C', { worker, room: false, note: null, carrying: !!ctx.carrying() })) return false;
    enter();
    return true;
  });

  // The pan keys while they're held (the key chain only hears them go down).
  window.addEventListener('keydown', (e) => {
    if (on && PAN_KEYS[e.code] && !modalOpen() && !isTyping(e) && !e.ctrlKey && !e.metaKey && !e.altKey) held.add(e.code);
  });
  window.addEventListener('keyup', (e) => held.delete(e.code));
  window.addEventListener('blur', () => {
    held.clear();
    drag = null;
  });

  /** Looks at what's selected, or at you. */
  function centre() {
    const sel = selection;
    if (sel?.unit) {
      sel.unit.getWorldPosition(deskAt);
      rig.lookAt({ x: deskAt.x, y: floorY, z: deskAt.z }, snapping());
    } else if (sel?.it) rig.lookAt({ x: sel.it.x, y: floorY, z: sel.it.z }, snapping());
    else lookAtYou(snapping());
  }

  // ---- The mouse --------------------------------------------------------------------------------------
  canvas.addEventListener('pointerdown', (e) => {
    if (!on || modalOpen() || !e.isPrimary) return;
    drag = { x: e.clientX, y: e.clientY, moved: 0, id: e.pointerId };
    canvas.setPointerCapture?.(e.pointerId);
  });
  // Where the mouse is, for panning at the edge: only while it's over the scene itself, not a panel
  // over it (the canvas hears nothing once the mouse is over one, so it's followed on the window).
  window.addEventListener('pointermove', (e) => {
    if (!on || e.pointerType !== 'mouse') return;
    const r = canvas.getBoundingClientRect();
    mouse = e.target === canvas ? { x: e.clientX - r.left, y: e.clientY - r.top } : null;
  });
  document.addEventListener('pointerout', (e) => !e.relatedTarget && (mouse = null));
  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    if (!on || !drag || e.pointerId !== drag.id || parts.archipelago.active()) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved <= CLICK_SLOP) return;
    // The floor follows the mouse.
    const o = rig.groundOffset((2 * dx) / Math.max(1, r.width), (-2 * dy) / Math.max(1, r.height), aspect());
    rig.move(-o.x, -o.z);
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = drag;
    drag = null;
    if (!on || !d || e.pointerId !== d.id) return;
    canvas.releasePointerCapture?.(e.pointerId);
    if (d.moved > CLICK_SLOP || e.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    if (parts.archipelago.active()) parts.archipelago.click(e.clientX - r.left, e.clientY - r.top);
    else selectAt(e.clientX - r.left, e.clientY - r.top);
  });
  canvas.addEventListener('pointercancel', () => (drag = null));
  canvas.addEventListener('contextmenu', (e) => on && e.preventDefault());
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!on) return;
      e.preventDefault();
      if (parts.archipelago.active()) return parts.archipelago.wheel(e.deltaY);
      // Out past the farthest it zooms: every floor at once.
      if (e.deltaY > 0 && rig.size >= SIZE.max) return parts.archipelago.open(rig.step);
      // Toward the mouse: the floor under it stays under it.
      const r = canvas.getBoundingClientRect();
      const [nx, ny] = toNdc(e.clientX - r.left, e.clientY - r.top);
      const lines = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      rig.zoom(Math.exp(THREE.MathUtils.clamp(e.deltaY * lines, -400, 400) * 0.0015), rig.groundOffset(nx, ny, aspect()));
      if (snapping()) rig.snap();
    },
    { passive: false },
  );

  // ---- Each frame -------------------------------------------------------------------------------------
  // Before you'd move: in this view your legs stay put, and the mouse is the view's.
  ctx.ticks.add('pre', () => {
    if (!on) return;
    player.enabled = false;
    player.clearKeys();
    if (player.view !== 'third') player.setView('third');
  });

  // Once everything has moved and before it's drawn: the view, the cut and the ring.
  ctx.ticks.add('hud', ({ dt, t }) => {
    if (!on) return;
    if (recentre && !ctx.trip()) {
      recentre = false;
      selection = null;
      lookAtYou(true);
      ctx.hint.invalidate();
    }
    // Up onto the loft or down to the garage: the cut goes with you.
    if (player.grounded && Math.abs(player.pos.y - floorY) > 1.5) {
      floorY = player.pos.y;
      const at = rig.target;
      rig.lookAt({ x: at.x, y: floorY, z: at.z }, snapping());
    }
    // What's selected went away (a worker sent home): nothing is.
    if (selection?.unit && !selection.unit.parent) {
      selection = null;
      ctx.hint.invalidate();
    }
    let right = 0;
    let up = 0;
    for (const code of held) {
      const [r, u] = PAN_KEYS[code];
      right += r;
      up += u;
    }
    if (mouse && !drag && document.hasFocus()) {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (mouse.x < EDGE) right -= 1;
      else if (mouse.x > w - EDGE) right += 1;
      if (mouse.y < EDGE) up += 1;
      else if (mouse.y > h - EDGE) up -= 1;
    }
    rig.pan(Math.sign(right), Math.sign(up), dt);
    rig.update(dt, snapping());
    const p = rig.pose(aspect());
    camera.left = -p.halfWidth;
    camera.right = p.halfWidth;
    camera.top = p.halfHeight;
    camera.bottom = -p.halfHeight;
    camera.updateProjectionMatrix();
    camera.position.set(p.position.x, p.position.y, p.position.z);
    camera.lookAt(p.target.x, p.target.y, p.target.z);
    camera.updateMatrixWorld();
    // Kept: points above the cut are clipped (the plane faces down, so they're behind it).
    cutPlane.constant = cutHeight() === Infinity ? 1e6 : cutHeight();
    const pulse = snapping() ? 0 : 0.05 * Math.sin(t * 3);
    ring.place(selection, deskSpot, pulse);
    focusOf(selection, deskSpot, rig.target, focus);
  });

  // Drawn through the commander's camera, cut away above the cut, and with no haze: it's all in view.
  // And with no toon outline: three's OutlineEffect draws its outlines with clipping off, so the
  // ceiling's and the roof's would still be drawn over the room (and it halves the draw calls).
  let fogWas: { near: number; far: number } | null = null;
  let clipWas: THREE.Plane[] = [];
  let outlineWas = true;
  /**
   * The sun's shadows only round where you're looking (meters each way from the focus): what casts one
   * further off isn't drawn in the shadow pass at all, and the shadows near are sharper for it (the same
   * shadow map over less ground). Put back after the frame, for walking about.
   */
  const SHADOW_REACH = 16;
  const sunWas = { l: 0, r: 0, t: 0, b: 0, pos: new THREE.Vector3(), target: new THREE.Vector3() };
  const shift = new THREE.Vector3();
  ctx.view.add({
    camera: () => (on ? camera : null),
    // The screens near what you're looking at (or have selected) repaint often, not the ones near where you stand.
    focus: () => (on ? focus : null),
    filter: {
      begin() {
        if (!on) return false;
        const { renderer, effect } = parts.stage;
        outlineWas = effect.enabled;
        effect.enabled = false;
        clipWas = renderer.clippingPlanes;
        // Not over every floor at once: the cut is the floor's.
        renderer.clippingPlanes = parts.archipelago.active() ? clipWas : clipping;
        const fog = ctx.scene.fog;
        if (fog instanceof THREE.Fog) {
          fogWas = { near: fog.near, far: fog.far };
          fog.near = DISTANCE * 4;
          fog.far = DISTANCE * 5;
        }
        // The sun and its target moved together onto the focus (the light keeps its direction), its shadow camera drawn in close.
        const { sun } = parts.stage;
        const cam = sun.shadow.camera;
        Object.assign(sunWas, { l: cam.left, r: cam.right, t: cam.top, b: cam.bottom });
        sunWas.pos.copy(sun.position);
        sunWas.target.copy(sun.target.position);
        shift.subVectors(focus, sun.target.position);
        sun.position.add(shift);
        sun.target.position.copy(focus);
        sun.updateMatrixWorld();
        sun.target.updateMatrixWorld();
        Object.assign(cam, { left: -SHADOW_REACH, right: SHADOW_REACH, top: SHADOW_REACH, bottom: -SHADOW_REACH });
        cam.updateProjectionMatrix();
        return true;
      },
      end() {
        parts.stage.effect.enabled = outlineWas;
        parts.stage.renderer.clippingPlanes = clipWas;
        const fog = ctx.scene.fog;
        if (fogWas && fog instanceof THREE.Fog) Object.assign(fog, fogWas);
        fogWas = null;
        const { sun } = parts.stage;
        const cam = sun.shadow.camera;
        Object.assign(cam, { left: sunWas.l, right: sunWas.r, top: sunWas.t, bottom: sunWas.b });
        cam.updateProjectionMatrix();
        sun.position.copy(sunWas.pos);
        sun.target.position.copy(sunWas.target);
        sun.updateMatrixWorld();
        sun.target.updateMatrixWorld();
      },
    },
  });

  // ---- The hint bar -----------------------------------------------------------------------------------
  function drawHint(el: HTMLElement) {
    if (parts.archipelago.active()) return ctx.hint.draw(el, 'archipelago', () => parts.archipelago.hint());
    const sel = selection;
    const desk = sel?.it ? ctx.interactions.hint(sel.it) : null;
    const cutSays = cut === Infinity ? 'No cut' : `Cut ${cut.toFixed(1)} m`;
    const k = `commander|${lite}|${cutSays}|${sel?.name ?? ''}|${sel?.it?.kind ?? ''}${sel?.it?.deskId ?? ''}|${desk?.k ?? ''}`;
    ctx.hint.draw(el, k, () => {
      const out: (HTMLElement | string)[] = [hintTitle('🛰️ Commander')];
      if (sel?.name) out.push(aside(sel.name));
      if (desk) out.push(...forCommander(desk.parts));
      out.push(key('W A S D', 'Pan'), key('Wheel', 'Zoom'), key('Q E', 'Turn'), key('Click', 'Select'), key('Space', 'Centre'), key('[ ]', cutSays), key('Z', lite ? 'Lite: on' : 'Lite: off'), key('F', 'All floors'), key('C', 'Leave'));
      return out;
    });
  }

  /** A desk's hint as it reads here: Enter is its E (E turns the view), and C (its changes) isn't to hand. */
  function forCommander(bits: (HTMLElement | string)[]): (HTMLElement | string)[] {
    return bits.filter((p) => {
      if (typeof p === 'string') return true;
      const k = p.querySelector('.key');
      if (k?.textContent === 'C') return false;
      if (k?.textContent === 'E') k.textContent = '↵';
      return true;
    });
  }

  return {
    /** Whether the commander view is up. */
    active: () => on,
    enter,
    exit,
    toggle: () => (on ? exit() : enter()),
    setLite,
    lite: () => lite,
    /** What's selected, if anything. */
    selection: () => selection,
    /** Selects what's under a point of the canvas (pixels from its top left), as a click there does. */
    selectAt,
    rig,
    camera,
  };
}
