// What the Ledger panel shows, worked out from the API's `LedgerView` only (the `ledger-view` answer,
// icathos/api/usage.ts). Pure, no DOM.
//
// Unknown is said as unknown, with its reason, and never as 0 or $0 (L-3):
// - a total that leaves out unmeasured turns is shown as "≥ N", with how many were left out;
// - turns none of which was measured show "—";
// - Codex cost is "not reported";
// - a window without a reset time has no rows, only its reason.
// Turns without a task have their own row (L-2), and so do turns whose task the office couldn't tell.
// Names (task titles, unit names) come from the host's v1 snapshot; without one, the id is shown.
import type { Provider } from '../../api/model.js';
import type { LedgerPeriod, LedgerPlan, LedgerTotals, LedgerTaskRow, LedgerView, LedgerWindow, ProviderLedger } from '../../api/usage.js';

export type Tone = 'good' | 'warn' | 'quiet';

/** One period's state on the panel: the server's view, still being asked, or not available (with why). */
export type LedgerState =
  | { kind: 'view'; view: LedgerView }
  | { kind: 'loading' }
  | { kind: 'unavailable'; reason: string };

/** Display names from the host's v1 snapshot; anything missing is shown by its id. */
export interface LedgerNames {
  tasks?: Readonly<Record<string, string>>;
  workers?: Readonly<Record<string, string>>;
  districts?: Readonly<Record<string, string>>;
}

export interface Cell {
  text: string;
  /** The exact figure or the reason, for the tooltip. */
  title: string;
  tone: Tone | null;
}

export interface RowView {
  key: string;
  kind: 'task' | 'without' | 'unknown' | 'district';
  /** Indented under a district (Weekly). */
  nested: boolean;
  label: string;
  /** Unit names, or what the row means. */
  sub: string | null;
  turns: Cell;
  tokensIn: Cell;
  tokensOut: Cell;
  cost: Cell;
}

export interface Tile {
  label: string;
  value: Cell;
  note: string | null;
}

export interface ProviderCardView {
  provider: Provider;
  name: string;
  window: string;
  /** The window's reason when it is unknown; `null` when known. */
  windowUnknown: string | null;
  plan: { label: string; value: Cell; note: string | null };
  tiles: Tile[] | null;
  notes: string[];
  rows: RowView[] | null;
  /** Why there are no rows (unknown window, not in the feed). */
  rowsUnknown: string | null;
  /** A known window in which no turn ended. */
  empty: string | null;
}

export interface LedgerPanelView {
  period: LedgerPeriod;
  title: string;
  tabs: { period: LedgerPeriod; label: string; selected: boolean }[];
  asOf: string;
  /** Loading or unavailable, said plainly; `null` when a view is shown. */
  message: { title: string; text: string } | null;
  providers: ProviderCardView[];
  fixture: string | null;
}

export const PERIODS: readonly LedgerPeriod[] = ['today', 'session', 'weekly'];
export const PERIOD_LABEL: Readonly<Record<LedgerPeriod, string>> = { today: 'Today', session: 'Session', weekly: 'Weekly' };
export const BACK_UNAVAILABLE = 'There is no map to go back to in this preview.';
const PROVIDER_NAME: Readonly<Record<Provider, string>> = { claude: 'Claude', codex: 'Codex' };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const int = (n: number) => new Intl.NumberFormat('en-US').format(n);

function clock(iso: string | null, timeZone: string, withDay = false): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return 'unknown';
  const d = new Date(t);
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(d);
  if (!withDay) return time;
  const day = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(d);
  return `${day}, ${time}`;
}

function day(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(Date.parse(iso)));
}

function age(ms: number | null): string {
  if (ms === null) return '';
  const min = Math.round(ms / 60_000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`;
}

const sumIn = (t: LedgerTotals) => (t.tokens ? t.tokens.input + t.tokens.cachedInput + t.tokens.cacheWrite : null);

/** A token figure: "—" when nothing was measured, "≥ N" when some turns were left out. */
function tokensCell(n: number | null, totals: LedgerTotals, what: string): Cell {
  if (totals.turns === 0) return { text: '0', title: `No turns: 0 ${what}`, tone: null };
  if (n === null) return { text: '—', title: `Not measured: ${plural(totals.tokensUnknownTurns, 'turn')} without token counts`, tone: 'quiet' };
  if (totals.tokensUnknownTurns > 0) return { text: `≥ ${int(n)}`, title: `${int(n)} ${what}, plus ${plural(totals.tokensUnknownTurns, 'turn')} not measured`, tone: 'warn' };
  return { text: int(n), title: `${int(n)} ${what}`, tone: null };
}

function costCell(totals: LedgerTotals, provider: Provider): Cell {
  if (provider === 'codex') return { text: 'not reported', title: 'Codex reports no cost', tone: 'quiet' };
  const c = totals.costUsdEstimate;
  if (c === null) return { text: '—', title: `No estimate: ${plural(totals.costUnknownTurns, 'turn')} without one`, tone: 'quiet' };
  const money = c > 0 && c < 0.01 ? '<$0.01' : `$${c.toFixed(2)}`;
  if (totals.costUnknownTurns > 0) return { text: `≥ ${money} est.`, title: `An API-equivalent estimate, plus ${plural(totals.costUnknownTurns, 'turn')} without one`, tone: 'warn' };
  return { text: `${money} est.`, title: "An API-equivalent estimate, not what the plan charges", tone: null };
}

function outCell(totals: LedgerTotals): Cell {
  const cell = tokensCell(totals.tokens ? totals.tokens.output : null, totals, 'output tokens');
  const r = totals.tokens?.reasoning;
  return r === null || r === undefined ? cell : { ...cell, title: `${cell.title}; reasoning ${int(r)}` };
}

function row(key: string, kind: RowView['kind'], nested: boolean, label: string, sub: string | null, t: LedgerTotals, provider: Provider): RowView {
  return {
    key, kind, nested, label, sub,
    turns: { text: int(t.turns), title: plural(t.turns, 'turn'), tone: null },
    tokensIn: tokensCell(sumIn(t), t, 'input tokens (incl. cache)'),
    tokensOut: outCell(t),
    cost: costCell(t, provider),
  };
}

const workersOf = (r: LedgerTaskRow, names: LedgerNames) => r.workers.map((w) => names.workers?.[w] ?? w).join(', ');
const districtName = (d: string | null, names: LedgerNames) => (d === null ? 'No floor' : names.districts?.[d] ?? d);

function rowsFor(period: LedgerPeriod, p: ProviderLedger, names: LedgerNames): RowView[] {
  const r = p.rows!;
  const out: RowView[] = [];
  const tasks = (list: readonly LedgerTaskRow[], nested: boolean, prefix: string) => {
    for (const t of list) out.push(row(`${prefix}task:${t.taskId}`, 'task', nested, names.tasks?.[t.taskId] ?? t.taskId, workersOf(t, names), t.totals, p.provider));
  };
  const loose = (without: LedgerTotals, unknown: LedgerTotals, nested: boolean, prefix: string) => {
    if (without.turns > 0) out.push(row(`${prefix}without`, 'without', nested, 'Turns without a task', 'The office knows these served no task.', without, p.provider));
    if (unknown.turns > 0) out.push(row(`${prefix}unknown`, 'unknown', nested, 'Task unknown', "The office couldn't tell which task.", unknown, p.provider));
  };
  if (period === 'weekly') {
    for (const d of r.byDistrict) {
      const prefix = `district:${d.district ?? '-'}:`;
      out.push(row(`${prefix}head`, 'district', false, districtName(d.district, names), null, d.totals, p.provider));
      tasks(d.byTask, true, prefix);
      loose(d.withoutTask, d.taskUnknown, true, prefix);
    }
  } else {
    tasks(r.byTask, false, '');
    loose(r.withoutTask, r.taskUnknown, false, '');
  }
  return out;
}

function windowText(period: LedgerPeriod, w: LedgerWindow, timeZone: string): string {
  if (w.start === null) return 'Unknown window';
  if (period === 'today') return `Since midnight · ${day(w.start, timeZone)}`;
  const start = Date.parse(w.start);
  const resets = new Date(start + (period === 'session' ? 5 * 3_600_000 : 7 * 24 * 3_600_000)).toISOString();
  return period === 'session'
    ? `From ${clock(w.start, timeZone)} · resets ${clock(resets, timeZone)}`
    : `From ${clock(w.start, timeZone, true)} · resets ${clock(resets, timeZone, true)}`;
}

function planView(period: LedgerPeriod, plan: LedgerPlan, timeZone: string): ProviderCardView['plan'] {
  if (plan.kind === 'today') {
    const r = plan.readout;
    const label = "Today's share of the weekly limit";
    if (r.status === 'unknown' || r.usedPct === null) return { label, value: { text: '—', title: r.reason ?? 'Not measured', tone: 'quiet' }, note: r.reason ?? 'Not measured.' };
    const value = `${r.lowerBound ? '≥ ' : ''}${r.usedPct}%`;
    return { label, value: { text: value, title: r.lowerBound ? 'A lower bound: the first reading came after midnight' : `${r.usedPct}% of the weekly limit since midnight`, tone: r.status === 'stale' ? 'quiet' : null }, note: r.status === 'stale' ? `Stale: last reading ${age(r.ageMs)}` : `Last reading ${age(r.ageMs)}` };
  }
  const r = plan.readout;
  const label = period === 'session' ? '5-hour window used' : 'Weekly limit used';
  if (r.status === 'reset') return { label, value: { text: '—', title: 'The window has reset since the last reading', tone: 'quiet' }, note: 'The window has reset; no reading since.' };
  if (r.status === 'unknown' || r.usedPct === null) return { label, value: { text: '—', title: 'Not reported', tone: 'quiet' }, note: 'Not reported.' };
  const resets = r.resetsAt ? ` · resets ${clock(r.resetsAt, timeZone, period === 'weekly')}` : '';
  return { label, value: { text: `${r.usedPct}%`, title: `${r.usedPct}% of the provider's own window`, tone: r.status === 'stale' ? 'quiet' : null }, note: `${r.status === 'stale' ? 'Stale: last' : 'Last'} reading ${age(r.ageMs)}${resets}` };
}

function providerCard(view: LedgerView, p: ProviderLedger, names: LedgerNames): ProviderCardView {
  const name = PROVIDER_NAME[p.provider];
  const card: ProviderCardView = {
    provider: p.provider, name,
    window: windowText(view.period, p.window, view.timeZone),
    windowUnknown: p.window.start === null ? p.window.unknownReason : null,
    plan: planView(view.period, p.plan, view.timeZone),
    tiles: null, notes: [], rows: null, rowsUnknown: p.rowsUnknownReason, empty: null,
  };
  if (!p.rows) return card;
  const t = p.rows.totals;
  card.tiles = [
    { label: 'Turns', value: { text: int(t.turns), title: plural(t.turns, 'turn'), tone: null }, note: null },
    { label: 'Tokens in', value: tokensCell(sumIn(t), t, 'input tokens (incl. cache)'), note: t.tokens ? `${int(t.tokens.cachedInput)} from the cache` : null },
    { label: 'Tokens out', value: outCell(t), note: t.tokens?.reasoning != null ? `${int(t.tokens.reasoning)} reasoning` : null },
    { label: p.provider === 'codex' ? 'Cost' : 'Est. cost', value: costCell(t, p.provider), note: p.provider === 'codex' ? 'Codex reports no cost' : 'API-equivalent, not the plan price' },
  ];
  if (p.partial) card.notes.push('The records start after this window began: every total here is a lower bound.');
  if (t.tokensUnknownTurns > 0) card.notes.push(`${plural(t.tokensUnknownTurns, 'turn')} had no token count: "≥" marks totals that leave ${t.tokensUnknownTurns === 1 ? 'it' : 'them'} out.`);
  card.rows = rowsFor(view.period, p, names);
  if (t.turns === 0) card.empty = 'No turn ended in this window.';
  return card;
}

/** The panel for `period`, from that period's state (`undefined`: not asked yet, so it is loading). */
export function ledgerPanelView(period: LedgerPeriod, state: LedgerState | undefined, names: LedgerNames = {}): LedgerPanelView {
  const tabs = PERIODS.map((p) => ({ period: p, label: PERIOD_LABEL[p], selected: p === period }));
  const base = { period, title: `Ledger · ${PERIOD_LABEL[period]}`, tabs, asOf: '', providers: [], fixture: null };
  if (!state || state.kind === 'loading') return { ...base, message: { title: 'Asking the office…', text: `The ${PERIOD_LABEL[period].toLowerCase()} ledger hasn't arrived yet.` } };
  if (state.kind === 'unavailable') return { ...base, message: { title: 'The ledger is not available', text: state.reason } };
  const v = state.view;
  return {
    ...base,
    asOf: `As of ${clock(v.generatedAt, v.timeZone)}`,
    message: null,
    providers: v.providers.map((p) => providerCard(v, p, names)),
    fixture: v.origin.kind === 'fixture' ? v.origin.label : null,
  };
}
