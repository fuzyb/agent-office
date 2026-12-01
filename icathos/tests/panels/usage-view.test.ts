// The top bar's usage figures come from the snapshot only: fresh shows the number, stale shows it
// with its age, reset and unknown show no number, a missing provider is unknown (never 0%).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderUsage, UsageWindow } from '../../api/model.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { providerView, usageViews, WARN_AT } from '../../panels/usage-view.js';

const TZ = 'America/New_York';
const iso = (ms: number) => new Date(ms).toISOString();
const src = { kind: 'fixture' as const, label: 'FIXTURE reading' };
const DAY_START = '2026-12-01T05:00:00.000Z'; // midnight in New York on the fixture's day

function win(p: Partial<UsageWindow>): UsageWindow {
  return { usedPct: null, resetsAt: null, observedAt: null, source: src, ...p };
}

function usage(p: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    provider: 'claude',
    session: win({}),
    weekly: win({}),
    today: { usedPctOfWeekly: null, dayStart: DAY_START, timeZone: TZ, baselineObservedAt: null, throughObservedAt: null, partial: false, resetCrossed: false, unknownReason: 'No weekly reading has been reported.' },
    staleAfterMs: 600_000,
    ...p,
  };
}

test('the fixture: Claude 34% session resetting 3:10 PM, 16% weekly, 5% today; Codex all unknown', () => {
  const [claude, codex] = usageViews(FIXTURE_SNAPSHOT.usage, FIXTURE_NOW, TZ);
  assert.equal(claude.name, 'Claude');
  assert.deepEqual([claude.session.status, claude.session.value, claude.session.note, claude.session.fill], ['fresh', '34%', 'resets 3:10 PM', 34]);
  assert.deepEqual([claude.weekly.status, claude.weekly.value], ['fresh', '16%']);
  assert.match(claude.weekly.note ?? '', /^resets Fri 10:00 AM$/);
  assert.deepEqual([claude.today.status, claude.today.known, claude.today.value], ['fresh', true, '5%']);
  assert.match(claude.today.describe, /since midnight \(America\/New_York\)/);

  assert.equal(codex.name, 'Codex');
  for (const b of [codex.session, codex.weekly]) {
    assert.deepEqual([b.status, b.value, b.fill, b.warn], ['unknown', 'unknown', null, false]);
  }
  assert.deepEqual([codex.today.known, codex.today.value], [false, 'unknown']);
  assert.match(codex.today.describe, /No weekly reading has been reported/);
});

test('a stale reading keeps its number but says how old it is', () => {
  const u = usage({ session: win({ usedPct: 40, observedAt: iso(FIXTURE_NOW - 2 * 3600_000), resetsAt: iso(FIXTURE_NOW + 3600_000) }) });
  const v = providerView('claude', u, FIXTURE_NOW, TZ);
  assert.deepEqual([v.session.status, v.session.value, v.session.note], ['stale', '40%', '2 h old']);
  assert.match(v.session.describe, /may be out of date/);
});

test('a window that has reset since the reading shows no number', () => {
  const u = usage({ session: win({ usedPct: 90, observedAt: iso(FIXTURE_NOW - 60_000), resetsAt: iso(FIXTURE_NOW - 1000) }) });
  const v = providerView('claude', u, FIXTURE_NOW, TZ);
  assert.deepEqual([v.session.status, v.session.value, v.session.fill, v.session.warn], ['reset', '—', null, false]);
});

test('the 80% warning line', () => {
  const at = (pct: number) => providerView('claude', usage({ session: win({ usedPct: pct, observedAt: iso(FIXTURE_NOW) }) }), FIXTURE_NOW, TZ).session;
  assert.equal(WARN_AT, 80);
  assert.equal(at(79).warn, false);
  assert.equal(at(80).warn, true);
  assert.match(at(95).describe, /Over the 80% warning line/);
});

test("today's share: a partial reading is a lower bound; a reset during the day is said", () => {
  const today = { usedPctOfWeekly: 3, dayStart: DAY_START, timeZone: TZ, baselineObservedAt: iso(FIXTURE_NOW - 3600_000), throughObservedAt: iso(FIXTURE_NOW - 60_000), partial: true, resetCrossed: true, unknownReason: null };
  const weekly = win({ usedPct: 20, observedAt: iso(FIXTURE_NOW - 60_000) });
  const v = providerView('claude', usage({ today, weekly }), FIXTURE_NOW, TZ);
  assert.equal(v.today.value, '≥ 3%');
  assert.match(v.today.describe, /lower bound/);
  assert.match(v.today.describe, /reset during the day/);
});

test('a provider missing from the snapshot is unknown, not zero', () => {
  const [claude, codex] = usageViews([], FIXTURE_NOW, TZ);
  for (const v of [claude, codex]) {
    assert.equal(v.session.value, 'unknown');
    assert.equal(v.session.fill, null);
    assert.equal(v.today.value, 'unknown');
  }
  assert.match(codex.today.describe, /no usage entry for Codex/);
});

test('Claude is always first and Codex second, whatever order the snapshot uses', () => {
  const reversed = [...FIXTURE_SNAPSHOT.usage].reverse();
  assert.deepEqual(usageViews(reversed, FIXTURE_NOW, TZ).map((v) => v.provider), ['claude', 'codex']);
});
