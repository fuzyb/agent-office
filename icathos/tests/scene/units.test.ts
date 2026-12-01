// The units layer, run headless on the contract's feed (ClientStore over its fixture backend; #21 merged locally on
// this work-in-progress branch): stations show only what the feed says, and only where the unit stands.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFeedSource } from '../../scene/feed/source.js';
import { STATIONS } from '../../scene/layout.js';
import type { ShownState } from '../../scene/palette.js';
import type { StationVisual } from '../../scene/world/stations.js';
import { createUnitsLayer } from '../../scene/world/units.js';

/** Stand-in stations (the real ones need a canvas for their hologram texture); the layer only calls setState. */
function fakeStations() {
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
      },
      update() {},
    } satisfies StationVisual;
  });
  return { stations, states: () => Object.fromEntries(stations.map((s) => [s.id, s.state])) };
}

function run(reduced: boolean) {
  const { stations, states } = fakeStations();
  const layer = createUnitsLayer(stations);
  const feed = createFeedSource();
  let now = 0;
  feed.subscribe((snap, _status, kind) => {
    if (snap && kind !== 'status') layer.sync(snap, now, kind === 'snapshot');
  });
  feed.tick(0);
  const until = (ms: number) => {
    for (; now * 1000 < ms; now += 0.05) {
      feed.tick(now * 1000);
      layer.update(now, reduced);
    }
  };
  return { layer, feed, states, until };
}

// The contract's fixture workers, sorted by id, take desks round the obelisk from s1 (s1, s3, s4, s6, s5, s2):
// Builder 2 s1, Claude Chief s3, Codex Chief s4, Designer s6, Galexii R1 s5 (reported paused), Reviewer H s2.
// The timeline sends the Designer home at 1 s and hires Reviewer K at 4 s, who takes the freed desk.

test('on opening, each worker has a desk and each station shows the state of the worker at it', () => {
  const { states, layer } = run(false);
  assert.deepEqual(
    ['fx-builder', 'fx-chief', 'fx-codex-chief', 'fx-designer', 'fx-paused', 'fx-reviewer'].map((id) => layer.sceneDesk(id)),
    ['s1', 's3', 's4', 's6', 's5', 's2'],
  );
  assert.deepEqual(states(), { s1: 'working', s2: 'working', s3: 'working', s4: 'needs-you', s5: null, s6: 'done' });
});

test("a worker sent home darkens its desk at once and walks out; a newcomer walks in to the freed desk", () => {
  const { states, until, layer, feed } = run(false);
  until(1100);
  assert.equal(states().s6, null);
  assert.ok(layer.ids().includes('fx-designer'), 'walking out');
  assert.equal(feed.store.state?.workers.some((w) => w.id === 'fx-designer'), false);
  until(4100);
  assert.equal(layer.sceneDesk('fx-reviewer-k'), 's6');
  assert.equal(states().s6, null, 'still walking in');
  until(9000);
  assert.equal(states().s6, 'working');
  assert.ok(!layer.ids().includes('fx-designer'), 'gone');
});

test('state reports reach the station the moment they arrive', () => {
  const { states, until } = run(false);
  until(7900);
  assert.equal(states().s2, 'working');
  until(8100);
  assert.equal(states().s2, 'needs-you');
  until(13_100);
  assert.equal(states().s4, 'working');
  until(26_100);
  assert.equal(states().s1, 'done');
});

test('with reduced motion, arrivals are immediate and the same states show', () => {
  const { states, until } = run(true);
  until(4100);
  assert.equal(states().s6, 'working');
});

test("Stage 2 shows three states only: a paused worker's station stays idle, never grey", () => {
  const { states, feed } = run(false);
  assert.equal(feed.store.state?.workers.find((w) => w.id === 'fx-paused')?.state, 'paused');
  assert.equal(states().s5, null);
  assert.ok(Object.values(states()).every((st) => st === null || ['working', 'needs-you', 'done'].includes(st)));
});

test('selection follows units, and a leaving unit cannot be selected', () => {
  const { until, layer } = run(false);
  layer.select('fx-reviewer');
  assert.equal(layer.selected, 'fx-reviewer');
  layer.select('fx-designer');
  until(1100);
  assert.equal(layer.selected, null);
});
