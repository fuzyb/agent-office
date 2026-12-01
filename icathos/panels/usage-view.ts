// What the top bar shows for each provider's usage. Pure, no DOM. DISPLAY ONLY: nothing here gates
// hiring, spending or budgets.
//
// Freshness, resets and today's coverage are decided by the API's own helpers, `describeWindow` and
// `describeToday` from icathos/api/usage.js, never by the panels. This file only turns their readouts
// into words, following icathos/api/README.md ("Usage bars"):
// - fresh shows the number; stale shows it greyed, with its age; reset and unknown show no number and
//   say why;
// - today: "N% of weekly" when fresh, greyed when stale, "≥ N%" for a lower bound, and the helper's
//   reason when unknown (never a false 0%).
// A provider missing from the snapshot is "not reported", never zero. `describeToday` throws on a
// time zone the runtime doesn't know; the panels show that as unknown, with the reason, instead of
// breaking the top bar or the card. Nothing here writes to a snapshot (a test runs it on a
// deep-frozen one).
import type { Provider, ProviderUsage, UsageWindow } from '../api/model.js';
import { describeToday, describeWindow, type TodayReadout, type TodayStatus, type WindowStatus } from '../api/usage.js';
import { ageText, pctText, resetText } from './format.js';

export type { TodayStatus, WindowStatus };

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
  const r = describeWindow(w, nowMs, staleAfterMs);
  const resets = r.resetsAt ? Date.parse(r.resetsAt) : NaN;
  const resetNote = r.status !== 'reset' && Number.isFinite(resets) ? resetText(resets, nowMs, timeZone) : null;
  const source = w.source.label ? ` Source: ${w.source.label}.` : '';
  if ((r.status === 'fresh' || r.status === 'stale') && r.usedPct !== null) {
    const pct = r.usedPct;
    const warn = pct >= WARN_AT;
    if (r.status === 'fresh') {
      return {
        status: 'fresh',
        fill: pct,
        value: pctText(pct),
        note: resetNote,
        warn,
        describe: `${what}: ${pctText(pct)} used${resetNote ? `, ${resetNote}` : ''}.${warn ? ' Over the 80% warning line.' : ''}${source}`,
      };
    }
    const age = ageText(r.ageMs ?? 0);
    return {
      status: 'stale',
      fill: pct,
      value: pctText(pct),
      note: age,
      warn,
      describe: `${what}: ${pctText(pct)} used at the last reading, which is ${age} and may be out of date${resetNote ? `; ${resetNote}` : ''}.${source}`,
    };
  }
  if (r.status === 'reset') {
    return {
      status: 'reset',
      fill: null,
      value: '—',
      note: 'window reset',
      warn: false,
      describe: `${what}: the window has reset since the last reading, so its number is not shown until a new reading arrives.${source}`,
    };
  }
  return { status: 'unknown', fill: null, value: 'unknown', note: null, warn: false, describe: `${what}: unknown, no reading has been reported.${source}` };
}

function today(u: ProviderUsage, name: string, nowMs: number): TodayView {
  const t = u.today;
  let r: TodayReadout;
  try {
    r = describeToday(t, nowMs, u.staleAfterMs);
  } catch {
    // The API's helper throws a RangeError on an unknown time zone (icathos/api/usage.ts).
    return { status: 'unknown', known: false, value: 'unknown', describe: `${name} today: unknown. The reading's time zone "${t.timeZone}" is not one this app knows.` };
  }
  if (r.status === 'unknown' || r.usedPct === null) {
    return { status: 'unknown', known: false, value: 'unknown', describe: `${name} today: unknown. ${r.reason ?? 'Not measured.'}` };
  }
  const value = `${r.lowerBound ? '≥ ' : ''}${pctText(r.usedPct)}`;
  const notes = [
    r.status === 'stale' ? `the latest reading in it is ${ageText(r.ageMs ?? 0)}, so usage since then is missing` : null,
    r.lowerBound ? 'a lower bound, because the first reading today came after midnight' : null,
    t.resetCrossed ? 'the weekly limit reset during the day' : null,
  ].filter(Boolean);
  return {
    status: r.status,
    known: true,
    value,
    describe: `${name} today: ${value} of the weekly limit used since midnight (${t.timeZone})${notes.length ? `; ${notes.join('; ')}` : ''}. Display only.`,
  };
}

const NOT_REPORTED: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };

/** Whether the runtime can write times in this zone (an unknown one would throw a RangeError). */
function knownZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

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
  // Reset times are written in the reading's time zone when the runtime knows it, else the owner's.
  const tz = knownZone(usage.today.timeZone) ? usage.today.timeZone : fallbackTimeZone;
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
