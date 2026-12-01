// Usage semantics shared by the server and the renderer. DISPLAY ONLY: nothing here gates
// hiring, spending or budgets. Pure functions, no Node or DOM imports.
//
// Limitations that hold for every source (also in icathos/BACKEND-FEASIBILITY.md):
// - Providers report whole percentages of each window, so a delta is accurate to about ±1 point.
// - A reading is a sample: usage between two readings is attributed to the later one's time.
// - "Today" starts at local midnight in a named IANA time zone; a day that crosses a DST change
//   is 23 or 25 hours long, and that is intended (it follows the owner's clock).
// - A weekly reset is detected from a new `resetsAt`, or, when `resetsAt` is missing, from the
//   percentage going down. Usage between the last pre-reset reading and the reset is lost.

import type { Iso, TodayShare, UsageWindow } from './model.js';

export type WindowStatus =
  /** A current reading, newer than `staleAfterMs`. */
  | 'fresh'
  /** The window has not reset, but the reading is older than `staleAfterMs`. Show it greyed, with its age. */
  | 'stale'
  /** `resetsAt` has passed, so the reading describes the previous window. Its percentage is not shown. */
  | 'reset'
  /** Never reported, or the source does not provide it. */
  | 'unknown';

export interface WindowReadout {
  status: WindowStatus;
  /** The percentage to display; `null` unless the status is `fresh` or `stale`. */
  usedPct: number | null;
  /** Age of the reading in ms, when there is one. */
  ageMs: number | null;
  resetsAt: Iso | null;
}

/** How to show one usage window at `nowMs`. */
export function describeWindow(w: UsageWindow, nowMs: number, staleAfterMs: number): WindowReadout {
  const observed = w.observedAt ? Date.parse(w.observedAt) : NaN;
  if (w.usedPct === null || !Number.isFinite(observed)) {
    return { status: 'unknown', usedPct: null, ageMs: null, resetsAt: w.resetsAt };
  }
  const ageMs = Math.max(0, nowMs - observed);
  const resets = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (Number.isFinite(resets) && resets <= nowMs) {
    return { status: 'reset', usedPct: null, ageMs, resetsAt: w.resetsAt };
  }
  return { status: ageMs > staleAfterMs ? 'stale' : 'fresh', usedPct: w.usedPct, ageMs, resetsAt: w.resetsAt };
}

// ── Local day boundaries ─────────────────────────────────────────────────────

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

function localParts(ms: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const out: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { y: out.year, mo: out.month, d: out.day, h: out.hour, mi: out.minute, s: out.second };
}

/** Offset of `timeZone` from UTC at instant `ms`, in ms (e.g. -5h for New York in winter). */
function offsetAt(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Throws a RangeError for a time zone the runtime does not know. */
export function assertTimeZone(timeZone: string): void {
  formatter(timeZone);
}

/** The UTC instant of the most recent local midnight in `timeZone` at or before `nowMs`. */
export function startOfLocalDay(nowMs: number, timeZone: string): number {
  const p = localParts(nowMs, timeZone);
  const wall = Date.UTC(p.y, p.mo - 1, p.d);
  // Two passes settle the offset across a DST change on that date.
  let guess = wall - offsetAt(wall, timeZone);
  guess = wall - offsetAt(guess, timeZone);
  return guess;
}

// ── Today's share of the weekly limit ────────────────────────────────────────

/** One weekly-window reading, as kept by the server's reading history. */
export interface WeeklyReading {
  observedAt: Iso;
  usedPct: number;
  /** The window's reset time as reported with this reading; `null` if the source omits it. */
  resetsAt: Iso | null;
}

/** A pre-midnight reading older than this is not used as today's baseline. */
export const DEFAULT_MAX_BASELINE_GAP_MS = 60 * 60 * 1000;

function sameWindow(a: WeeklyReading, b: WeeklyReading): boolean {
  if (a.resetsAt !== null && b.resetsAt !== null) {
    // Providers can jitter the reported reset by seconds; a new window moves it by days.
    return Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) < 60 * 60 * 1000;
  }
  return b.usedPct >= a.usedPct;
}

/**
 * Today's share of the weekly limit, in percentage points of the weekly window.
 *
 * Method: take a baseline reading, then sum the increase across each later reading up to now.
 * Within one weekly window the increase is `cur - prev`; when the window resets, the new
 * window started at 0, so the increase is `cur` itself. Decreases within a window (provider
 * corrections) count as 0.
 *
 * Baseline: the last reading at or before local midnight, if it is at most `maxBaselineGapMs`
 * before midnight (usage between that reading and midnight is then counted as today's, a small
 * overcount). Otherwise the first reading after midnight, and the result is marked `partial`
 * (a lower bound: usage between midnight and that reading is missing). An older pre-midnight
 * reading is never used, because yesterday's usage would be counted as today's.
 *
 * Coverage: a value needs at least one reading after the baseline (so after midnight). Without
 * one, the result is unknown with a reason, never a measured 0. A value covers
 * `baselineObservedAt → throughObservedAt` only; `describeToday` marks it stale when the last
 * reading is old. These are estimates from samples, not exact meter readings.
 */
export function computeTodayShare(
  readings: readonly WeeklyReading[],
  nowMs: number,
  timeZone: string,
  maxBaselineGapMs: number = DEFAULT_MAX_BASELINE_GAP_MS,
): TodayShare {
  const dayStartMs = startOfLocalDay(nowMs, timeZone);
  const base: TodayShare = {
    usedPctOfWeekly: null,
    dayStart: new Date(dayStartMs).toISOString(),
    timeZone,
    baselineObservedAt: null,
    throughObservedAt: null,
    partial: false,
    resetCrossed: false,
    unknownReason: null,
  };
  const sorted = readings
    .filter((r) => Number.isFinite(Date.parse(r.observedAt)) && Date.parse(r.observedAt) <= nowMs)
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  if (sorted.length === 0) return { ...base, unknownReason: 'No weekly reading has been reported.' };

  let baselineIdx = -1;
  for (let i = 0; i < sorted.length; i++) {
    const t = Date.parse(sorted[i].observedAt);
    if (t <= dayStartMs && dayStartMs - t <= maxBaselineGapMs) baselineIdx = i;
  }
  let partial = false;
  if (baselineIdx === -1) {
    // No usable reading near midnight: start from the first reading of today.
    partial = true;
    baselineIdx = sorted.findIndex((r) => Date.parse(r.observedAt) > dayStartMs);
    if (baselineIdx === -1) {
      return { ...base, unknownReason: 'No weekly reading since midnight.' };
    }
  }
  const after = sorted.slice(baselineIdx + 1);
  if (after.length === 0) {
    // Nothing observed after the baseline, so nothing measures today. This is unknown, never 0%.
    return {
      ...base,
      baselineObservedAt: sorted[baselineIdx].observedAt,
      partial,
      unknownReason: partial
        ? 'Only one weekly reading since midnight; need a second to measure today.'
        : 'No weekly reading since midnight.',
    };
  }

  let total = 0;
  let resetCrossed = false;
  let prev = sorted[baselineIdx];
  for (const cur of after) {
    if (sameWindow(prev, cur)) {
      total += Math.max(0, cur.usedPct - prev.usedPct);
    } else {
      resetCrossed = true;
      total += Math.max(0, cur.usedPct);
    }
    prev = cur;
  }
  return {
    ...base,
    usedPctOfWeekly: total,
    baselineObservedAt: sorted[baselineIdx].observedAt,
    throughObservedAt: prev.observedAt,
    partial,
    resetCrossed,
  };
}

export type TodayStatus =
  /** Measured, and the latest reading in it is newer than `staleAfterMs`. */
  | 'fresh'
  /** Measured, but the latest reading is older than `staleAfterMs`: usage since then is missing. Show greyed, with its age. */
  | 'stale'
  /** Not measurable: show "—" with `unknownReason`. */
  | 'unknown';

export interface TodayReadout {
  status: TodayStatus;
  /** Percentage points of the weekly limit used today; `null` when unknown. */
  usedPct: number | null;
  /** `true` when `usedPct` is a lower bound (show "≥ N%"). */
  lowerBound: boolean;
  /** Age of the latest reading in the number, when there is one. */
  ageMs: number | null;
  /** Plain words for an unknown readout; `null` otherwise. */
  reason: string | null;
}

/**
 * How to show today's share at `nowMs`. Also catches a share computed on an earlier day (the
 * server's `tick()` normally republishes it at midnight): that is unknown, not yesterday's number.
 */
export function describeToday(t: TodayShare, nowMs: number, staleAfterMs: number): TodayReadout {
  if (t.usedPctOfWeekly === null || t.throughObservedAt === null) {
    return { status: 'unknown', usedPct: null, lowerBound: false, ageMs: null, reason: t.unknownReason ?? 'Not measured.' };
  }
  if (startOfLocalDay(nowMs, t.timeZone) !== Date.parse(t.dayStart)) {
    return { status: 'unknown', usedPct: null, lowerBound: false, ageMs: null, reason: 'A new day has started; waiting for readings.' };
  }
  const ageMs = Math.max(0, nowMs - Date.parse(t.throughObservedAt));
  return {
    status: ageMs > staleAfterMs ? 'stale' : 'fresh',
    usedPct: t.usedPctOfWeekly,
    lowerBound: t.partial,
    ageMs,
    reason: null,
  };
}
