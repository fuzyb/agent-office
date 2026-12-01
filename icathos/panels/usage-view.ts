// What the top bar shows for each provider's usage, worked out from the API data only. Pure, no DOM.
//
// DISPLAY ONLY: nothing here gates hiring, spending or budgets.
// Rules (icathos/api/README.md, "Usage bars"):
// - Each window is fresh / stale / reset / unknown (`windowStatus`, below); a fresh number shows, a
//   stale one shows greyed with its age, reset and unknown show no number and say why.
// - Today's share is `today.usedPctOfWeekly`, shown by the contract's `describeToday` rule
//   (`todayStatus`, below): unknown without `throughObservedAt` (never a false 0%) or on a new day,
//   stale (greyed) when the latest reading in it is old, "≥ N%" when partial.
// - The panels never write to a snapshot: every function here only reads (a test runs them on a
//   deep-frozen snapshot).
// - A provider missing from the snapshot is "not reported", never zero.
import type { Provider, ProviderUsage, UsageWindow } from './contract.js';
import { ageText, localDate, pctText, resetText } from './format.js';

export type WindowStatus = 'fresh' | 'stale' | 'reset' | 'unknown';

/**
 * How the panels show one usage window: the display rule in icathos/api/README.md ("Usage bars").
 * The panels' own display code, not part of the contract shim. When #21 merges, this is replaced by
 * the contract's `describeWindow` from icathos/api/usage.js, which the panels then call instead.
 */
export function windowStatus(w: UsageWindow, nowMs: number, staleAfterMs: number): { status: WindowStatus; ageMs: number | null } {
  const observed = w.observedAt ? Date.parse(w.observedAt) : NaN;
  if (w.usedPct === null || !Number.isFinite(observed)) return { status: 'unknown', ageMs: null };
  const ageMs = Math.max(0, nowMs - observed);
  const resets = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (Number.isFinite(resets) && resets <= nowMs) return { status: 'reset', ageMs };
  return { status: ageMs > staleAfterMs ? 'stale' : 'fresh', ageMs };
}

/** The spec's warning line: a bar warns at 80% of its limit. */
export const WARN_AT = 80;

export interface BarView {
  status: WindowStatus;
  /** Fill width 0..100; `null` draws an empty, hatched "unknown" track. */
  fill: number | null;
  /** The figure beside the label: "34%", "unknown", "—". */
  value: string;
  /** Extra words after the figure: "resets 3:10 PM", "2 h old", "window reset". */
  note: string | null;
  warn: boolean;
  /** The full sentence for the tooltip and screen readers. */
  describe: string;
}

export interface TodayView {
  /** fresh, stale (greyed, its age in the description) or unknown. */
  status: TodayStatus;
  known: boolean;
  /** "5%", "≥ 5%" or "unknown". */
  value: string;
  describe: string;
}

export interface ProviderView {
  provider: Provider;
  name: string;
  session: BarView;
  weekly: BarView;
  today: TodayView;
}

const NAMES: Record<Provider, string> = { claude: 'Claude', codex: 'Codex' };

function bar(w: UsageWindow, what: string, nowMs: number, staleAfterMs: number, timeZone: string): BarView {
  const r = { ...windowStatus(w, nowMs, staleAfterMs), usedPct: w.usedPct };
  const resets = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  const resetNote = Number.isFinite(resets) && resets > nowMs ? resetText(resets, nowMs, timeZone) : null;
  const source = w.source.label ? ` Source: ${w.source.label}.` : '';
  switch (r.status) {
    case 'fresh': {
      const pct = r.usedPct as number;
      return {
        status: 'fresh',
        fill: pct,
        value: pctText(pct),
        note: resetNote,
        warn: pct >= WARN_AT,
        describe: `${what}: ${pctText(pct)} used${resetNote ? `, ${resetNote}` : ''}.${pct >= WARN_AT ? ' Over the 80% warning line.' : ''}${source}`,
      };
    }
    case 'stale': {
      const pct = r.usedPct as number;
      const age = ageText(r.ageMs ?? 0);
      return {
        status: 'stale',
        fill: pct,
        value: pctText(pct),
        note: age,
        warn: pct >= WARN_AT,
        describe: `${what}: ${pctText(pct)} used at the last reading, which is ${age} and may be out of date${resetNote ? `; ${resetNote}` : ''}.${source}`,
      };
    }
    case 'reset':
      return {
        status: 'reset',
        fill: null,
        value: '—',
        note: 'window reset',
        warn: false,
        describe: `${what}: the window has reset since the last reading, so its number is not shown until a new reading arrives.${source}`,
      };
    default:
      return {
        status: 'unknown',
        fill: null,
        value: 'unknown',
        note: null,
        warn: false,
        describe: `${what}: unknown, no reading has been reported.${source}`,
      };
  }
}

export type TodayStatus = 'fresh' | 'stale' | 'unknown';

/**
 * How the panels show today's share: the contract's `describeToday` rule (#21 07de8e8,
 * icathos/api/usage.ts), keyed on `throughObservedAt`, the latest reading the number covers.
 * - No value, or no `throughObservedAt`: unknown, with the contract's `unknownReason`. Never 0%.
 * - A value measured on an earlier local day: unknown ("a new day has started").
 * - Otherwise fresh, or stale when `throughObservedAt` is older than `staleAfterMs`.
 * The panels' own display code, not part of the contract shim (which holds no logic). When #21
 * merges, this is replaced by a call to the contract's `describeToday`.
 */
export function todayStatus(u: ProviderUsage, nowMs: number): { status: TodayStatus; ageMs: number | null; reason: string | null } {
  const t = u.today;
  const through = t.throughObservedAt ? Date.parse(t.throughObservedAt) : NaN;
  if (t.usedPctOfWeekly === null || !Number.isFinite(t.usedPctOfWeekly) || !Number.isFinite(through)) {
    return { status: 'unknown', ageMs: null, reason: t.unknownReason ?? 'Not measured.' };
  }
  // describeToday compares startOfLocalDay(now) with dayStart; without the contract's helper the
  // panels compare the local calendar dates (an hour after midnight is safely inside that day).
  const dayStart = Date.parse(t.dayStart);
  if (!Number.isFinite(dayStart)) return { status: 'unknown', ageMs: null, reason: 'The start of today was not reported.' };
  let sameDay: boolean;
  try {
    sameDay = localDate(dayStart + 3600_000, t.timeZone) === localDate(nowMs, t.timeZone);
  } catch {
    return { status: 'unknown', ageMs: null, reason: `Unknown time zone "${t.timeZone}".` };
  }
  if (!sameDay) return { status: 'unknown', ageMs: null, reason: 'A new day has started; waiting for readings.' };
  const ageMs = Math.max(0, nowMs - through);
  return { status: ageMs > u.staleAfterMs ? 'stale' : 'fresh', ageMs, reason: null };
}

function today(u: ProviderUsage, name: string, nowMs: number): TodayView {
  const t = u.today;
  const r = todayStatus(u, nowMs);
  if (r.status === 'unknown' || t.usedPctOfWeekly === null) {
    return { status: 'unknown', known: false, value: 'unknown', describe: `${name} today: unknown. ${r.reason ?? 'Not measured.'}` };
  }
  const value = `${t.partial ? '≥ ' : ''}${pctText(t.usedPctOfWeekly)}`;
  const notes = [
    r.status === 'stale' ? `the latest reading in it is ${ageText(r.ageMs ?? 0)}, so usage since then is missing` : null,
    t.partial ? 'a lower bound, because the first reading today came after midnight' : null,
    t.resetCrossed ? 'the weekly limit reset during the day' : null,
  ].filter(Boolean);
  return {
    status: r.status,
    known: true,
    value,
    describe: `${name} today: ${value} of the weekly limit used since midnight (${t.timeZone})${notes.length ? `; ${notes.join('; ')}` : ''}. Display only.`,
  };
}

const NOT_REPORTED: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { label: 'Not reported' } };

/** The view for one provider; `usage` is that provider's entry in the snapshot, if it has one. */
export function providerView(provider: Provider, usage: ProviderUsage | undefined, nowMs: number, fallbackTimeZone: string): ProviderView {
  const name = NAMES[provider];
  if (!usage) {
    return {
      provider,
      name,
      session: bar(NOT_REPORTED, `${name} session`, nowMs, 0, fallbackTimeZone),
      weekly: bar(NOT_REPORTED, `${name} weekly`, nowMs, 0, fallbackTimeZone),
      today: { status: 'unknown', known: false, value: 'unknown', describe: `${name} today: unknown. The snapshot has no usage entry for ${name}.` },
    };
  }
  const tz = usage.today.timeZone || fallbackTimeZone;
  return {
    provider,
    name,
    session: bar(usage.session, `${name} session`, nowMs, usage.staleAfterMs, tz),
    weekly: bar(usage.weekly, `${name} weekly`, nowMs, usage.staleAfterMs, tz),
    today: today(usage, name, nowMs),
  };
}

/** Both providers, Claude first (the mockup's order), whatever the snapshot contains. */
export function usageViews(usage: readonly ProviderUsage[], nowMs: number, fallbackTimeZone: string): ProviderView[] {
  return (['claude', 'codex'] as const).map((p) => providerView(p, usage.find((u) => u.provider === p), nowMs, fallbackTimeZone));
}
