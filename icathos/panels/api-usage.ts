// TEMPORARY stand-ins for icathos/api/usage.ts (#21 at 69b7fa2); replaced when #21 merges.
//
// The panels show usage through the API's own freshness, reset and today-coverage helpers,
// `describeWindow` and `describeToday` (Backend, via the Claude Chief). Those live in
// icathos/api/usage.ts, which isn't on main until #21 (69b7fa297977616f89eee5c889dcc723858b7728,
// unapproved) merges. Until then this file holds stand-ins with the contract's exact names,
// signatures and result shapes, following icathos/api/README.md's rules, so that the panels already
// call the API's helpers by name and nothing else in the panels decides freshness, resets or today's
// coverage. When #21 merges, this whole file becomes:
//
//   export { describeWindow, describeToday, type WindowReadout, type TodayReadout } from '../api/usage.js';
import type { TodayShare, UsageWindow } from './contract.js';
import { localDate } from './format.js';

export type WindowStatus = 'fresh' | 'stale' | 'reset' | 'unknown';

export interface WindowReadout {
  status: WindowStatus;
  usedPct: number | null;
  ageMs: number | null;
  resetsAt: string | null;
}

/** Stand-in for the contract's `describeWindow(w, nowMs, staleAfterMs)`. */
export function describeWindow(w: UsageWindow, nowMs: number, staleAfterMs: number): WindowReadout {
  const observed = w.observedAt ? Date.parse(w.observedAt) : NaN;
  if (w.usedPct === null || !Number.isFinite(observed)) return { status: 'unknown', usedPct: null, ageMs: null, resetsAt: w.resetsAt };
  const ageMs = Math.max(0, nowMs - observed);
  const resets = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (Number.isFinite(resets) && resets <= nowMs) return { status: 'reset', usedPct: null, ageMs, resetsAt: w.resetsAt };
  return { status: ageMs > staleAfterMs ? 'stale' : 'fresh', usedPct: w.usedPct, ageMs, resetsAt: w.resetsAt };
}

export type TodayStatus = 'fresh' | 'stale' | 'unknown';

export interface TodayReadout {
  status: TodayStatus;
  usedPct: number | null;
  lowerBound: boolean;
  ageMs: number | null;
  reason: string | null;
}

/**
 * Stand-in for the contract's `describeToday(t, nowMs, staleAfterMs)`: unknown without a value or
 * `throughObservedAt` (never a false 0%), unknown on a new local day, otherwise fresh or stale by the
 * age of `throughObservedAt`. The contract spots a new day with its `startOfLocalDay`; this compares
 * local calendar dates, which gives the same answer.
 */
export function describeToday(t: TodayShare, nowMs: number, staleAfterMs: number): TodayReadout {
  const unknown = (reason: string): TodayReadout => ({ status: 'unknown', usedPct: null, lowerBound: false, ageMs: null, reason });
  const through = t.throughObservedAt ? Date.parse(t.throughObservedAt) : NaN;
  if (t.usedPctOfWeekly === null || !Number.isFinite(through)) return unknown(t.unknownReason ?? 'Not measured.');
  const dayStart = Date.parse(t.dayStart);
  if (!Number.isFinite(dayStart)) return unknown('The start of today was not reported.');
  let sameDay: boolean;
  try {
    sameDay = localDate(dayStart + 3600_000, t.timeZone) === localDate(nowMs, t.timeZone);
  } catch {
    return unknown(`Unknown time zone "${t.timeZone}".`);
  }
  if (!sameDay) return unknown('A new day has started; waiting for readings.');
  const ageMs = Math.max(0, nowMs - through);
  return { status: ageMs > staleAfterMs ? 'stale' : 'fresh', usedPct: t.usedPctOfWeekly, lowerBound: t.partial, ageMs, reason: null };
}
