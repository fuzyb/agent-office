// The units layer, run headless: stations show only what the feed says, and only where the unit stands.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFixtureFeed } from '../../scene/feed/fixture.js';
import { createFeedStore } from '../../scene/feed/store.js';
import { STATIONS } from '../../scene/layout.js';
import type { ShownState } from '../../scene/palette.js';
import type { StationVisual } from '../../scene/world/stations.js';
import { createUnitsLayer } from '../../scene/world/units.js';

/** Stand-in stations (the real ones need a canvas for their hologram texture); the layer only calls setState. */
function fakeStations() {
  const log: [string, ShownState | null][] = [];
  const stations = STATIONS.map((s) => {
    let state: ShownState | null = null;
    return {
      id: s.id,
      object: null as never,
      get state() {
        return state;
      },
      setState(next: ShownState | null) {
        state = next;
        log.push([s.id, next]);
      },
      update() {},
    } satisfies StationVisual;
  });
  return { stations, log, states: () => Object.fromEntries(stations.map((s) => [s.id, s.state])) };
}

function run(reduced: boolean) {
  const { stations, states } = fakeStations();
  const layer = createUnitsLayer(stations);
  const store = createFeedStore();
  const feed = createFixtureFeed();
  let opening = true;
  let now = 0;
  store.subscribe((s, c) => {
    if (s.snapshot && c.kind !== 'status') layer.sync(s.snapshot, now, opening);
  });
  store.receiveSnapshot(store.connect(), feed.snapshot());
  opening = false;
  const until = (ms: number) => {
    for (; now * 1000 < ms; now += 0.05) {
      for (const e of feed.due(now * 1000)) store.applyEvent(e);
      layer.update(now, reduced);
    }
  };
  return { layer, store, states, until };
}

// The map gives desks going round the obelisk from s1 (s1, s3, s4, s6, s5, s2), in feed order (workers sorted by
// id): Claude Chief s1, Codex Chief s3, Reviewer H s4, Galexii R1 s6, Designer s5. Builder 2 joins at 1 s and
// walks to s2; Reviewer K takes s5 after the Designer leaves. (The mockup's arrangement.)

test('on opening, each worker has a desk, and each station shows the state of the worker at it', () => {
  const { states, layer } = run(false);
  assert.deepEqual(
    ['fx1-chief', 'fx2-codex-chief', 'fx3-reviewer', 'fx4-galexii-r1', 'fx5-designer'].map((id) => layer.sceneDesk(id)),
    ['s1', 's3', 's4', 's6', 's5'],
  );
  assert.deepEqual(states(), { s1: 'working', s2: null, s3: 'needs-you', s4: 'working', s5: 'done', s6: null });
});

test("a worker that joins walks in and lights its station only once it gets there; its state is the feed's throughout", () => {
  const { states, until, layer, store } = run(false);
  until(1500);
  assert.equal(store.worker('fx6-builder')?.state, 'working');
  assert.equal(layer.sceneDesk('fx6-builder'), 's2');
  assert.equal(states().s2, null, 'still walking in');
  const walking = layer.anchor('fx6-builder')!;
  until(6000);
  assert.equal(states().s2, 'working');
  const there = layer.anchor('fx6-builder')!;
  assert.ok(Math.hypot(there.x - walking.x, there.z - walking.z) > 2, 'it walked');
});

test('state changes reach the station the moment the event arrives', () => {
  const { states, until } = run(false);
  until(7900);
  assert.equal(states().s4, 'working');
  until(8100);
  assert.equal(states().s4, 'needs-you');
  until(13_100);
  assert.equal(states().s3, 'working');
});

test('a worker that leaves darkens its station at once and walks out; a newcomer takes the free desk', () => {
  const { states, until, layer } = run(false);
  until(16_900);
  assert.equal(states().s5, 'done');
  until(17_100);
  assert.equal(states().s5, null);
  assert.ok(layer.ids().includes('fx5-designer'), 'still on the map, walking out');
  until(21_100);
  assert.equal(layer.sceneDesk('fx7-reviewer-k'), 's5', 'a newcomer takes the freed desk');
  until(26_000);
  assert.ok(!layer.ids().includes('fx5-designer'), 'gone');
  assert.equal(states().s5, 'working');
});

test('with reduced motion, arrivals are immediate and the same states show', () => {
  const { states, until } = run(true);
  until(1100);
  assert.equal(states().s2, 'working');
  until(22_500);
  assert.deepEqual(states(), { s1: 'working', s2: 'working', s3: 'working', s4: 'needs-you', s5: 'working', s6: null });
});

test('selection follows units, and a leaving unit cannot be selected', () => {
  const { until, layer } = run(false);
  layer.select('fx3-reviewer');
  assert.equal(layer.selected, 'fx3-reviewer');
  layer.select('nobody');
  assert.equal(layer.selected, null);
  layer.select('fx5-designer');
  until(17_100);
  assert.equal(layer.selected, null);
});

test("Stage 2 shows three states only: a paused worker's station stays idle, never grey", () => {
  const { states, store } = run(false);
  assert.equal(store.worker('fx4-galexii-r1')?.state, 'paused', 'the fixture reports R1 paused');
  assert.equal(states().s6, null);
  assert.ok(Object.values(states()).every((st) => st === null || ['working', 'needs-you', 'done'].includes(st)));
});
