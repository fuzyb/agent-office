// The units layer, run headless: stations show only what the feed says, and only where the unit stands.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FeedEvent } from '../../scene/feed/contract.js';
import { createFixtureFeed } from '../../scene/feed/fixture.js';
import { createFeedStore } from '../../scene/feed/store.js';
import { STATIONS } from '../../scene/layout.js';
import { shownState, type ShownState } from '../../scene/palette.js';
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
  store.subscribe((s) => layer.sync(s.snapshot!, now, opening));
  store.applySnapshot(feed.snapshot());
  opening = false;
  const until = (ms: number) => {
    for (; now * 1000 < ms; now += 0.05) {
      for (const e of feed.due(now * 1000)) store.applyEvent(e as FeedEvent);
      layer.update(now, reduced);
    }
  };
  return { layer, store, states, until };
}

test('on opening, each station shows the state of the unit at it, straight from the snapshot', () => {
  const { states, store } = run(false);
  const snap = store.state.snapshot!;
  const expected: Record<string, ShownState | null> = { s1: null, s2: null, s3: null, s4: null, s5: null, s6: null };
  for (const u of snap.units) if (u.station) expected[u.station] = shownState(u.state);
  assert.deepEqual(states(), expected);
  assert.equal(states().s2, null, "Builder 2 has not joined yet, so its station is idle");
});

test('a unit that joins lights its station only once it gets there; its state is the feed\'s throughout', () => {
  const { states, until, layer, store } = run(false);
  until(1500);
  assert.equal(store.unit('b2')?.state, 'working');
  assert.equal(states().s2, null, 'still walking in');
  const walking = layer.anchor('b2')!;
  until(6000);
  assert.equal(states().s2, 'working');
  const there = layer.anchor('b2')!;
  assert.ok(Math.hypot(there.x - walking.x, there.z - walking.z) > 1, 'it walked');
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

test('a unit that leaves darkens its station at once and walks out', () => {
  const { states, until, layer } = run(false);
  until(16_900);
  assert.equal(states().s5, 'done');
  until(17_100);
  assert.equal(states().s5, null);
  assert.ok(layer.ids().includes('ds'), 'still on the map, walking out');
  until(21_000);
  assert.ok(!layer.ids().includes('ds'), 'gone');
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
  layer.select('rh');
  assert.equal(layer.selected, 'rh');
  layer.select('nobody');
  assert.equal(layer.selected, null);
  layer.select('ds');
  until(17_100);
  assert.equal(layer.selected, null);
});

test("Stage 2 shows three states only: a paused unit's station stays idle, never grey", () => {
  const { states, store } = run(false);
  const r1 = store.state.snapshot!.units.find((u) => u.id === 'r1')!;
  assert.equal(r1.state, 'paused', 'the fixture reports R1 paused');
  assert.equal(states().s6, null);
  assert.ok(Object.values(states()).every((s) => s === null || ['working', 'needs-you', 'done'].includes(s)));
});
