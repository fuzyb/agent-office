// Stand-ups in the track contract (track v2): real gatherings only. A stand-up exists only when a
// source reports one (the office's meeting room is the only one today); with the feed not wired the
// scene draws none, and nothing here makes one up from a clock.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyTrackEvent, emptyTrack, STANDUP_KEEP, standUpOf, standUpProblem, standUpsNow, TRACK_VERSION,
  type ReadonlyTrackSnapshot, type StandUp, type TrackEnvelope, type TrackEvent, type TrackFeeds,
} from '../../api/track.js';
import { ALL_FEEDS } from '../../server/fake-track.js';
import { FIXTURE_ORIGIN } from '../../server/fake-adapter.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

const T0 = '2026-12-01T17:00:00.000Z';
const env = (seq: number, event: TrackEvent): TrackEnvelope => ({ epoch: 'e1', seq, at: T0, event });
const su = (p: Partial<StandUp> = {}): StandUp => ({
  id: 's1', district: 'icathos', title: 'Stand-up', kind: 'lead', status: 'running',
  seats: [{ workerId: 'w1', name: 'Chief', part: 'Lead' }, { workerId: 'w2', name: 'Builder', part: 'Builder' }],
  round: 1, rounds: 2, startedAt: '2026-12-01T16:50:00.000Z', endedAt: null, source: 'office', ...p,
});
function fold(feeds: TrackFeeds, events: TrackEvent[]): ReadonlyTrackSnapshot {
  let s = emptyTrack('e1', T0, FIXTURE_ORIGIN, feeds);
  events.forEach((e, i) => { s = applyTrackEvent(s, env(i + 1, e)); });
  return s;
}

test('track v2: an empty snapshot carries no stand-ups; begun, changed, ended and removed fold as reported', () => {
  assert.equal(TRACK_VERSION, 2);
  assert.deepEqual(emptyTrack('e1', T0, FIXTURE_ORIGIN, ALL_FEEDS).standUps, []);
  let s = fold(ALL_FEEDS, [{ type: 'standup.upserted', standUp: su() }]);
  assert.deepEqual(s.standUps.map((x) => [x.id, x.status, x.round]), [['s1', 'running', 1]]);
  s = applyTrackEvent(s, env(2, { type: 'standup.upserted', standUp: su({ round: 2 }) }));
  assert.deepEqual(s.standUps.map((x) => x.round), [2], 'same id: replaced, not added');
  s = applyTrackEvent(s, env(3, { type: 'standup.upserted', standUp: su({ round: 2, status: 'done', endedAt: '2026-12-01T17:05:00.000Z' }) }));
  assert.equal(s.standUps[0].status, 'done');
  s = applyTrackEvent(s, env(4, { type: 'standup.removed', standUpId: 's1' }));
  assert.deepEqual(s.standUps, []);
  assert.ok(Object.isFrozen(s.standUps));
});

test('only true records: refused when running with an end, finished without one, empty, ending before it starts, or off its rounds', () => {
  const bad: [Partial<StandUp>, RegExp][] = [
    [{ seats: [] }, /no seats/],
    [{ endedAt: '2026-12-01T17:10:00.000Z' }, /running, but it has an end time/],
    [{ status: 'done' }, /done, but it has no end time/],
    [{ status: 'stopped' }, /stopped, but it has no end time/],
    [{ status: 'done', endedAt: '2026-12-01T16:00:00.000Z' }, /ends before it starts/],
    [{ round: null }, /known together/],
    [{ round: 3, rounds: 2 }, /round outside/],
    [{ round: 0 }, /round outside/],
  ];
  for (const [p, why] of bad) {
    assert.match(standUpProblem(su(p)) ?? '', why, JSON.stringify(p));
    assert.throws(() => fold(ALL_FEEDS, [{ type: 'standup.upserted', standUp: su(p) }]), why);
  }
  assert.equal(standUpProblem(su({ round: null, rounds: null })), null, 'a source that does not count rounds');
});

test('not in the feed: the scene gets "not-in-feed" and draws no gathering, even if a record slipped in', () => {
  const noFeed = { ...ALL_FEEDS, standups: false };
  const { standups: _drop, ...v1Feeds } = ALL_FEEDS; // feeds written for track v1: no key at all
  for (const feeds of [noFeed, v1Feeds]) {
    const s = fold(feeds, [{ type: 'standup.upserted', standUp: su() }]);
    assert.deepEqual(standUpsNow(s), { kind: 'not-in-feed' });
    assert.equal(standUpOf(s, 'w1'), null);
  }
});

test('the war table: the running stand-ups now (per district), and the one a unit sits at', () => {
  const s = fold(ALL_FEEDS, [
    { type: 'standup.upserted', standUp: su() },
    { type: 'standup.upserted', standUp: su({ id: 's0', status: 'done', startedAt: '2026-12-01T15:00:00.000Z', endedAt: '2026-12-01T15:30:00.000Z', seats: [{ workerId: 'w3', name: 'Old', part: 'x' }] }) },
    { type: 'standup.upserted', standUp: su({ id: 'g1', district: 'galexii', seats: [{ workerId: 'g', name: 'G', part: 'Lead' }] }) },
  ]);
  const now = standUpsNow(s);
  assert.equal(now.kind, 'known');
  assert.deepEqual(now.kind === 'known' && now.running.map((x) => x.id).sort(), ['g1', 's1'], 'finished ones are not at the table');
  const here = standUpsNow(s, 'icathos');
  assert.deepEqual(here.kind === 'known' && here.running.map((x) => x.id), ['s1']);
  assert.equal(standUpOf(s, 'w2')?.id, 's1');
  assert.equal(standUpOf(s, 'w3'), null, 'its stand-up is over');
  assert.equal(standUpOf(s, 'nobody'), null);
  assert.deepEqual(s.standUps.map((x) => x.id), ['s0', 'g1', 's1'], 'oldest start first, then by id');
});

test(`at most STANDUP_KEEP (${STANDUP_KEEP}) kept: the oldest finished ones go, a running one never does`, () => {
  const events: TrackEvent[] = [{ type: 'standup.upserted', standUp: su({ id: 'live', startedAt: '2026-11-01T00:00:00.000Z' }) }];
  for (let i = 0; i < STANDUP_KEEP + 5; i++) {
    const start = new Date(Date.parse('2026-11-02T00:00:00.000Z') + i * 60_000).toISOString();
    events.push({ type: 'standup.upserted', standUp: su({ id: `done-${String(i).padStart(3, '0')}`, status: 'done', startedAt: start, endedAt: start }) });
  }
  const s = fold(ALL_FEEDS, events);
  assert.equal(s.standUps.length, STANDUP_KEEP);
  assert.equal(s.standUps[0].id, 'live', 'the oldest, but running: kept');
  assert.equal(s.standUps[1].id, 'done-006', 'the six oldest finished ones went');
});

test('fixtures: one finished and one running stand-up at the Icathos war table, labelled as fixture', () => {
  const s = createFixtureTrackBackend().trackSnapshot();
  assert.equal(s.feeds.standups, true);
  assert.deepEqual(s.standUps.map((x) => [x.id, x.status]), [['fx-su-1', 'done'], ['fx-su-2', 'running']]);
  assert.ok(s.standUps.every((x) => x.source === 'fixture' && standUpProblem(x) === null));
  const now = standUpsNow(s, 'icathos');
  assert.deepEqual(now.kind === 'known' && now.running.map((x) => x.seats.map((seat) => seat.workerId)), [['fx-chief', 'fx-builder', 'fx-designer']]);
});

test('nothing in the contract makes a stand-up from a clock or a schedule', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const f of ['api/track.ts', 'server/fake-track.ts', 'server/track-fixtures.ts']) {
    const src = readFileSync(join(root, f), 'utf8');
    for (const banned of ['setInterval(', 'setTimeout(', 'Date.now(']) {
      assert.equal(src.includes(banned), false, `${f} mentions ${banned}`);
    }
  }
  // The fake emits a stand-up only from the one driver that is handed a reported record.
  const fake = readFileSync(join(root, 'server/fake-track.ts'), 'utf8');
  assert.equal(fake.match(/'standup\.upserted'/g)?.length, 1);
  assert.match(fake, /putStandUp\(s: DeepReadonly<StandUp>\): number \{\s*return this\.emit\(\{ type: 'standup\.upserted', standUp: s as StandUp \}\);/);
});
