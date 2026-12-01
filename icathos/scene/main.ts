// Icathos renderer entry. Imports nothing from the old office client (src/client): this is a new app.
import './styles.css';
import * as THREE from 'three';
import { createHud } from '../board/hud.js';
import { createFixtureFeed } from './feed/fixture.js';
import { createFeedStore } from './feed/store.js';
import { createClock, motionPreference } from './motion.js';
import { createOverlay } from './overlay.js';
import { createSky } from './sky.js';
import { createStage } from './stage.js';
import { createUnitsLayer } from './world/units.js';

declare global {
  interface Window {
    /** Test hooks for deterministic headless screenshots (only meaningful with ?clock=manual). */
    __icathos?: {
      ready: boolean;
      advance(ms: number): void;
      select(id: string | null): void;
      stats(): { drawCalls: number; triangles: number };
      /** What the map shows: every unit's state, station and place, and every station's state. */
      shown(): { units: { id: string; state: string; station: string | null; x: number; z: number }[]; stations: { id: string; state: string | null }[] };
    };
  }
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos: #app is missing');

app.appendChild(createSky());
const world = document.createElement('div');
world.className = 'ic-world';
app.appendChild(world);

const motion = motionPreference(location.search, window.matchMedia?.('(prefers-reduced-motion: reduce)'));
document.documentElement.classList.toggle('ic-reduced-motion', motion.reduced);
motion.onChange((r) => document.documentElement.classList.toggle('ic-reduced-motion', r));

const clock = createClock(params.get('clock') === 'manual');
const stage = createStage(world);
const units = createUnitsLayer(stage.citadel.stations);
stage.scene.add(units.group);

// The feed. Until the Backend desk's feed (icathos/api) lands, a local fixture stands in, labelled on screen.
const store = createFeedStore();
const fixture = createFixtureFeed();
const select = (id: string | null) => {
  units.select(id);
  renderHud();
};
// the time the HUD shows: the fixture's own clock while on sample data, so its readings age as they would
const now = () => (store.state.snapshot?.fixture ? fixture.now(clock.now() * 1000) : Date.now());
const hud = createHud(app, { now });
let hudSecond = -1;
function renderHud(): void {
  if (store.state.snapshot) hud.render(store.state.snapshot, units.selected);
}
const overlay = createOverlay((id) => select(id));
world.appendChild(overlay.element);
const tag = document.createElement('div');
tag.className = 'ic-sample-tag';
tag.textContent = 'Fixture feed · sample data';
world.appendChild(tag);

let opening = true;
store.subscribe((state) => {
  if (!state.snapshot) return;
  units.sync(state.snapshot, clock.now(), opening);
  overlay.sync(state.snapshot);
  tag.hidden = !state.snapshot.fixture;
  renderHud();
});
store.applySnapshot(fixture.snapshot());
opening = false;
// open on whoever needs you first, if anyone does
select(store.state.snapshot?.units.find((u) => u.state === 'needs-you')?.id ?? null);

// Clicking a unit on the map selects it.
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
stage.renderer.domElement.addEventListener('click', (e) => {
  const r = stage.renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, stage.camera);
  const id = units.pick(raycaster);
  if (id) select(id);
});

stage.onFrame((seconds, reduced) => {
  for (const e of fixture.due(seconds * 1000)) store.applyEvent(e);
  units.update(seconds, reduced);
  overlay.place((id) => units.anchor(id), (p) => stage.toScreen(p), units.selected);
  // relative times ("4 min ago") and staleness move on once a second
  if (Math.floor(seconds) !== hudSecond) {
    hudSecond = Math.floor(seconds);
    renderHud();
  }
});

const frame = () => stage.render(clock.now(), motion.reduced);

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
    select(id);
    frame();
  },
  stats() {
    const info = stage.renderer.info.render;
    return { drawCalls: info.calls, triangles: info.triangles };
  },
  shown() {
    const snap = store.state.snapshot;
    return {
      units: (snap?.units ?? []).map((u) => {
        const a = units.anchor(u.id);
        return { id: u.id, state: u.state, station: u.station, x: a?.x ?? NaN, z: a?.z ?? NaN };
      }),
      stations: stage.citadel.stations.map((s) => ({ id: s.id, state: s.state })),
    };
  },
};

if (clock.manual) {
  frame();
} else {
  const loop = () => {
    frame();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
