// The one app page's wiring (scene/connect.ts), on the real feed (the contract's ClientStore over its fixture
// backend) and the real selection seam, with a stand-in for the Panels desk's panels.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SyncStatus } from '../../api/client.js';
import type { ReadonlySnapshot } from '../../api/events.js';
import { connectPanels, type PanelsSeam, type SceneSeam } from '../../scene/connect.js';
import { createFeedSource, REPLY_DELAY_MS } from '../../scene/feed/source.js';
import { createSelection, requestSelection, SELECTION_EVENT } from '../../scene/selection.js';

function standIn() {
  const calls = {
    updates: [] as { state: ReadonlySnapshot | null; status: SyncStatus; storeStatus: SyncStatus }[],
    selected: [] as (string | null)[],
    refreshes: 0,
    reduced: [] as boolean[],
  };
  let store: { status: SyncStatus } | null = null;
  const panels: PanelsSeam = {
    update(state, status) {
      calls.updates.push({ state, status, storeStatus: store!.status });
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

function scene() {
  const target = new EventTarget();
  const feed = createFeedSource();
  const onPresent = (id: string) => Boolean(feed.store.state?.workers.some((w) => w.id === id));
  const selection = createSelection(target, onPresent);
  const frames: (() => void)[] = [];
  const motionListeners: ((r: boolean) => void)[] = [];
  const handle: SceneSeam = {
    feed,
    selection,
    motion: { reduced: false, onChange: (fn) => motionListeners.push(fn) },
    onFrame: (fn) => frames.push(fn),
  };
  return { target, feed, selection, handle, frame: () => frames.forEach((f) => f()), setReduced: (r: boolean) => motionListeners.forEach((f) => f(r)) };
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
