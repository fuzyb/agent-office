// Stand-ups at the war table, the pure parts and the units layer, headless: who gathers comes only from the track
// stream's stand-up records (the contract's standUpsNow); units walk there and back to their own desks; their desks
// go dark while they're away; reduced motion puts them there at once; and the table fits the map honestly.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { applyTrackEvent, emptyTrack, type ReadonlyTrackSnapshot, type StandUp, type TrackEvent, type TrackFeeds } from '../../api/track.js';
import { createFeedSource } from '../../scene/feed/source.js';
import { GATE, OBELISK, PILLARS, STATIONS, TABLE_SEATS, WAR_TABLE, solids } from '../../scene/layout.js';
import type { ShownState } from '../../scene/palette.js';
import { findPath, walkable } from '../../scene/paths.js';
import { NOT_IN_FEED, NO_GATHERING, caption, gatheringOf } from '../../scene/standups.js';
import type { StationVisual } from '../../scene/world/stations.js';
import { createUnitsLayer } from '../../scene/world/units.js';

const FEEDS: TrackFeeds = { districts: false, milestones: false, chat: false, team: false, replies: false, media: false, shipped: false, progress: false, standups: true };
const T0 = '2026-12-01T14:00:00.000Z';

function su(p: Partial<StandUp> = {}): StandUp {
  return {
    id: 'su-1',
    district: 'icathos',
    title: 'Morning stand-up',
    kind: 'lead',
    status: 'running',
    seats: [
      { workerId: 'a', name: 'A', part: 'Lead' },
      { workerId: 'b', name: 'B', part: 'Builder' },
    ],
    round: 1,
    rounds: 2,
    startedAt: T0,
    endedAt: null,
    source: 'fixture',
    ...p,
  };
}

function track(events: TrackEvent[], feeds: TrackFeeds = FEEDS): ReadonlyTrackSnapshot {
  let s = emptyTrack('e', T0, { kind: 'fixture', label: 'FIXTURE' }, feeds);
  events.forEach((event, n) => (s = applyTrackEvent(s, { epoch: 'e', seq: n + 1, at: T0, event })));
  return s;
}

const up = (s: StandUp): TrackEvent => ({ type: 'standup.upserted', standUp: s });
const onMap = (...ids: string[]) => new Set(ids);

test('not in the feed: no track stream, standups off, or a track-v1 feed with no key; never a gathering, even with a record', () => {
  assert.deepEqual(gatheringOf(null, onMap('a', 'b')), NO_GATHERING);
  const off = track([up(su())], { ...FEEDS, standups: false });
  assert.equal(gatheringOf(off, onMap('a', 'b')).places.size, 0);
  const { standups: _drop, ...v1 } = FEEDS;
  const v1Feeds = track([up(su())], v1 as TrackFeeds);
  assert.deepEqual(gatheringOf(v1Feeds, onMap('a', 'b')), NO_GATHERING);
  assert.equal(caption(NO_GATHERING), NOT_IN_FEED);
});

test('a running stand-up seats its people head first; one that is done, removed or absent seats nobody', () => {
  const running = gatheringOf(track([up(su())]), onMap('a', 'b', 'c'));
  assert.equal(running.inFeed, true);
  assert.equal(running.standUp?.id, 'su-1');
  assert.deepEqual([...running.places], [['a', 0], ['b', 1]]);
  assert.equal(caption(running), 'War table: Morning stand-up · round 1 of 2');

  const done = gatheringOf(track([up(su()), up(su({ status: 'done', endedAt: '2026-12-01T14:10:00.000Z' }))]), onMap('a', 'b'));
  assert.deepEqual([done.inFeed, done.standUp, done.places.size, caption(done)], [true, null, 0, null]);
  const removed = gatheringOf(track([up(su()), { type: 'standup.removed', standUpId: 'su-1' }]), onMap('a', 'b'));
  assert.equal(removed.places.size, 0);
  assert.equal(gatheringOf(track([]), onMap('a')).places.size, 0, 'in the feed, but no stand-up: nobody');
});

test('a seat whose worker is not on the map stays empty (never someone else); seats beyond the table stay at their desks', () => {
  const g = gatheringOf(track([up(su({ seats: [{ workerId: 'gone', name: 'Gone', part: 'Lead' }, { workerId: 'b', name: 'B', part: 'Builder' }, { workerId: null, name: null, part: 'Skeptic' }] }))]), onMap('b'));
  assert.deepEqual([...g.places], [['b', 1]], 'B keeps place 1; place 0 (the head, not on the map) stays empty');
  const many = Array.from({ length: 9 }, (_, n) => ({ workerId: `w${n}`, name: `W${n}`, part: 'Seat' }));
  const big = gatheringOf(track([up(su({ seats: many }))]), new Set(many.map((s) => s.workerId)));
  assert.equal(big.places.size, TABLE_SEATS.length, 'only as many as the table has places');
  assert.equal(big.places.get('w8'), undefined);
});

test('two running at once: the earliest gathers at the one table, and the caption says one more is running', () => {
  const g = gatheringOf(
    track([up(su({ id: 'late', startedAt: '2026-12-01T14:05:00.000Z', seats: [{ workerId: 'c', name: 'C', part: 'Lead' }] })), up(su({ id: 'early' }))]),
    onMap('a', 'b', 'c'),
  );
  assert.equal(g.standUp?.id, 'early');
  assert.deepEqual([...g.places.keys()], ['a', 'b']);
  assert.equal(caption(g), 'War table: Morning stand-up · round 1 of 2 · 1 more running elsewhere');
});

test('the war table fits: it overlaps nothing, its places are walkable and reachable, every desk still is, and no pillar hides it', () => {
  const others = solids().filter((s) => s !== WAR_TABLE);
  const overlaps = (a: typeof WAR_TABLE, b: typeof WAR_TABLE) => a.i < b.i + b.w && a.i + a.w > b.i && a.j < b.j + b.d && a.j + a.d > b.j;
  assert.ok(solids().includes(WAR_TABLE), 'units walk round it');
  assert.ok(!others.some((s) => overlaps(WAR_TABLE, s)), 'it overlaps no pillar, desk, wall or rubble');
  const centre = [WAR_TABLE.i + WAR_TABLE.w / 2, WAR_TABLE.j + WAR_TABLE.d / 2] as const;
  assert.ok(Math.hypot(centre[0] - OBELISK.i, centre[1] - OBELISK.j) > 2.4, 'clear of the obelisk');
  for (const seat of TABLE_SEATS) {
    assert.ok(walkable(seat[0], seat[1]), `place ${seat} is walkable`);
    const route = findPath([GATE[0], GATE[1]], [seat[0], seat[1]]);
    const end = route[route.length - 1];
    assert.ok(Math.hypot(end[0] - seat[0], end[1] - seat[1]) < 0.01, `place ${seat} is reached from the gate`);
  }
  for (const st of STATIONS) {
    const route = findPath([GATE[0], GATE[1]], st.stand);
    const end = route[route.length - 1];
    assert.ok(Math.hypot(end[0] - st.stand[0], end[1] - st.stand[1]) < 0.6, `${st.id} is still reached`);
  }
  // in the iso view (camera from +i, +j) a pillar in front of it, close across, and tall enough to reach it on screen
  // (its height in tiles, about h / 34, against how far in front it stands) would hide it
  const hidden = PILLARS.filter((p) => {
    const ahead = p.i + p.w / 2 + p.j + p.d / 2 - (centre[0] + centre[1]);
    return ahead > 0 && Math.abs(p.i - p.j - (centre[0] - centre[1])) < 1.1 && ahead < (p.h / 34) * 1.6;
  });
  assert.deepEqual(hidden, [], 'no pillar stands in front of it');
});

/** Stand-in stations (the real ones need a canvas); the layer only calls setState. */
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

function world(reduced: boolean) {
  const { stations, states } = fakeStations();
  const layer = createUnitsLayer(stations);
  const feed = createFeedSource();
  let now = 0;
  feed.subscribe((snap, _status, kind) => {
    if (snap && kind !== 'status') layer.sync(snap, now, kind === 'snapshot');
  });
  feed.tick(0);
  const step = (seconds: number) => {
    const until = now + seconds;
    for (; now < until; now += 0.05) layer.update(now, reduced);
    layer.update(now, reduced);
  };
  const pos = (id: string) => {
    const a = layer.anchor(id)!;
    return [a.x, a.z] as const;
  };
  return { layer, states, step, pos, now: () => now };
}

test('units walk to their places at the war table, their desks go dark while they are away, and they walk back to the same desks', () => {
  const w = world(false);
  w.step(1);
  const ids = ['fx-chief', 'fx-builder'];
  const desks = new Map(ids.map((id) => [id, { desk: w.layer.sceneDesk(id), at: w.pos(id) }]));
  const litBefore = w.states();
  for (const id of ids) assert.notEqual(desks.get(id)!.desk, null, `${id} has a desk`);

  w.layer.gather(new Map([['fx-chief', 0], ['fx-builder', 1]]), w.now());
  assert.deepEqual(w.layer.atTable(), [], 'they walk; nobody is there yet');
  w.step(10);
  assert.deepEqual(w.layer.atTable(), ids);
  ids.forEach((id, n) => assert.ok(Math.hypot(w.pos(id)[0] - TABLE_SEATS[n][0], w.pos(id)[1] - TABLE_SEATS[n][1]) < 1e-6, `${id} at place ${n}`));
  for (const id of ids) {
    assert.equal(w.layer.sceneDesk(id), desks.get(id)!.desk, 'it keeps its desk');
    assert.equal(w.states()[desks.get(id)!.desk!], null, 'its desk is dark while it is away');
  }

  w.layer.gather(new Map(), w.now());
  assert.deepEqual(w.layer.atTable(), []);
  w.step(10);
  for (const id of ids) {
    const back = w.pos(id);
    const was = desks.get(id)!.at;
    assert.ok(Math.hypot(back[0] - was[0], back[1] - was[1]) < 1e-6, `${id} is back at its own desk`);
  }
  assert.deepEqual(w.states(), litBefore, 'the desks show their units again');
});

test('reduced motion: at the table at once, and back at once', () => {
  const w = world(true);
  w.step(1);
  const at = w.pos('fx-chief');
  w.layer.gather(new Map([['fx-chief', 0]]), w.now());
  w.step(0.05);
  assert.deepEqual(w.layer.atTable(), ['fx-chief']);
  w.layer.gather(new Map(), w.now());
  w.step(0.05);
  assert.ok(Math.hypot(w.pos('fx-chief')[0] - at[0], w.pos('fx-chief')[1] - at[1]) < 1e-6);
});

test('nothing here keeps time of its own: no timers or clock reads make or end a stand-up', () => {
  for (const file of ['../../scene/standups.ts', '../../scene/world/war-table.ts']) {
    const src = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    for (const banned of ['setTimeout(', 'setInterval(', 'Date.now(', 'new Date(']) assert.ok(!src.includes(banned), `${file}: ${banned}`);
  }
});
