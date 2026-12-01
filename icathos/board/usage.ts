// What a provider's usage bars say. Unknown or stale readings are shown as unknown, never invented: a value
// that is missing stays missing, and a reading older than its own staleness limit shows no numbers at all,
// only when it was last read. Today's share of the weekly limit is display only. Pure, tested.
import type { Provider, ProviderUsage, UsageWindow } from '../scene/feed/contract.js';

export const WARN_AT = 80;

export interface BarView {
  /** 0..100, or null when unknown (the bar is drawn empty and hatched). */
  pct: number | null;
  /** The number as text: "34%" or "unknown". */
  text: string;
  /** "resets 3:10 PM", or "" when unknown. */
  resets: string;
  warn: boolean;
}

export interface UsageView {
  provider: Provider;
  label: string;
  session: BarView;
  weekly: BarView;
  today: BarView;
  /** True when the reading is too old to show. */
  stale: boolean;
  /** One line on where the numbers come from and how fresh they are (the bars' tooltip and screen-reader text). */
  note: string;
}

const LABEL: Record<Provider, string> = { claude: 'Claude', codex: 'Codex' };
const UNKNOWN: BarView = { pct: null, text: 'unknown', resets: '', warn: false };

export function clockTime(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(ms);
}

export function ago(seconds: number): string {
  if (seconds < 90) return 'just now';
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 36 * 3600) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

function bar(w: UsageWindow | undefined, timeZone?: string): BarView {
  if (!w || w.usedPct === null || !Number.isFinite(w.usedPct)) return UNKNOWN;
  const pct = Math.min(100, Math.max(0, w.usedPct));
  const resetsMs = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  return { pct, text: `${Math.round(pct)}%`, resets: Number.isFinite(resetsMs) ? `resets ${clockTime(resetsMs, timeZone)}` : '', warn: pct >= WARN_AT };
}

export function usageView(provider: Provider, reading: ProviderUsage | undefined, nowMs: number, timeZone?: string): UsageView {
  const label = LABEL[provider];
  if (!reading) return { provider, label, session: UNKNOWN, weekly: UNKNOWN, today: UNKNOWN, stale: false, note: `${label} usage: no reading yet.` };
  const readMs = reading.readAt ? Date.parse(reading.readAt) : NaN;
  if (!Number.isFinite(readMs)) return { provider, label, session: UNKNOWN, weekly: UNKNOWN, today: UNKNOWN, stale: false, note: `${label} usage: never read (${reading.source}).` };
  const age = Math.max(0, (nowMs - readMs) / 1000);
  if (age > reading.staleAfterSec) {
    return { provider, label, session: UNKNOWN, weekly: UNKNOWN, today: UNKNOWN, stale: true, note: `${label} usage: stale, last read ${ago(age)} (${reading.source}).` };
  }
  const today = reading.todayShareOfWeeklyPct;
  return {
    provider,
    label,
    session: bar(reading.session, timeZone),
    weekly: bar(reading.weekly, timeZone),
    today: today === null || !Number.isFinite(today) ? UNKNOWN : { pct: Math.min(100, Math.max(0, today)), text: `${Math.round(today)}%`, resets: '', warn: false },
    stale: false,
    note: `${label} usage: read ${ago(age)} (${reading.source}). Today's share of the weekly limit is display only.`,
  };
}
