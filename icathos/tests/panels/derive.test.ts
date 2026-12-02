// Districts and the Approvals count are counts of things in the snapshot, nothing more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadonlySnapshot as Snapshot } from '../../api/events.js';
import type { Task, Worker, WorkerState } from '../../api/model.js';
import { approvalItems, districtViews } from '../../panels/derive.js';
import { isStage2State, PAUSE_UNAVAILABLE, STAGE2_STATES } from '../../panels/stage.js';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { ageText, barWidth, pctText, resetText, titleCase } from '../../panels/format.js';

const snap = (p: Partial<Snapshot>): Snapshot => ({ ...FIXTURE_SNAPSHOT, ...p });

test('the fixture districts: Icathos first (5 workers in Stage 2 states), then Galexii; no "paused" anywhere', () => {
  const ds = districtViews(FIXTURE_SNAPSHOT);
  assert.deepEqual(ds.map((d) => [d.id, d.name, d.workers, d.active]), [
    ['icathos', 'Icathos', 5, 5],
    ['galexii', 'Galexii', 1, 0],
  ]);
  assert.ok(ds.every((d) => !('paused' in d)), 'Stage 2 has no paused districts (7320139175)');
});

test('districts order by workers in working / needs you / done, never by "paused"', () => {
  const w = FIXTURE_SNAPSHOT.workers.find((x) => x.district === 'galexii') as Worker;
  const busy = ['a', 'b', 'c', 'd', 'e', 'f'].map((k): Worker => ({ ...w, id: `fx-g-${k}`, state: 'working' }));
  const ds = districtViews(snap({ workers: [...FIXTURE_SNAPSHOT.workers, ...busy] }));
  assert.deepEqual(ds.map((d) => [d.id, d.active]), [['galexii', 6], ['icathos', 5]]);
  // A district with no workers is listed too, last.
  const t = FIXTURE_SNAPSHOT.tasks[0];
  const lone = districtViews(snap({ workers: [], tasks: [{ ...t, district: 'sites' }] }));
  assert.deepEqual(lone.map((d) => [d.id, d.active]), [['sites', 0]]);
});

test('the shown states are working, needs you and done; Pause and Resume are unavailable with their reason', () => {
  assert.deepEqual([...STAGE2_STATES], ['working', 'needs-you', 'done']);
  assert.deepEqual(['working', 'needs-you', 'done', 'paused', 'idle', 'starting', 'unknown'].map((s) => isStage2State(s as WorkerState)), [true, true, true, false, false, false, false]);
  assert.equal(PAUSE_UNAVAILABLE, "Pause and Resume wait for the office's Pause, which Backend is building.");
});

test("the fixture's Approvals count is 1: the Codex Chief's package OK, counted once", () => {
  const items = approvalItems(FIXTURE_SNAPSHOT);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'decision');
  assert.equal(items[0].task?.id, 'fx-t3');
  assert.equal(items[0].worker?.id, 'fx-codex-chief');
  assert.equal(items[0].reason, 'Needs your OK on a package');
});

test('ready-to-merge tasks count, and a needs-owner worker without a listed task counts too', () => {
  const t: Task = { ...FIXTURE_SNAPSHOT.tasks[0], id: 'fx-ready', column: 'ready-to-merge', blockers: [] };
  const w: Worker = { ...FIXTURE_SNAPSHOT.workers[0], id: 'fx-asks', taskId: null, blocker: { kind: 'needs-owner', text: 'Pick option A or B', since: '2026-12-01T17:20:00.000Z', waitingOn: null } };
  const items = approvalItems(snap({ tasks: [...FIXTURE_SNAPSHOT.tasks, t], workers: [...FIXTURE_SNAPSHOT.workers, w] }));
  assert.deepEqual(items.map((i) => [i.kind, i.title]), [
    ['decision', 'Package approval'],
    ['merge', t.title],
    ['decision', 'Pick option A or B'],
  ]);
});

test('nothing waiting means 0, not a placeholder', () => {
  assert.equal(approvalItems(snap({ workers: [], tasks: [] })).length, 0);
});

test('formatting helpers', () => {
  const now = Date.parse('2026-12-01T17:30:00.000Z');
  assert.equal(resetText(Date.parse('2026-12-01T20:10:00.000Z'), now, 'America/New_York'), 'resets 3:10 PM');
  assert.equal(resetText(Date.parse('2026-12-04T15:00:00.000Z'), now, 'America/New_York'), 'resets Fri 10:00 AM');
  assert.deepEqual([ageText(30_000), ageText(4 * 60_000), ageText(3 * 3600_000), ageText(72 * 3600_000)], ['just now', '4 min old', '3 h old', '3 d old']);
  assert.equal(pctText(33.6), '34%');
  assert.deepEqual([barWidth(null), barWidth(-4), barWidth(140), barWidth(34)], [0, 0, 100, 34]);
  assert.equal(titleCase('icathos-sites'), 'Icathos Sites');
});
