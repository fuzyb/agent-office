// Mounting the map. `mountScene(container)` puts the scene layer (sky, WebGL canvas, unit labels and the
// fixture badge) at the bottom of `container`; whatever DOM overlay sits above it in the same container
// (the Panels desk's HUD) stays on top. The map takes clicks only on itself and its unit labels: give the
// overlay `pointer-events: none` except on its own panels.
//
//   <div id="app">                       ← container (position: relative or fixed, sized)
//     <div class="ic-scene">…</div>      ← added by mountScene (z-index 0)
//     <div class="your-overlay">…</div>  ← added by the overlay's owner after mounting (z-index 1)
//   </div>
//
// Selection crosses the boundary as DOM events on `container` (see selection.ts), so the overlay needs no
// Scene import: listen for `icathos:selection`, dispatch `icathos:select-request`.
import * as THREE from 'three';
import type { EventEnvelope } from './feed/api-temporary.js';
import { createFixtureFeed } from './feed/fixture.js';
import { createFeedStore, type FeedStore } from './feed/store.js';
import { createClock, motionPreference } from './motion.js';
import { createOverlay } from './overlay.js';
import { createSelection, type Selection, type SelectionSource } from './selection.js';
import { createSky } from './sky.js';
import { createStage } from './stage.js';
import { createUnitsLayer } from './world/units.js';

export interface SceneHandle {
  /** The scene's own layer inside the container. */
  readonly element: HTMLElement;
  readonly selection: Selection;
  /** The feed the map shows (the local fixture until icathos/api lands; TEMPORARY store, see feed/store.ts). */
  readonly feed: FeedStore;
  /** Draw one frame now (the manual clock's tests). */
  frame(): void;
}

export interface MountOptions {
  /** URL query (motion=reduced|full, clock=manual). Defaults to location.search. */
  search?: string;
  /** Install window.__icathos test hooks (deterministic screenshots). */
  testHooks?: boolean;
}

declare global {
  interface Window {
    /** Test hooks for deterministic headless screenshots (only meaningful with ?clock=manual). */
    __icathos?: {
      ready: boolean;
      advance(ms: number): void;
      select(id: string | null): void;
      /** Feed one event through the real store (to show a gap and the resync that follows). */
      inject(e: EventEnvelope): boolean;
      stats(): { drawCalls: number; triangles: number };
      /** What the map shows: every unit's state, scene-placed desk and position, every station's state, and the selection. */
      shown(): { units: { id: string; state: string; sceneDesk: string | null; x: number; z: number }[]; stations: { id: string; state: string | null }[]; selected: string | null; status: string };
    };
  }
}

export function mountScene(container: HTMLElement, opts: MountOptions = {}): SceneHandle {
  const search = opts.search ?? location.search;
  const params = new URLSearchParams(search);

  const root = document.createElement('div');
  root.className = 'ic-scene';
  container.prepend(root);
  root.appendChild(createSky());
  const world = document.createElement('div');
  world.className = 'ic-world';
  root.appendChild(world);

  const motion = motionPreference(search, window.matchMedia?.('(prefers-reduced-motion: reduce)'));
  document.documentElement.classList.toggle('ic-reduced-motion', motion.reduced);
  motion.onChange((r) => document.documentElement.classList.toggle('ic-reduced-motion', r));

  const clock = createClock(params.get('clock') === 'manual');
  const stage = createStage(world);
  const units = createUnitsLayer(stage.citadel.stations);
  stage.scene.add(units.group);

  const selection = createSelection(container, (id) => units.canSelect(id));
  selection.subscribe((d) => units.select(d.unitId));
  const select = (id: string | null, source: SelectionSource) => {
    if (id === null || units.canSelect(id)) selection.set(id, source);
  };

  // The feed. Until the Backend desk's feed (icathos/api) lands, a local fixture stands in, labelled on screen.
  const store = createFeedStore();
  const fixture = createFixtureFeed();
  const overlay = createOverlay((id) => select(id, 'label'));
  world.appendChild(overlay.element);
  const tag = document.createElement('div');
  tag.className = 'ic-sample-tag';

  world.appendChild(tag);
  // not live: shown whenever the feed is connecting or resyncing, and the map is dimmed under it
  const sync = document.createElement('div');
  sync.className = 'ic-sync';
  sync.setAttribute('role', 'status');
  sync.hidden = true;
  world.appendChild(sync);
  const showStatus = (status: string) => {
    const live = status === 'live';
    root.classList.toggle('ic-scene--not-live', !live);
    sync.hidden = live;
    sync.textContent = status === 'resyncing' ? 'Resyncing with the feed: the map is not live' : 'Connecting to the feed: the map is not live';
  };
  showStatus(store.state.status);

  store.subscribe((state, change) => {
    showStatus(state.status);
    if (!state.snapshot || change.kind === 'status') return;
    // a snapshot (the first, or a resync's answer) places units where they are; only events make them walk
    units.sync(state.snapshot, clock.now(), change.kind === 'snapshot');
    overlay.sync(state.snapshot);
    // the data's origin, from the feed itself: a fixture is always labelled as one
    tag.hidden = state.snapshot.origin.kind !== 'fixture';
    tag.textContent = state.snapshot.origin.label;
    // a selected unit that has left (or is walking out) is no longer selected
    if (selection.current && !units.canSelect(selection.current)) selection.set(null, 'left');
  });
  // connect: ask for a snapshot, and the fixture "server" answers that request
  store.receiveSnapshot(store.connect(), fixture.snapshot());

  // Clicking a unit on the map selects it.
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  stage.renderer.domElement.addEventListener('click', (e) => {
    const r = stage.renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, stage.camera);
    const id = units.pick(raycaster);
    if (id) select(id, 'map');
  });

  let resyncAt: number | null = null;
  stage.onFrame((seconds, reduced) => {
    for (const e of fixture.due(seconds * 1000)) store.applyEvent(e);
    // after a gap the store has asked for a snapshot (a real transport sends that hello); the fixture "server"
    // answers it a moment later, echoing the request's id, which is the only thing that ends the resync
    const pending = store.state.status === 'resyncing' ? store.state.pending : null;
    if (pending) {
      if (resyncAt === null) resyncAt = seconds + 0.8;
      else if (seconds >= resyncAt) {
        resyncAt = null;
        store.receiveSnapshot(pending, fixture.current());
      }
    } else resyncAt = null;
    units.update(seconds, reduced);
    overlay.place((id) => units.anchor(id), (p) => stage.toScreen(p), units.selected);
  });

  const frame = () => stage.render(clock.now(), motion.reduced);

  if (opts.testHooks) {
    window.__icathos = {
      ready: true,
      advance(ms) {
        // step in small slices so anything that integrates over time (walking) does so the same way as live
        let left = ms;
        while (left > 0) {
          const step = Math.min(50, left);
          clock.advance(step);
          left -= step;
          frame();
        }
        frame();
      },
      select(id) {
        select(id, 'map');
        frame();
      },
      inject(e) {
        const ok = store.applyEvent(e);
        frame();
        return ok;
      },
      stats() {
        const info = stage.renderer.info.render;
        return { drawCalls: info.calls, triangles: info.triangles };
      },
      shown() {
        const snap = store.state.snapshot;
        return {
          units: (snap?.workers ?? []).map((u) => {
            const a = units.anchor(u.id);
            return { id: u.id, state: u.state, sceneDesk: units.sceneDesk(u.id), x: a?.x ?? NaN, z: a?.z ?? NaN };
          }),
          stations: stage.citadel.stations.map((s) => ({ id: s.id, state: s.state })),
          selected: selection.current,
          status: store.state.status,
        };
      },
    };
  }

  if (clock.manual) {
    frame();
  } else {
    const loop = () => {
      frame();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  return { element: root, selection, feed: store, frame };
}
