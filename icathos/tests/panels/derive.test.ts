// Districts and the Approvals count are counts of things in the snapshot, nothing more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Snapshot, Task, Worker } from '../../panels/contract.js';
import { approvalItems, districtViews } from '../../panels/derive.js';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { ageText, barWidth, pctText, resetText, titleCase } from '../../panels/format.js';

const snap = (p: Partial<Snapshot>): Snapshot => ({ ...FIXTURE_SNAPSHOT, ...p });

test('the fixture districts: Icathos first, Galexii paused (its one worker reports paused)', () => {
  const ds = districtViews(FIXTURE_SNAPSHOT);
  assert.deepEqual(ds.map((d) => [d.id, d.name, d.paused, d.workers]), [
    ['icathos', 'Icathos', false, 5],
    ['galexii', 'Galexii', true, 1],
  ]);
});

test('a district is "paused" only when every one of its workers says so', () => {
  const w = FIXTURE_SNAPSHOT.workers.find((x) => x.district === 'galexii') as Worker;
  const awake: Worker = { ...w, id: 'fx-awake', state: 'working' };
  const ds = districtViews(snap({ workers: [...FIXTURE_SNAPSHOT.workers, awake] }));
  assert.equal(ds.find((d) => d.id === 'galexii')?.paused, false);
  // A district with no workers is not "paused" either: nothing reported it.
  const t = FIXTURE_SNAPSHOT.tasks[0];
  const lone = districtViews(snap({ workers: [], tasks: [{ ...t, district: 'sites' }] }));
  assert.deepEqual(lone.map((d) => [d.id, d.paused]), [['sites', false]]);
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
  const w: Worker = { ...FIXTURE_SNAPSHOT.workers[0], id: 'fx-asks', taskId: null, blocker: { kind: 'needs-owner', text: 'Pick option A or B', since: FIXTURE_SNAPSHOT.generatedAt, waitingOn: null } };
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
