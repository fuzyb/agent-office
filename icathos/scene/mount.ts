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
import type { SyncStatus } from '../api/client.js';
import { UNIT } from '../assets/units.js';
import { createFeedSource, type FeedSource } from './feed/source.js';
import { daylightAt, hourSource, obeliskEnergy, ownerHour, type DayPhase } from './daylight.js';
import { createClock, motionPreference, type MotionPreference } from './motion.js';
import { originLabel } from './origin-label.js';
import { createOverlay } from './overlay.js';
import { createSelection, type Selection, type SelectionSource } from './selection.js';
import { createSky, setSkyLight } from './sky.js';
import { createStage } from './stage.js';
import { NO_GATHERING, caption, gatheringOf, type Gathering } from './standups.js';
import { createFixtureTrack, type TrackSource } from './track/source.js';
import { createBeamsLayer } from './world/beams.js';
import { createUnitsLayer } from './world/units.js';
import { createWarTable } from './world/war-table.js';

export interface SceneHandle {
  /** The scene's own layer inside the container. */
  readonly element: HTMLElement;
  readonly selection: Selection;
  /** The feed the map shows: the contract's ClientStore over its fixture backend (see feed/source.ts). */
  readonly feed: FeedSource;
  /** Reduced motion, as the scene follows it (the system setting, or ?motion=). */
  readonly motion: MotionPreference;
  /**
   * The Stage 3 track stream the map draws (talk beams, bubbles, the pause look, stand-ups), or null for none. The
   * one app page hands the same stream to the panels (connect.ts), so the chat and the team channel show what the
   * map draws.
   */
  readonly track: TrackSource | null;
  /** Draw one frame now (the manual clock's tests). */
  frame(): void;
  /** Called after every frame is drawn (live, or each step of the manual clock); returns an unsubscribe. */
  onFrame(fn: () => void): () => void;
  /**
   * Tear the map down: stop its frame loop, stop hearing the feed, the system motion setting and selection
   * requests, free its GPU resources, and remove its elements and test hooks. Safe to call more than once.
   */
  dispose(): void;
  readonly disposed: boolean;
}

export interface MountOptions {
  /** URL query (motion=reduced|full, clock=manual, hour=0..24, tz=<IANA zone>, track=none). Defaults to location.search. */
  // (with a track stream, stand-ups gather at the war table; with none, the table says they aren't in the feed yet)
  search?: string;
  /** Install window.__icathos test hooks (deterministic screenshots). */
  testHooks?: boolean;
  /**
   * Show the scene's own label for fixture data (default true). The one app page (app.ts) turns it off, because
   * the panels show the same `origin.label` under their top bar.
   */
  fixtureTag?: boolean;
  /**
   * The feed to show (called once per mount; the scene disposes of it). Defaults to the fixture feed. The app
   * chooses live or fixture (feed/choose.ts).
   */
  createFeed?: () => FeedSource;
  /**
   * The Stage 3 track stream (talk beams, Pause), or null for none (called once per mount; the scene disposes of it).
   * Defaults to the fixture track for the fixture feed and none otherwise. With none, Stage 2's no-paused rule stands.
   */
  createTrack?: () => TrackSource | null;
}

declare global {
  interface Window {
    /** Test hooks for deterministic headless screenshots (only meaningful with ?clock=manual). */
    __icathos?: {
      ready: boolean;
      advance(ms: number): void;
      select(id: string | null): void;
      /** Push one event from beyond a gap through the real ClientStore (to show the resync that follows). */
      injectGap(): void;
      stats(): { drawCalls: number; triangles: number };
      /** What the map shows: every unit's state, scene-placed desk and position, every station's state, and the selection. */
      shown(): {
        units: { id: string; state: string; sceneDesk: string | null; x: number; z: number }[];
        stations: { id: string; state: string | null }[];
        selected: string | null;
        status: string;
        /** Stage 3: talk beams showing, units with a just-spoke bubble, and the pause look (only with a track stream). */
        beams: { from: string; to: string }[];
        speaking: string[];
        pause: { shown: boolean; pausing: string[]; paused: string[] };
        /** Stand-ups at the war table (only from the track stream's records): who is placed there, who has arrived. */
        standup: { inFeed: boolean; id: string | null; caption: string | null; placed: string[]; atTable: string[]; tableLit: boolean };
      };
      /** Where a unit's body is on the page (CSS px), for a real mouse click; null if it is not on the map. */
      unitPoint(id: string): { x: number; y: number } | null;
      /** Pin the time of day (0 to 24) for screenshots and recordings; null goes back to the owner's clock. */
      setHour(hour: number | null): void;
      /** The time of day shown and the obelisk's energy. */
      daylight(): { hour: number; phase: DayPhase; light: number; energy: number };
      /** What the panels were last told is selected (the one app page only). */
      panelsSelected?(): string | null;
      /** The screen open over the map; with an argument, open that one first (null closes it). The one app page only. */
      panelsScreen?(screen?: 'board' | 'approvals' | 'ledger' | 'sites' | null): string | null;
    };
  }
}

export function mountScene(container: HTMLElement, opts: MountOptions = {}): SceneHandle {
  const search = opts.search ?? location.search;
  const params = new URLSearchParams(search);

  const root = document.createElement('div');
  root.className = 'ic-scene';
  container.prepend(root);
  const sky = createSky();
  root.appendChild(sky);
  const world = document.createElement('div');
  world.className = 'ic-world';
  root.appendChild(world);

  const motion = motionPreference(search, window.matchMedia?.('(prefers-reduced-motion: reduce)'));
  document.documentElement.classList.toggle('ic-reduced-motion', motion.reduced);
  const stopMotionClass = motion.onChange((r) => document.documentElement.classList.toggle('ic-reduced-motion', r));

  const clock = createClock(params.get('clock') === 'manual');
  const stage = createStage(world);
  const units = createUnitsLayer(stage.citadel.stations);
  stage.scene.add(units.group);
  // talk beams between units: only from team-channel messages the track stream sends (world/beams.ts)
  const beams = createBeamsLayer((id) => units.canSelect(id));
  stage.scene.add(beams.group);
  // the war table: units gather there only while the track stream reports a running stand-up (standups.ts)
  const warTable = createWarTable();
  stage.scene.add(warTable.group);

  // Day and night on the owner's clock (daylight.ts): re-read once a minute, stepping (nothing animates by itself)
  const source = hourSource(search, clock.manual, Intl.DateTimeFormat().resolvedOptions().timeZone);
  let pinned: number | null = 'pinned' in source ? source.pinned : null;
  let hourNow = 13;
  let shownKey = '';
  const showDaylight = () => {
    hourNow = pinned ?? ownerHour(Date.now(), 'timeZone' in source ? source.timeZone : 'UTC');
    const key = hourNow.toFixed(4);
    if (key === shownKey) return;
    shownKey = key;
    const d = daylightAt(hourNow);
    setSkyLight(sky, d);
    stage.citadel.setDaylight(d.light);
    root.dataset.phase = d.phase;
  };
  showDaylight();

  const selection = createSelection(container, (id) => units.canSelect(id));
  const stopUnitSelection = selection.subscribe((d) => units.select(d.unitId));
  const select = (id: string | null, source: SelectionSource) => {
    if (id === null || units.canSelect(id)) selection.set(id, source);
  };

  // The feed: the contract's ClientStore over its fixture backend, labelled on screen with the feed's own origin.
  const feed = (opts.createFeed ?? createFeedSource)();
  // the track stream (Stage 3): the fixture's with the fixture feed, unless the host says otherwise
  // (?track=none: no track stream, the Stage 2 behaviour, for previews and tests)
  const track = opts.createTrack ? opts.createTrack() : feed.mode === 'fixture' && params.get('track') !== 'none' ? createFixtureTrack() : null;
  const pauseShown = track !== null;
  const pauseOptions = () => ({ pauseShown, pausing: new Set((track?.state.pausing ?? []).map((p) => p.workerId)) });
  let lastSnapshot: Parameters<typeof units.sync>[0] | null = null;
  // the last message each worker had, to tell a new one (an event) from what a snapshot already held
  const lastMessages = new Map<string, string | null>();
  const overlay = createOverlay((id) => select(id, 'label'));
  world.appendChild(overlay.element);
  // the war table's caption: the stand-up gathered there, or that stand-ups aren't in the feed yet
  const tableCaption = document.createElement('div');
  tableCaption.className = 'ic-table-caption';
  tableCaption.hidden = true;
  overlay.element.appendChild(tableCaption);
  // Who gathers at the war table: worked out again whenever the track stream or the units on the map change, never
  // on a timer. Units walk there when a running stand-up seats them, and back to their desks when it ends.
  let gathering: Gathering = NO_GATHERING;
  const regather = () => {
    const onMap = new Set(units.ids().filter((id) => units.canSelect(id)));
    gathering = gatheringOf(track?.state ?? null, onMap);
    units.gather(gathering.places, clock.now());
    warTable.setRunning(gathering.standUp !== null);
    const text = caption(gathering);
    tableCaption.hidden = text === null;
    tableCaption.textContent = text ?? '';
    tableCaption.classList.toggle('ic-table-caption--off', !gathering.inFeed);
  };
  const tag = document.createElement('div');
  tag.className = 'ic-sample-tag';
  const showTag = opts.fixtureTag ?? true;
  tag.hidden = true;

  world.appendChild(tag);
  // not live: shown whenever the feed is connecting or resyncing, and the map is dimmed under it
  const sync = document.createElement('div');
  sync.className = 'ic-sync';
  sync.setAttribute('role', 'status');
  sync.hidden = true;
  world.appendChild(sync);
  // the data's origin, from the feed itself, and for live data whether it is live NOW (origin-label.ts): green and
  // "live" only with a live snapshot and a live status, else "connecting" / "resyncing · not live"
  let origin: { kind: string; label: string } | null = null;
  const showOrigin = (status: SyncStatus) => {
    const l = originLabel(feed.mode, origin, status, showTag);
    tag.hidden = l.hidden;
    tag.textContent = l.text;
    tag.classList.toggle('ic-sample-tag--live', l.live);
    tag.classList.toggle('ic-sample-tag--down', l.state === 'connecting' || l.state === 'resyncing');
    tag.dataset.origin = l.state;
  };
  const showStatus = (status: SyncStatus) => {
    const live = status === 'live';
    root.classList.toggle('ic-scene--not-live', !live);
    sync.hidden = live;
    sync.textContent = status === 'resyncing' ? 'Resyncing with the feed: the map is not live' : 'Connecting to the feed: the map is not live';
    showOrigin(status);
  };
  showStatus(feed.status);

  const stopFeed = feed.subscribe((snapshot, status, kind) => {
    if (snapshot) origin = { kind: snapshot.origin.kind, label: snapshot.origin.label };
    showStatus(status);
    if (!snapshot || kind === 'status') return;
    // a snapshot (the first, or a resync's answer) places units where they are; only events make them walk
    units.sync(snapshot, clock.now(), kind === 'snapshot');
    overlay.sync(snapshot, pauseOptions());
    lastSnapshot = snapshot;
    // a speech bubble only for a message an EVENT brought (not one a snapshot or a resync already held)
    for (const w of snapshot.workers) {
      const had = lastMessages.get(w.id);
      if (kind === 'events' && lastMessages.has(w.id) && w.lastMessage && w.lastMessage !== had) overlay.spoke(w.id, clock.now());
      lastMessages.set(w.id, w.lastMessage);
    }
    for (const id of [...lastMessages.keys()]) if (!snapshot.workers.some((w) => w.id === id)) lastMessages.delete(id);
    // the obelisk brightens as tasks land: the share of the snapshot's tasks that are done
    stage.citadel.setEnergy(obeliskEnergy(snapshot.tasks));
    // a unit that joined or left changes who can stand at the war table
    regather();
    // a selected unit that has left (or is walking out) is no longer selected
    if (selection.current && !units.canSelect(selection.current)) selection.set(null, 'left');
  });
  // the track's events: a team message between two workers is a beam; a pause request or its end redraws the chips
  const stopTrack = track?.subscribe((_state, event) => {
    if (event.type === 'message.posted') {
      const m = event.message;
      if (m.channel === 'team' && m.from.kind === 'worker' && m.to.kind === 'worker') beams.add(m.id, m.from.workerId, m.to.workerId, clock.now());
    } else if (event.type === 'standup.upserted' || event.type === 'standup.removed') regather();
    else if (lastSnapshot) overlay.sync(lastSnapshot, pauseOptions());
  });
  // connect: the ClientStore sends its hello, and the fixture backend's snapshot answers it
  feed.tick(0);
  regather();

  // Clicking a unit on the map selects it.
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const onClick = (e: MouseEvent) => {
    const r = stage.renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, stage.camera);
    const id = units.pick(raycaster);
    if (id) select(id, 'map');
  };
  stage.renderer.domElement.addEventListener('click', onClick);

  let minute = -1;
  stage.onFrame((seconds, reduced) => {
    // the owner's clock, read when the minute turns
    const m = Math.floor(Date.now() / 60_000);
    if (pinned === null && m !== minute) {
      minute = m;
      showDaylight();
    }
    // the fixture timeline and any replies due (resyncs and their coverage are the ClientStore's)
    feed.tick(seconds * 1000);
    track?.tick(seconds * 1000);
    units.update(seconds, reduced);
    beams.update(seconds, reduced, (id) => (units.canSelect(id) ? units.anchor(id) : null));
    warTable.update(seconds, reduced);
    overlay.place((id) => units.anchor(id), (p) => stage.toScreen(p), units.selected, seconds);
    if (!tableCaption.hidden) {
      const p = stage.toScreen(warTable.anchor());
      // above the table, leaning right: clear of the obelisk's crystal just in front of it; higher still when the
      // selected unit stands at the table, so its speech bubble and the caption don't cover each other
      const lift = units.selected !== null && gathering.places.has(units.selected) ? 78 : 26;
      tableCaption.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-22%, -100%) translateY(-${lift}px)`;
    }
  });

  const afterFrame = new Set<() => void>();
  let disposed = false;
  const frame = () => {
    if (disposed) return;
    stage.render(clock.now(), motion.reduced);
    for (const fn of afterFrame) fn();
  };

  let hooks: NonNullable<Window['__icathos']> | null = null;
  if (opts.testHooks) {
    hooks = window.__icathos = {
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
      injectGap() {
        feed.injectGap();
        frame();
      },
      stats() {
        const info = stage.renderer.info.render;
        return { drawCalls: info.calls, triangles: info.triangles };
      },
      shown() {
        const snap = feed.state;
        return {
          units: (snap?.workers ?? []).map((u) => {
            const a = units.anchor(u.id);
            return { id: u.id, state: u.state, sceneDesk: units.sceneDesk(u.id), x: a?.x ?? NaN, z: a?.z ?? NaN };
          }),
          stations: stage.citadel.stations.map((s) => ({ id: s.id, state: s.state })),
          selected: selection.current,
          status: feed.status,
          beams: beams.live().map((b) => ({ from: b.from, to: b.to })),
          speaking: overlay.speaking(),
          pause: {
            shown: pauseShown,
            pausing: (track?.state.pausing ?? []).map((p) => p.workerId),
            paused: pauseShown ? (snap?.workers ?? []).filter((u) => u.state === 'paused').map((u) => u.id) : [],
          },
          standup: {
            inFeed: gathering.inFeed,
            id: gathering.standUp?.id ?? null,
            caption: tableCaption.hidden ? null : tableCaption.textContent,
            placed: [...gathering.places.keys()],
            atTable: units.atTable(),
            tableLit: warTable.running,
          },
        };
      },
      setHour(hour) {
        pinned = hour === null ? null : Math.min(24, Math.max(0, hour));
        minute = -1;
        showDaylight();
        frame();
      },
      daylight() {
        const d = daylightAt(hourNow);
        return { hour: hourNow, phase: d.phase, light: d.light, energy: stage.citadel.energy };
      },
      unitPoint(id) {
        const a = units.canSelect(id) ? units.anchor(id) : null;
        if (!a) return null;
        const p = stage.toScreen(a.setY(UNIT.height / 2));
        const r = stage.renderer.domElement.getBoundingClientRect();
        return { x: r.left + p.x, y: r.top + p.y };
      },
    };
  }

  let raf = 0;
  if (clock.manual) {
    frame();
  } else {
    const loop = () => {
      if (disposed) return;
      frame();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }

  return {
    element: root,
    selection,
    feed,
    motion,
    track,
    frame,
    onFrame(fn) {
      afterFrame.add(fn);
      return () => void afterFrame.delete(fn);
    },
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      afterFrame.clear();
      stopFeed();
      feed.dispose();
      stopTrack?.();
      track?.dispose();
      beams.dispose();
      stopMotionClass();
      motion.dispose();
      stopUnitSelection();
      selection.dispose();
      stage.renderer.domElement.removeEventListener('click', onClick);
      stage.dispose();
      root.remove();
      document.documentElement.classList.remove('ic-reduced-motion');
      if (hooks && window.__icathos === hooks) delete window.__icathos;
    },
  };
}
