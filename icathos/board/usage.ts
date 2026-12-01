// What a provider's usage bars say, following the Backend contract's rules (icathos/api/usage.ts,
// describeWindow / describeToday in PR #21; this module switches to calling them once #21 lands):
//   fresh    the number;
//   stale    the number, greyed, with its age (usage since that reading is missing);
//   reset    the window has reset since the reading, so the old number is not shown: "—", with the reason;
//   unknown  never reported: "—", with the reason. Never a guessed number, never 0%.
// Today's share of the weekly limit is display only. Pure, tested.
import type { Provider, ProviderUsage, UsageWindow } from '../scene/feed/contract.js';

export const WARN_AT = 80;
export const DASH = '—';

export type BarStatus = 'fresh' | 'stale' | 'reset' | 'unknown';

export interface BarView {
  status: BarStatus;
  /** 0..100, or null when nothing is shown (the bar is drawn empty and hatched). */
  pct: number | null;
  /** The number as text: "34%", or "—". */
  text: string;
  /** "resets 3:10 PM", or "" when unknown. */
  resets: string;
  /** "3 h old" for a stale reading, else "". */
  age: string;
  /** Why there is no number, in plain words; "" when there is one. */
  reason: string;
  warn: boolean;
}

export interface UsageView {
  provider: Provider;
  label: string;
  session: BarView;
  weekly: BarView;
  today: BarView;
  /** True when the reading is older than its staleness limit (shown greyed, with its age). */
  stale: boolean;
  /** One line on where the numbers come from and how fresh they are (the bars' tooltip and screen-reader text). */
  note: string;
}

const LABEL: Record<Provider, string> = { claude: 'Claude', codex: 'Codex' };
const none = (reason: string, status: BarStatus = 'unknown'): BarView => ({ status, pct: null, text: DASH, resets: '', age: '', reason, warn: false });

export function clockTime(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(ms);
}

export function ago(seconds: number): string {
  if (seconds < 90) return 'just now';
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 36 * 3600) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

function bar(w: UsageWindow | undefined, nowMs: number, ageSec: number, stale: boolean, timeZone?: string): BarView {
  if (!w || w.usedPct === null || !Number.isFinite(w.usedPct)) return none('Not reported.');
  const resetsMs = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (Number.isFinite(resetsMs) && resetsMs <= nowMs) return none('This window has reset since the last reading; waiting for a new one.', 'reset');
  const pct = Math.min(100, Math.max(0, w.usedPct));
  return {
    status: stale ? 'stale' : 'fresh',
    pct,
    text: `${Math.round(pct)}%`,
    resets: Number.isFinite(resetsMs) ? `resets ${clockTime(resetsMs, timeZone)}` : '',
    age: stale ? ago(ageSec).replace(' ago', ' old') : '',
    reason: '',
    warn: pct >= WARN_AT,
  };
}

export function usageView(provider: Provider, reading: ProviderUsage | undefined, nowMs: number, timeZone?: string): UsageView {
  const label = LABEL[provider];
  if (!reading) {
    const u = none('No reading yet.');
    return { provider, label, session: u, weekly: u, today: u, stale: false, note: `${label} usage: no reading yet.` };
  }
  const readMs = reading.readAt ? Date.parse(reading.readAt) : NaN;
  if (!Number.isFinite(readMs)) {
    const u = none(`Not reported (${reading.source}).`);
    return { provider, label, session: u, weekly: u, today: u, stale: false, note: `${label} usage: unknown, ${reading.source}.` };
  }
  const ageSec = Math.max(0, (nowMs - readMs) / 1000);
  const stale = ageSec > reading.staleAfterSec;
  const today = reading.todayShareOfWeeklyPct;
  return {
    provider,
    label,
    session: bar(reading.session, nowMs, ageSec, stale, timeZone),
    weekly: bar(reading.weekly, nowMs, ageSec, stale, timeZone),
    today:
      today === null || !Number.isFinite(today)
        ? none('Not measured.')
        : { status: stale ? 'stale' : 'fresh', pct: Math.min(100, Math.max(0, today)), text: `${Math.round(today)}%`, resets: '', age: stale ? ago(ageSec).replace(' ago', ' old') : '', reason: '', warn: false },
    stale,
    note: `${label} usage: ${stale ? `stale, last read ${ago(ageSec)}` : `read ${ago(ageSec)}`} (${reading.source}). Today's share of the weekly limit is display only.`,
  };
}
