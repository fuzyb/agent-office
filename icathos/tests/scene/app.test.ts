// The one app page's wiring (scene/connect.ts), on the real feed (the contract's ClientStore over its fixture
// backend), the real selection seam and the real fixture track stream, with a stand-in for the Panels desk's panels;
// and the Stage 4 sources the app page gives the panels (scene/app.ts), on the real feed and the Backend's handlers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SyncStatus } from '../../api/client.js';
import type { ReadonlySnapshot } from '../../api/events.js';
import type { ReadonlyTrackSnapshot } from '../../api/track.js';
import { connectPanels, type PanelsSeam, type SceneSeam } from '../../scene/connect.js';
import { createFeedSource, REPLY_DELAY_MS } from '../../scene/feed/source.js';
import { createSelection, requestSelection, SELECTION_EVENT } from '../../scene/selection.js';
import { createFixtureTrack, type TrackSource } from '../../scene/track/source.js';

function standIn() {
  const calls = {
    updates: [] as { state: ReadonlySnapshot | null; status: SyncStatus; storeStatus: SyncStatus }[],
    selected: [] as (string | null)[],
    refreshes: 0,
    reduced: [] as boolean[],
    tracks: [] as { track: ReadonlyTrackSnapshot | null; status: SyncStatus }[],
  };
  let store: { status: SyncStatus } | null = null;
  const panels: PanelsSeam = {
    update(state, status) {
      calls.updates.push({ state, status, storeStatus: store!.status });
    },
    updateTrack(track, status) {
      calls.tracks.push({ track, status });
    },
    select(id) {
      calls.selected.push(id);
    },
    refresh() {
      calls.refreshes++;
    },
    setReducedMotion(r) {
      calls.reduced.push(r);
    },
  };
  return { calls, panels, watch: (s: { status: SyncStatus }) => (store = s) };
}

function scene(track: TrackSource | null = null) {
  const target = new EventTarget();
  const feed = createFeedSource();
  const onPresent = (id: string) => Boolean(feed.store.state?.workers.some((w) => w.id === id));
  const selection = createSelection(target, onPresent);
  const frames = new Set<() => void>();
  const motionListeners = new Set<(r: boolean) => void>();
  const handle: SceneSeam = {
    feed,
    selection,
    motion: {
      reduced: false,
      onChange: (fn) => {
        motionListeners.add(fn);
        return () => void motionListeners.delete(fn);
      },
      dispose: () => motionListeners.clear(),
    },
    onFrame: (fn) => {
      frames.add(fn);
      return () => void frames.delete(fn);
    },
    track,
  };
  return {
    target,
    feed,
    selection,
    handle,
    frame: () => frames.forEach((f) => f()),
    setReduced: (r: boolean) => motionListeners.forEach((f) => f(r)),
    hooks: () => ({ frames: frames.size, motion: motionListeners.size }),
  };
}

test('the panels read the same ClientStore as the map, from the state at mount on, and never hear a status it did not give', () => {
  const s = scene();
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0); // the scene connects before the panels mount
  connectPanels(s.target, s.handle, p.panels);
  assert.equal(p.calls.updates[0].status, 'live');
  assert.equal(p.calls.updates[0].state, s.feed.store.state, 'the store\'s own (frozen) state object, not a copy');
  s.feed.tick(1000); // the Designer is sent home
  const last = p.calls.updates.at(-1)!;
  assert.equal(last.state, s.feed.store.state);
  assert.ok(!last.state!.workers.some((w) => w.id === 'fx-designer'));
  // a gap: the store resyncs, and the panels are told so; they hear live again only when the store is
  s.feed.injectGap();
  assert.equal(p.calls.updates.at(-1)!.status, 'resyncing');
  s.feed.tick(1000 + REPLY_DELAY_MS * 4);
  s.feed.tick(9000);
  assert.equal(s.feed.store.status, 'live');
  assert.equal(p.calls.updates.at(-1)!.status, 'live');
  for (const u of p.calls.updates) assert.equal(u.status, u.storeStatus, 'every status the panels got is the store\'s at that moment');
});

test('a unit clicked on the map reaches the panels through the icathos:selection event', () => {
  const s = scene();
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  connectPanels(s.target, s.handle, p.panels);
  assert.deepEqual(p.calls.selected, [null]);
  let events = 0;
  s.target.addEventListener(SELECTION_EVENT, () => events++);
  s.selection.set('fx-builder', 'map'); // what a click on the unit does (mount.ts)
  assert.equal(events, 1);
  assert.deepEqual(p.calls.selected, [null, 'fx-builder']);
  s.selection.set(null, 'left');
  assert.deepEqual(p.calls.selected, [null, 'fx-builder', null]);
});

test('a unit picked in a panel comes back as a select-request the map honours only for a unit on the map', () => {
  const s = scene();
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  connectPanels(s.target, s.handle, p.panels);
  requestSelection(s.target, 'fx-chief'); // the panels' onSelectWorker (app.ts)
  assert.equal(s.selection.current, 'fx-chief');
  assert.equal(p.calls.selected.at(-1), 'fx-chief');
  requestSelection(s.target, 'nobody');
  assert.equal(s.selection.current, 'fx-chief', 'an unknown unit changes nothing');
  requestSelection(s.target, null);
  assert.equal(p.calls.selected.at(-1), null);
});

test("the panels age readings by the feed's clock, refreshed once per feed second, not every frame", () => {
  const s = scene();
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  connectPanels(s.target, s.handle, p.panels);
  s.frame();
  s.feed.tick(400);
  s.frame();
  s.frame();
  assert.equal(p.calls.refreshes, 0);
  s.feed.tick(1100);
  s.frame();
  s.frame();
  assert.equal(p.calls.refreshes, 1);
  s.feed.tick(3500);
  s.frame();
  assert.equal(p.calls.refreshes, 2);
});

test("the panels follow the scene's reduced motion", () => {
  const s = scene();
  const p = standIn();
  p.watch(s.feed.store);
  connectPanels(s.target, s.handle, p.panels);
  s.setReduced(true);
  assert.deepEqual(p.calls.reduced, [false, true]);
});

test('disconnect: nothing of the scene reaches the old panels afterwards (feed, selection, clock, motion), and twice is safe', () => {
  const s = scene();
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  const disconnect = connectPanels(s.target, s.handle, p.panels);
  const before = { updates: p.calls.updates.length, selected: p.calls.selected.length, refreshes: p.calls.refreshes, reduced: p.calls.reduced.length };
  disconnect();
  assert.deepEqual(s.hooks(), { frames: 0, motion: 0 }, 'its frame hook and motion listener are gone');
  // everything the reviewer's probe did to the retained scene, and more
  s.feed.tick(1000);
  s.feed.tick(9000);
  s.feed.injectGap();
  s.feed.tick(12_000);
  s.selection.set('fx-chief', 'map');
  requestSelection(s.target, 'fx-builder');
  s.frame();
  s.setReduced(true);
  assert.deepEqual(
    { updates: p.calls.updates.length, selected: p.calls.selected.length, refreshes: p.calls.refreshes, reduced: p.calls.reduced.length },
    before,
    'no update, selection, refresh or motion change after disconnect',
  );
  assert.doesNotThrow(() => disconnect());
});

test('disconnect, then connect new panels: only the new ones hear the scene', () => {
  const s = scene();
  const old = standIn();
  old.watch(s.feed.store);
  s.feed.tick(0);
  connectPanels(s.target, s.handle, old.panels)();
  const oldCount = old.calls.updates.length + old.calls.selected.length;
  const fresh = standIn();
  fresh.watch(s.feed.store);
  connectPanels(s.target, s.handle, fresh.panels);
  s.feed.tick(1000);
  s.selection.set('fx-chief', 'map');
  assert.equal(old.calls.updates.length + old.calls.selected.length, oldCount);
  assert.equal(fresh.calls.updates.at(-1)!.state, s.feed.store.state);
  assert.equal(fresh.calls.selected.at(-1), 'fx-chief');
});

test('the panels read the same track stream the map draws: at mount, on every track event, with the feed\'s status', () => {
  const track = createFixtureTrack();
  const s = scene(track);
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  connectPanels(s.target, s.handle, p.panels);
  assert.equal(p.calls.tracks[0].track, track.state, 'the track stream\'s own state object, at mount');
  assert.equal(p.calls.tracks[0].status, s.feed.status);
  const before = track.state.messages.length;
  track.tick(30_000); // the fixture timeline posts its team messages and runs its stand-up
  assert.ok(track.state.messages.length > before, 'the fixture track posted team messages');
  assert.equal(p.calls.tracks.at(-1)!.track, track.state, 'the panels have the latest track state');
  assert.ok(p.calls.tracks.at(-1)!.track!.messages.some((m) => m.channel === 'team'), 'the team messages the map draws as beams reach the team channel');
  // a gap in the feed: the track stream is handed over again with the feed's not-live status
  s.feed.injectGap();
  assert.equal(p.calls.tracks.at(-1)!.status, 'resyncing');
});

test('no track stream (a live office without one yet, or ?track=none): the panels get null, as the map shows nothing of it', () => {
  const s = scene(null);
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  connectPanels(s.target, s.handle, p.panels);
  assert.ok(p.calls.tracks.length >= 1);
  assert.ok(p.calls.tracks.every((t) => t.track === null));
});

test('disconnect stops the track hand-over too', () => {
  const track = createFixtureTrack();
  const s = scene(track);
  const p = standIn();
  p.watch(s.feed.store);
  s.feed.tick(0);
  const disconnect = connectPanels(s.target, s.handle, p.panels);
  const n = p.calls.tracks.length;
  disconnect();
  track.tick(30_000);
  s.feed.tick(1000);
  assert.equal(p.calls.tracks.length, n, 'no track state after disconnect');
});


test('a Sites connection updates the existing panels and stops its source exactly once on disposal', async () => {
  const { connectSitesSource, createSitesSource } = await import('../../scene/sites-source.js');
  const { FIXTURE_GALEXII } = await import('../../sites/fixture.js');
  const { publicStatus } = await import('../../sites/public-status.js');
  const { GALEXII } = await import('../../sites/recipes/galexii.js');
  const s = scene(), p = standIn(); p.watch(s.feed.store); s.feed.tick(0);
  let reads = 0, canceled = 0;
  const source = createSitesSource(async () => { reads++; return { status: 200, text: async () => JSON.stringify({ sites: [publicStatus(FIXTURE_GALEXII, GALEXII)] }) }; }, () => () => { canceled++; });
  const stop = connectSitesSource(source, () => p.panels.update(s.feed.state, s.feed.status));
  await new Promise(setImmediate);
  assert.equal(reads, 1); assert.equal(p.calls.updates.length, 1); assert.equal(source.state()?.[0].origin.kind, 'live');
  stop(); stop(); await source.refresh();
  assert.equal(reads, 1); assert.equal(p.calls.updates.length, 1); assert.equal(canceled, 1); assert.equal(source.state(), null);
});
