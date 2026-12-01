// Usage semantics: missing and stale readings stay honest, weekly resets are handled, and
// "today's share of the weekly limit" is never confused with weekly usage so far.

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTodayShare, describeWindow, startOfLocalDay, type WeeklyReading } from '../../api/usage.js';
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
