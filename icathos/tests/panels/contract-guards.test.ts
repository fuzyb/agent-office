// The panels' guards against contract bugs (Codex review of PR #21, relayed by the Claude Chief):
// - "today" is unknown when no weekly reading was taken since midnight: never a false 0%;
// - snapshots are read-only: everything the panels compute runs on a deep-frozen snapshot.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderUsage, Snapshot } from '../../panels/contract.js';
import { approvalItems, districtViews } from '../../panels/derive.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { deepFreeze } from '../../panels/freeze.js';
import { providerView, todayUnknownReason, usageViews } from '../../panels/usage-view.js';

const TZ = 'America/New_York';
const DAY_START = '2026-12-01T05:00:00.000Z'; // midnight in New York on the fixture's day
const src = { kind: 'fixture' as const, label: 'FIXTURE reading' };

function claude(weeklyObservedAt: string | null, todayPct: number | null, dayStart = DAY_START): ProviderUsage {
  return {
    provider: 'claude',
    session: { usedPct: null, resetsAt: null, observedAt: null, source: src },
    weekly: { usedPct: weeklyObservedAt ? 11 : null, resetsAt: '2026-12-04T15:00:00.000Z', observedAt: weeklyObservedAt, source: src },
    today: { usedPctOfWeekly: todayPct, dayStart, timeZone: TZ, baselineObservedAt: weeklyObservedAt, partial: false, resetCrossed: false, unknownReason: todayPct === null ? 'No weekly reading since midnight.' : null },
    staleAfterMs: 600_000,
  };
}

test('a "today 0%" with no weekly reading since midnight is shown as unknown, never 0%', () => {
  // The bug #21's review found: the last reading was at 23:55, the server said today = 0.
  const u = claude('2026-12-01T04:55:00.000Z', 0);
  const v = providerView('claude', u, FIXTURE_NOW, TZ);
  assert.deepEqual([v.today.known, v.today.value], [false, 'unknown']);
  assert.match(v.today.describe, /No weekly reading since midnight/);
  assert.equal(todayUnknownReason(u, FIXTURE_NOW), 'No weekly reading since midnight.');
});

test('no weekly reading at all, but a number: unknown', () => {
  const v = providerView('claude', claude(null, 0), FIXTURE_NOW, TZ);
  assert.equal(v.today.value, 'unknown');
});

test('a day that has turned since it was measured: unknown, not yesterday\'s figure', () => {
  const u = claude('2026-12-01T17:29:00.000Z', 5);
  const tomorrow = Date.parse('2026-12-02T05:30:00.000Z'); // 00:30 on Dec 2 in New York
  const v = providerView('claude', u, tomorrow, TZ);
  assert.equal(v.today.value, 'unknown');
  assert.match(v.today.describe, /day has turned/);
  // Just before midnight it still counts.
  assert.equal(providerView('claude', u, Date.parse('2026-12-02T04:59:00.000Z'), TZ).today.value, '5%');
});

test('a real 0% (a reading since midnight, no usage yet) is shown as 0%', () => {
  const v = providerView('claude', claude('2026-12-01T09:00:00.000Z', 0), FIXTURE_NOW, TZ);
  assert.deepEqual([v.today.known, v.today.value], [true, '0%']);
});

test('the server\'s own unknown reason is kept', () => {
  const v = providerView('claude', claude('2026-12-01T17:29:00.000Z', null), FIXTURE_NOW, TZ);
  assert.match(v.today.describe, /No weekly reading since midnight/);
});

test('a bad time zone or day start is unknown, not a crash', () => {
  const u = claude('2026-12-01T17:29:00.000Z', 5);
  assert.match(todayUnknownReason({ ...u, today: { ...u.today, timeZone: 'Not/AZone' } }, FIXTURE_NOW) ?? '', /Unknown time zone/);
  assert.match(todayUnknownReason({ ...u, today: { ...u.today, dayStart: 'garbage' } }, FIXTURE_NOW) ?? '', /start of today/);
});

test('snapshots are read-only: every panel computation runs on a deep-frozen snapshot and leaves it unchanged', () => {
  const before = JSON.stringify(FIXTURE_SNAPSHOT);
  const frozen: Snapshot = deepFreeze(structuredClone(FIXTURE_SNAPSHOT));
  assert.ok(Object.isFrozen(frozen.workers[0]) && Object.isFrozen(frozen.usage[0].today));
  assert.doesNotThrow(() => {
    districtViews(frozen);
    approvalItems(frozen);
    usageViews(frozen.usage, FIXTURE_NOW, TZ);
    usageViews([...frozen.usage].reverse(), FIXTURE_NOW + 3 * 3600_000, TZ);
  });
  assert.equal(JSON.stringify(frozen), before);
  assert.equal(JSON.stringify(FIXTURE_SNAPSHOT), before);
});

test('deepFreeze really freezes nested objects (so the check above means something)', () => {
  const o = deepFreeze({ a: { b: [1, { c: 2 }] } });
  assert.throws(() => {
    (o.a.b[1] as { c: number }).c = 3;
  }, TypeError);
});
