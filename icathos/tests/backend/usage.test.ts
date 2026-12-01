// Usage semantics: missing and stale readings stay honest, weekly resets are handled, and
// "today's share of the weekly limit" is never confused with weekly usage so far.

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTodayShare, describeToday, describeWindow, startOfLocalDay, type WeeklyReading } from '../../api/usage.js';
import type { UsageWindow } from '../../api/model.js';
import { FakeBackend } from '../../server/fake-adapter.js';
import { createFixtureBackend, FIXTURE_NOW } from '../../server/fixtures.js';

const NY = 'America/New_York';
const src = { kind: 'provider' as const, label: 'test reader' };
const r = (observedAt: string, usedPct: number, resetsAt: string | null = '2026-12-04T15:00:00.000Z'): WeeklyReading => ({ observedAt, usedPct, resetsAt });

test('local midnight follows the named time zone, including across DST', () => {
  assert.equal(new Date(startOfLocalDay(Date.parse('2026-12-01T17:30:00Z'), NY)).toISOString(), '2026-12-01T05:00:00.000Z');
  // 00:30 New York is still the same day there, though it is 05:30 UTC.
  assert.equal(new Date(startOfLocalDay(Date.parse('2026-12-01T05:30:00Z'), NY)).toISOString(), '2026-12-01T05:00:00.000Z');
  // 23:30 New York on Nov 30 is 04:30 UTC Dec 1: the day is still Nov 30.
  assert.equal(new Date(startOfLocalDay(Date.parse('2026-12-01T04:30:00Z'), NY)).toISOString(), '2026-11-30T05:00:00.000Z');
  // Summer time (UTC-4) and the spring-forward day itself (midnight is still EST).
  assert.equal(new Date(startOfLocalDay(Date.parse('2026-07-01T12:00:00Z'), NY)).toISOString(), '2026-07-01T04:00:00.000Z');
  assert.equal(new Date(startOfLocalDay(Date.parse('2026-03-08T15:00:00Z'), NY)).toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(new Date(startOfLocalDay(Date.parse('2026-12-01T17:30:00Z'), 'UTC')).toISOString(), '2026-12-01T00:00:00.000Z');
});

test('a window never reported is unknown, not 0%', () => {
  const w: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };
  assert.deepEqual(describeWindow(w, Date.now(), 60_000), { status: 'unknown', usedPct: null, ageMs: null, resetsAt: null });
});

test('an old reading is stale (shown with its age); a reading from before the reset is not shown at all', () => {
  const now = Date.parse('2026-12-01T17:30:00Z');
  const w: UsageWindow = { usedPct: 40, resetsAt: '2026-12-01T20:00:00.000Z', observedAt: '2026-12-01T17:00:00.000Z', source: src };
  assert.equal(describeWindow(w, now, 60 * 60_000).status, 'fresh');
  const stale = describeWindow(w, now, 10 * 60_000);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.usedPct, 40);
  assert.equal(stale.ageMs, 30 * 60_000);
  const afterReset = describeWindow(w, Date.parse('2026-12-01T20:00:00Z'), 10 * 60_000);
  assert.equal(afterReset.status, 'reset');
  assert.equal(afterReset.usedPct, null, "the previous window's 40% is not this window's usage");
});

test("today's share is the increase since midnight, not the weekly level", () => {
  const now = Date.parse('2026-12-01T17:30:00Z');
  const t = computeTodayShare([r('2026-12-01T04:50:00Z', 30), r('2026-12-01T12:00:00Z', 33), r('2026-12-01T17:00:00Z', 37)], now, NY);
  assert.equal(t.usedPctOfWeekly, 7, '37% weekly so far, 7 points of it today');
  assert.equal(t.partial, false);
  assert.equal(t.resetCrossed, false);
  assert.equal(t.baselineObservedAt, '2026-12-01T04:50:00Z');
  assert.equal(t.dayStart, '2026-12-01T05:00:00.000Z');
  assert.equal(t.timeZone, NY);
});

test('a weekly reset during the day counts both sides of the reset', () => {
  const now = Date.parse('2026-12-01T22:00:00Z');
  const next = '2026-12-08T15:00:00.000Z';
  const old = '2026-12-01T15:00:00.000Z';
  const t = computeTodayShare([
    r('2026-12-01T04:55:00Z', 90, old),
    r('2026-12-01T14:50:00Z', 96, old), // +6 before the reset
    r('2026-12-01T16:00:00Z', 2, next), // new window: +2
    r('2026-12-01T21:00:00Z', 5, next), // +3
  ], now, NY);
  assert.equal(t.usedPctOfWeekly, 11);
  assert.equal(t.resetCrossed, true);
});

test('without resetsAt, a drop in the percentage is read as a reset', () => {
  const now = Date.parse('2026-12-01T22:00:00Z');
  const t = computeTodayShare([r('2026-12-01T04:55:00Z', 50, null), r('2026-12-01T12:00:00Z', 4, null), r('2026-12-01T20:00:00Z', 6, null)], now, NY);
  assert.equal(t.usedPctOfWeekly, 6);
  assert.equal(t.resetCrossed, true);
});

test('no reading near midnight: a lower bound marked partial, and one reading alone is unknown', () => {
  const now = Date.parse('2026-12-01T17:30:00Z');
  // Yesterday's reading is too far before midnight to be a fair baseline.
  const t = computeTodayShare([r('2026-11-30T20:00:00Z', 10), r('2026-12-01T13:00:00Z', 20), r('2026-12-01T17:00:00Z', 24)], now, NY);
  assert.equal(t.usedPctOfWeekly, 4);
  assert.equal(t.partial, true);
  assert.equal(t.baselineObservedAt, '2026-12-01T13:00:00Z');

  const one = computeTodayShare([r('2026-12-01T13:00:00Z', 20)], now, NY);
  assert.equal(one.usedPctOfWeekly, null);
  assert.match(one.unknownReason ?? '', /second/);

  const none = computeTodayShare([], now, NY);
  assert.equal(none.usedPctOfWeekly, null);
  assert.match(none.unknownReason ?? '', /No weekly reading/);

  const onlyYesterday = computeTodayShare([r('2026-11-30T20:00:00Z', 10)], now, NY);
  assert.equal(onlyYesterday.usedPctOfWeekly, null);
});

test('the day rolls over at local midnight: tick() republishes today as unknown until new readings arrive', () => {
  let now = Date.parse('2026-12-02T04:00:00Z'); // 23:00 New York, Dec 1
  const b = new FakeBackend({ epoch: 'e', now: () => now, timeZone: NY });
  b.reportUsage('claude', { observedAt: '2026-12-01T04:59:00Z', source: src, weekly: { usedPct: 10, resetsAt: '2026-12-04T15:00:00.000Z' } });
  b.reportUsage('claude', { observedAt: '2026-12-02T03:59:00Z', source: src, weekly: { usedPct: 18, resetsAt: '2026-12-04T15:00:00.000Z' } });
  const claude = () => b.snapshot().usage.find((u) => u.provider === 'claude')!;
  assert.equal(claude().today.usedPctOfWeekly, 8);
  assert.equal(claude().weekly.usedPct, 18);

  now = Date.parse('2026-12-02T05:30:00Z'); // 00:30 New York, Dec 2
  const seq = b.snapshot().seq;
  b.tick();
  assert.equal(b.snapshot().seq, seq + 2, 'the rollover is one ordered usage.updated per provider (its dayStart moved)');
  // The 03:59Z reading (22:59 local) is more than an hour before midnight: no fair baseline yet.
  assert.equal(claude().today.usedPctOfWeekly, null);
  assert.equal(claude().weekly.usedPct, 18, 'the weekly level is untouched by the day boundary');
  b.tick();
  assert.equal(b.snapshot().seq, seq + 2, 'tick() is quiet when nothing changed');
});

// ── Review 21, finding 4: no samples today is unknown, never a measured 0% ──

test('REGRESSION (review 4): a pre-midnight baseline with no reading since midnight is unknown, not 0%', () => {
  // The reviewer's case: one reading, Dec 1 04:55Z (23:55 New York, Nov 30), computed at 17:30Z.
  const now = Date.parse('2026-12-01T17:30:00Z');
  const t = computeTodayShare([r('2026-12-01T04:55:00Z', 50)], now, NY);
  assert.equal(t.usedPctOfWeekly, null);
  assert.equal(t.throughObservedAt, null);
  assert.match(t.unknownReason ?? '', /since midnight/);
  assert.equal(t.baselineObservedAt, '2026-12-01T04:55:00Z', 'the baseline is kept for diagnostics');
  assert.equal(describeToday(t, now, 10 * 60_000).status, 'unknown');
  assert.equal(describeToday(t, now, 10 * 60_000).usedPct, null);
});

test('a value states its coverage; old daytime history is stale (shown greyed with its age), not current', () => {
  const now = Date.parse('2026-12-01T17:30:00Z');
  const t = computeTodayShare([r('2026-12-01T04:50:00Z', 30), r('2026-12-01T13:00:00Z', 33), r('2026-12-01T14:00:00Z', 35)], now, NY);
  assert.equal(t.usedPctOfWeekly, 5);
  assert.equal(t.throughObservedAt, '2026-12-01T14:00:00Z', 'usage after 14:00Z is not in the number');
  const stale = describeToday(t, now, 10 * 60_000);
  assert.deepEqual(stale, { status: 'stale', usedPct: 5, lowerBound: false, ageMs: 3.5 * 60 * 60_000, reason: null });
  assert.equal(describeToday(t, Date.parse('2026-12-01T14:05:00Z'), 10 * 60_000).status, 'fresh');

  const partial = computeTodayShare([r('2026-12-01T13:00:00Z', 20), r('2026-12-01T17:25:00Z', 24)], now, NY);
  assert.deepEqual(describeToday(partial, now, 10 * 60_000), { status: 'fresh', usedPct: 4, lowerBound: true, ageMs: 5 * 60_000, reason: null });
});

test("yesterday's computed share is never shown as today's, even before tick() republishes it", () => {
  const t = computeTodayShare([r('2026-12-01T04:50:00Z', 30), r('2026-12-02T04:00:00Z', 40)], Date.parse('2026-12-02T04:30:00Z'), NY);
  assert.equal(t.usedPctOfWeekly, 10);
  const afterMidnight = describeToday(t, Date.parse('2026-12-02T05:10:00Z'), 60 * 60_000);
  assert.equal(afterMidnight.status, 'unknown');
  assert.match(afterMidnight.reason ?? '', /new day/);
});

test('day rollover, then fresh samples: unknown until a reading after midnight, then measured from the baseline', () => {
  let now = Date.parse('2026-12-02T04:30:00Z'); // 23:30 New York, Dec 1
  const b = new FakeBackend({ epoch: 'e', now: () => now, timeZone: NY });
  const claude = () => b.snapshot().usage.find((u) => u.provider === 'claude')!;
  const weekly = (observedAt: string, usedPct: number) =>
    b.reportUsage('claude', { observedAt, source: src, weekly: { usedPct, resetsAt: '2026-12-04T15:00:00.000Z' } });
  weekly('2026-12-02T04:40:00Z', 18); // 23:40 local, within an hour of midnight

  now = Date.parse('2026-12-02T05:10:00Z'); // 00:10 Dec 2
  b.tick();
  assert.equal(claude().today.usedPctOfWeekly, null, 'no sample today yet');
  assert.equal(claude().today.dayStart, '2026-12-02T05:00:00.000Z');

  now = Date.parse('2026-12-02T05:45:00Z');
  weekly('2026-12-02T05:45:00Z', 18);
  assert.equal(claude().today.usedPctOfWeekly, 0, 'now a MEASURED zero: a reading today shows no increase');
  assert.equal(claude().today.partial, false);
  assert.equal(describeToday(claude().today, now, claude().staleAfterMs).status, 'fresh');

  now = Date.parse('2026-12-02T07:00:00Z');
  weekly('2026-12-02T07:00:00Z', 21);
  assert.equal(claude().today.usedPctOfWeekly, 3);
  assert.equal(claude().today.baselineObservedAt, '2026-12-02T04:40:00Z');
  assert.equal(claude().today.throughObservedAt, '2026-12-02T07:00:00Z');
});

test('fixture snapshot: Claude known, Codex unknown everywhere, and labelled as fixture data', () => {
  const s = createFixtureBackend().snapshot();
  assert.equal(s.origin.kind, 'fixture');
  assert.match(s.origin.label, /FIXTURE/);
  const claude = s.usage.find((u) => u.provider === 'claude')!;
  const codex = s.usage.find((u) => u.provider === 'codex')!;
  assert.equal(claude.session.usedPct, 34);
  assert.equal(claude.weekly.usedPct, 16);
  assert.equal(claude.today.usedPctOfWeekly, 5);
  assert.equal(claude.weekly.source.kind, 'fixture');
  assert.equal(describeWindow(claude.session, FIXTURE_NOW, claude.staleAfterMs).status, 'fresh');
  assert.equal(codex.session.usedPct, null);
  assert.equal(codex.weekly.usedPct, null);
  assert.equal(codex.today.usedPctOfWeekly, null);
  assert.equal(codex.session.source.kind, 'none');
});
