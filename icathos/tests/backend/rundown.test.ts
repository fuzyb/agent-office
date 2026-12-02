// The morning rundown and evening wrap-up: windows in the owner's zone, each section from its
// source, and unknowns named instead of shown as zero or "none".

import test from 'node:test';
import assert from 'node:assert/strict';
import { composeRundown, rundownWindow } from '../../api/rundown.js';
import { emptyTrack } from '../../api/track.js';
import { ALL_FEEDS } from '../../server/fake-track.js';
import { createFixtureBackend, FIXTURE_NOW, FIXTURE_TIME_ZONE } from '../../server/fixtures.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

const fixtures = () => {
  const core = createFixtureBackend();
  const track = createFixtureTrackBackend(() => core.snapshot());
  return { core, track };
};

test('windows: morning from 18:00 the day before, evening from local midnight, in the owner zone (DST too)', () => {
  assert.deepEqual(rundownWindow('morning', FIXTURE_NOW, FIXTURE_TIME_ZONE), { from: '2026-11-30T23:00:00.000Z', to: '2026-12-01T17:30:00.000Z', timeZone: 'America/New_York' });
  assert.equal(rundownWindow('evening', FIXTURE_NOW, FIXTURE_TIME_ZONE).from, '2026-12-01T05:00:00.000Z');
  // The morning after clocks go forward (2026-03-08 in New York): 18:00 EST the day before.
  assert.equal(rundownWindow('morning', Date.parse('2026-03-08T13:00:00.000Z'), FIXTURE_TIME_ZONE).from, '2026-03-07T23:00:00.000Z');
  // In summer: 18:00 EDT.
  assert.equal(rundownWindow('morning', Date.parse('2026-07-01T12:00:00.000Z'), FIXTURE_TIME_ZONE).from, '2026-06-30T22:00:00.000Z');
  assert.equal(rundownWindow('evening', FIXTURE_NOW, FIXTURE_TIME_ZONE, Date.parse('2026-12-01T15:00:00.000Z')).from, '2026-12-01T15:00:00.000Z');
  assert.throws(() => rundownWindow('morning', FIXTURE_NOW, 'Not/AZone'), RangeError);
});

test('the fixture morning rundown: shipped overnight, in progress, blocked, needs you, usage left', () => {
  const { core, track } = fixtures();
  const r = composeRundown({ kind: 'morning', snapshot: core.snapshot(), track: track.trackSnapshot(), nowMs: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE });
  assert.equal(r.origin.kind, 'fixture');
  assert.deepEqual(r.shipped.map((s) => s.number), [101, 102], 'only inside the window');
  assert.deepEqual(r.inProgress.map((t) => [t.taskId, t.column, t.ownerName, t.progress && `${t.progress.done}/${t.progress.planned}`]), [
    ['fx-t1', 'in-progress', 'Claude Chief', '2/5'],
    ['fx-t2', 'in-progress', 'Builder 2', '3/5'],
    ['fx-t3', 'in-progress', 'Codex Chief', '4/5'],
    ['fx-t4', 'in-review', 'Reviewer H', '1/3'],
    ['fx-t5', 'in-review', 'Designer', '4/4'],
  ]);
  assert.deepEqual(r.needsYou, [{ workerId: 'fx-codex-chief', name: 'Codex Chief', text: 'Needs your OK on a package', since: '2026-12-01T17:18:00.000Z' }]);
  assert.deepEqual(r.blocked, [], 'the only blocker is on the owner, so it is under needs you');
  assert.deepEqual(r.usage.map((u) => [u.provider, u.window, u.status, u.leftPct]), [
    ['claude', 'session', 'fresh', 66], ['claude', 'weekly', 'fresh', 84],
    ['codex', 'session', 'unknown', null], ['codex', 'weekly', 'unknown', null],
  ]);
  assert.deepEqual(r.unknowns, [
    'Some merge times are approximate (the last update of the pull request).',
    'Codex session usage: not reported.',
    'Codex weekly usage: not reported.',
  ]);
});

test('missing feeds are named, never shown as "nothing shipped"; no progress is counted, not zero', () => {
  const { core } = fixtures();
  core.upsertTask({ id: 'fx-t7', title: 'No progress yet', district: 'icathos', column: 'in-progress', ownerWorkerId: null, progress: null, pr: null, checks: 'unknown', blockers: [{ kind: 'environment', text: 'Sandbox has no network', since: '2026-12-01T17:00:00.000Z', waitingOn: null }], updatedAt: '2026-12-01T17:00:00.000Z' });
  const noShipped = emptyTrack('e', '2026-12-01T17:00:00.000Z', { kind: 'live', label: 'live' }, { ...ALL_FEEDS, shipped: false });
  const r = composeRundown({ kind: 'evening', snapshot: core.snapshot(), track: noShipped, nowMs: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE });
  assert.deepEqual(r.shipped, []);
  assert.ok(r.unknowns.includes('What shipped: not in the feed yet.'));
  assert.ok(r.unknowns.includes('1 task has no progress reported.'));
  assert.deepEqual(r.blocked.map((b) => [b.taskId, b.text]), [['fx-t7', 'Sandbox has no network']]);
  assert.equal(r.origin.kind, 'fixture', 'the v1 fixture still labels the whole rundown');
  const v1only = composeRundown({ kind: 'morning', snapshot: core.snapshot(), track: null, nowMs: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE });
  assert.ok(v1only.unknowns.includes('What shipped: the Stage 3 feed is not available from this office.'));
});
