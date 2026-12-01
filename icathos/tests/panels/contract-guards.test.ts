// The panels' guards against contract bugs (Codex review of PR #21, relayed by the Claude Chief):
// - "today" follows the contract's `describeToday` (icathos/api/usage.js, now on main): a number needs
//   `throughObservedAt` (the latest reading it covers), so a "today 0%" with nothing measured since
//   midnight reads unknown, never 0%; a number from an earlier day reads unknown; an old one is stale;
// - snapshots are read-only: everything the panels compute runs on a deep-frozen snapshot.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadonlySnapshot as Snapshot } from '../../api/events.js';
import type { ProviderUsage } from '../../api/model.js';
import { describeToday } from '../../api/usage.js';
import { approvalItems, districtViews } from '../../panels/derive.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { deepFreeze } from '../../panels/freeze.js';
import { providerView, usageViews } from '../../panels/usage-view.js';

/** The contract's helper, as the panels call it for one provider. */
const todayStatus = (u: ProviderUsage, now: number) => describeToday(u.today, now, u.staleAfterMs);

const TZ = 'America/New_York';
const DAY_START = '2026-12-01T05:00:00.000Z'; // midnight in New York on the fixture's day
const src = { kind: 'fixture' as const, label: 'FIXTURE reading' };

function claude(todayPct: number | null, throughObservedAt: string | null, p: { partial?: boolean; unknownReason?: string | null; dayStart?: string } = {}): ProviderUsage {
  return {
    provider: 'claude',
    session: { usedPct: null, resetsAt: null, observedAt: null, source: src },
    weekly: { usedPct: 11, resetsAt: '2026-12-04T15:00:00.000Z', observedAt: throughObservedAt, source: src },
    today: {
      usedPctOfWeekly: todayPct,
      dayStart: p.dayStart ?? DAY_START,
      timeZone: TZ,
      baselineObservedAt: throughObservedAt ? '2026-12-01T04:55:00.000Z' : null,
      throughObservedAt,
      partial: p.partial ?? false,
      resetCrossed: false,
      unknownReason: p.unknownReason ?? (todayPct === null ? 'No weekly reading since midnight.' : null),
    },
    staleAfterMs: 600_000,
  };
}

test('the fixture: Claude today 5% (fresh, through 12:29); Codex unknown with the contract\'s reason', () => {
  const [c, x] = usageViews(FIXTURE_SNAPSHOT.usage, FIXTURE_NOW, TZ);
  assert.deepEqual([c.today.status, c.today.value], ['fresh', '5%']);
  assert.deepEqual([x.today.status, x.today.value], ['unknown', 'unknown']);
  assert.match(x.today.describe, /No weekly reading has been reported/);
});

test('a "today 0%" with nothing measured since midnight (no throughObservedAt) is unknown, never 0%', () => {
  // The bug #21's review found; #21 now reports it as unknown, and the panels hold to that even if a number slips through.
  const u = claude(0, null, { unknownReason: 'No weekly reading since midnight.' });
  const v = providerView('claude', u, FIXTURE_NOW, TZ);
  assert.deepEqual([v.today.status, v.today.known, v.today.value], ['unknown', false, 'unknown']);
  assert.match(v.today.describe, /No weekly reading since midnight/);
  assert.equal(todayStatus(u, FIXTURE_NOW).status, 'unknown');
});

test('a measured real 0% (a reading since midnight, no usage yet) is shown as 0%', () => {
  const v = providerView('claude', claude(0, '2026-12-01T17:25:00.000Z'), FIXTURE_NOW, TZ);
  assert.deepEqual([v.today.status, v.today.value], ['fresh', '0%']);
});

test('stale: the latest reading in the number is older than staleAfterMs, so it is greyed with its age', () => {
  const u = claude(5, '2026-12-01T15:00:00.000Z'); // 2 h 30 min before the fixture's now
  const r = todayStatus(u, FIXTURE_NOW);
  assert.deepEqual([r.status, r.ageMs], ['stale', 150 * 60_000]);
  const v = providerView('claude', u, FIXTURE_NOW, TZ);
  assert.deepEqual([v.today.status, v.today.value], ['stale', '5%']);
  assert.match(v.today.describe, /latest reading in it is 2 h old, so usage since then is missing/);
});

test('a number from an earlier day is unknown ("a new day has started"), not yesterday\'s figure', () => {
  const u = claude(5, '2026-12-01T17:29:00.000Z');
  const tomorrow = Date.parse('2026-12-02T05:30:00.000Z'); // 00:30 on Dec 2 in New York
  assert.deepEqual([todayStatus(u, tomorrow).status, todayStatus(u, tomorrow).reason], ['unknown', 'A new day has started; waiting for readings.']);
  // Just before midnight it still counts (stale by then, but a number).
  assert.equal(providerView('claude', u, Date.parse('2026-12-02T04:59:00.000Z'), TZ).today.value, '5%');
});

test('partial is a lower bound: "≥ N%"', () => {
  const v = providerView('claude', claude(3, '2026-12-01T17:25:00.000Z', { partial: true }), FIXTURE_NOW, TZ);
  assert.equal(v.today.value, '≥ 3%');
  assert.match(v.today.describe, /lower bound/);
});

test('a bad time zone or day start is unknown, not a crash', () => {
  const u = claude(5, '2026-12-01T17:29:00.000Z');
  // The contract's helper throws on an unknown time zone; the panels catch it and say unknown, with the reason.
  const badZone: ProviderUsage = { ...u, today: { ...u.today, timeZone: 'Not/AZone' } };
  assert.throws(() => todayStatus(badZone, FIXTURE_NOW), RangeError);
  const v = providerView('claude', badZone, FIXTURE_NOW, TZ);
  assert.deepEqual([v.today.status, v.today.value], ['unknown', 'unknown']);
  assert.match(v.today.describe, /time zone "Not\/AZone" is not one this app knows/);
  // A day start that isn't a date never matches today's: unknown.
  const badStart = providerView('claude', { ...u, today: { ...u.today, dayStart: 'garbage' } }, FIXTURE_NOW, TZ);
  assert.deepEqual([badStart.today.status, badStart.today.value], ['unknown', 'unknown']);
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
