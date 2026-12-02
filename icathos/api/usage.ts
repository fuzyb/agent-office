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

import type { DataOrigin, DistrictId, Iso, Provider, ProviderUsage, TaskId, TodayShare, UsageWindow, WorkerId } from './model.js';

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

// ── The ledger (Stage 4, S4-L3 part 1; icathos/docs/stage4-plan.md §2.2 to §2.4) ─────────────────
//
// What each finished worker turn used, from the office's per-turn records (S4-L1), shown three ways:
// Today (since local midnight), Session (the current 5-hour window) and Weekly (the current weekly
// window), per provider. Rules:
// - Unknown stays unknown (L-3): a turn whose tokens or cost nobody measured is counted as unknown,
//   never as 0, and a total that leaves such turns out says how many (a lower bound). A window
//   with no reported reset time is an unknown window: no rows are placed in it.
// - A turn with no task is listed under "Turns without a task" (L-2), never spread onto a task. A
//   turn whose task the office couldn't tell is listed apart ("task unknown"), never as "no task".
// - A turn counts in the period it ENDED in (a turn spanning midnight is today's).
// - Plan percentages are per account and sampled; they are shown beside the rows, never split per
//   task (Decision 12).
// - The ledger is its own message pair (`ledger-get` / `ledger-view`), versioned on its own like the
//   track stream: part of API v2, and invisible to v1 clients.

/** The ledger messages' version. */
export const LEDGER_VERSION = 1 as const;

export type LedgerPeriod = 'today' | 'session' | 'weekly';
export const LEDGER_PERIODS: readonly LedgerPeriod[] = ['today', 'session', 'weekly'];

/** How a turn ended. `limit` is in the plan (§2.2); the office doesn't report it yet. */
export type TurnOutcome = 'done' | 'stopped' | 'limit' | 'crashed';
export const TURN_OUTCOMES: readonly TurnOutcome[] = ['done', 'stopped', 'limit', 'crashed'];

export interface LedgerTokens {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  /** `null` when not reported (Claude reports none separately). */
  reasoning: number | null;
}

/** One finished worker turn: counts, ids and times only (never a prompt, message or name). */
export interface LedgerTurn {
  turnId: string;
  workerId: WorkerId;
  provider: Provider;
  /** The account it ran on; `null` for the office's own. */
  account: string | null;
  district: DistrictId | null;
  /** The task it served when it started; `null`: none (see `taskKnown`). */
  taskId: TaskId | null;
  /** `false` when the office couldn't tell: then it is never shown as "no task". */
  taskKnown: boolean;
  startedAt: Iso;
  endedAt: Iso;
  /** `null`: not measured. */
  tokens: LedgerTokens | null;
  model: string | null;
  /** Claude's is an estimate (API-equivalent prices); Codex reports none (`null`). */
  costUsdEstimate: number | null;
  outcome: TurnOutcome;
}

export const MAX_LEDGER_ID = 200;
const isLedgerId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_LEDGER_ID;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isTime = (v: unknown): v is Iso => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));

/** Why a turn record is not a true one, or null. */
export function ledgerTurnProblem(t: LedgerTurn): string | null {
  if (!isLedgerId(t.turnId) || !isLedgerId(t.workerId)) return 'a turn needs its id and its worker';
  if (t.provider !== 'claude' && t.provider !== 'codex') return `unknown provider ${String(t.provider)}`;
  for (const v of [t.account, t.district, t.taskId, t.model]) if (v !== null && !isLedgerId(v)) return 'bad id';
  if (typeof t.taskKnown !== 'boolean' || (!t.taskKnown && t.taskId !== null)) return 'a task is known when one is named';
  if (!isTime(t.startedAt) || !isTime(t.endedAt) || Date.parse(t.endedAt) < Date.parse(t.startedAt)) return 'a turn ends after it starts';
  if (t.tokens !== null) {
    const k = t.tokens;
    if (typeof k !== 'object' || ![k.input, k.cachedInput, k.cacheWrite, k.output].every(isCount) || !(k.reasoning === null || isCount(k.reasoning))) return 'bad token counts';
  }
  if (t.costUsdEstimate !== null && !(typeof t.costUsdEstimate === 'number' && Number.isFinite(t.costUsdEstimate) && t.costUsdEstimate >= 0)) return 'bad cost';
  if (t.provider === 'codex' && t.costUsdEstimate !== null) return 'Codex reports no cost';
  if (!TURN_OUTCOMES.includes(t.outcome)) return `unknown outcome ${String(t.outcome)}`;
  return null;
}

/** What a set of turns used. */
export interface LedgerTotals {
  turns: number;
  /** The sum over the turns whose tokens were measured; `null` when there are turns and none was. */
  tokens: LedgerTokens | null;
  /** Turns whose tokens weren't measured, left out of `tokens` (more than 0: `tokens` is a lower bound). */
  tokensUnknownTurns: number;
  /** The sum of the known estimates; `null` when nothing here reports a cost (Codex: "not reported"). */
  costUsdEstimate: number | null;
  /** Turns with no cost, left out of `costUsdEstimate` (more than 0: a lower bound). */
  costUnknownTurns: number;
}

export interface LedgerTaskRow {
  taskId: TaskId;
  district: DistrictId | null;
  /** The workers whose turns these were, by id. */
  workers: WorkerId[];
  totals: LedgerTotals;
}

export interface LedgerDistrictRow {
  /** `null`: turns the office placed on no floor. */
  district: DistrictId | null;
  totals: LedgerTotals;
  byTask: LedgerTaskRow[];
  withoutTask: LedgerTotals;
  taskUnknown: LedgerTotals;
}

export interface LedgerRows {
  totals: LedgerTotals;
  /** By task id. */
  byTask: LedgerTaskRow[];
  /** "Turns without a task" (L-2): the office knows the turn served no task. */
  withoutTask: LedgerTotals;
  /** The office couldn't tell which task (never shown as "no task"). */
  taskUnknown: LedgerTotals;
  /** By district (`null` last), each with its own tasks: the Weekly tab's rows. */
  byDistrict: LedgerDistrictRow[];
}

export interface LedgerWindow {
  /** `null`: the window is unknown (see `unknownReason`). */
  start: Iso | null;
  end: Iso;
  unknownReason: string | null;
}

/** The plan figure beside the rows: today's share of the weekly limit, or the window's own %. */
export type LedgerPlan =
  | { kind: 'today'; readout: TodayReadout }
  | { kind: 'window'; readout: WindowReadout };

export interface ProviderLedger {
  provider: Provider;
  window: LedgerWindow;
  /** `null` when no rows can be shown: see `rowsUnknownReason`. */
  rows: LedgerRows | null;
  rowsUnknownReason: string | null;
  /**
   * `true` when the records start after the window does, so turns before them are missing and every
   * total is a lower bound.
   */
  partial: boolean;
  plan: LedgerPlan;
}

export interface LedgerView {
  ledgerVersion: typeof LEDGER_VERSION;
  period: LedgerPeriod;
  generatedAt: Iso;
  timeZone: string;
  origin: DataOrigin;
  /** Claude, then Codex. */
  providers: ProviderLedger[];
}

/** What the ledger is computed from. */
export interface LedgerInput {
  period: LedgerPeriod;
  nowMs: number;
  /** The owner's IANA zone, for "today". */
  timeZone: string;
  origin: DataOrigin;
  /** The turn records; `null`: not in the feed (no per-turn records yet). */
  turns: readonly LedgerTurn[] | null;
  /** The earliest time the records cover (the oldest kept month); `null` when unknown. */
  recordsSince: Iso | null;
  /** The v1 usage readings, for the windows and the plan figures. */
  usage: readonly ProviderUsage[];
}

const SESSION_MS = 5 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const UNKNOWN_READING: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };

function totalsOf(turns: readonly LedgerTurn[], provider: Provider): LedgerTotals {
  const measured = turns.filter((t) => t.tokens !== null);
  const priced = turns.filter((t) => t.costUsdEstimate !== null);
  const sum = (f: (k: LedgerTokens) => number) => measured.reduce((n, t) => n + f(t.tokens!), 0);
  const withReasoning = measured.filter((t) => t.tokens!.reasoning !== null);
  // No turns at all is a measured nothing; turns none of which was measured is unknown.
  const tokens: LedgerTokens | null = turns.length > 0 && measured.length === 0 ? null : {
    input: sum((k) => k.input), cachedInput: sum((k) => k.cachedInput), cacheWrite: sum((k) => k.cacheWrite), output: sum((k) => k.output),
    reasoning: withReasoning.length ? withReasoning.reduce((n, t) => n + (t.tokens!.reasoning as number), 0) : null,
  };
  // Codex reports no cost at all: "not reported", even for no turns. Claude: the sum of the estimates it has.
  const cost = provider === 'codex' || (turns.length > 0 && priced.length === 0) ? null : priced.reduce((n, t) => n + (t.costUsdEstimate as number), 0);
  return {
    turns: turns.length, tokens, tokensUnknownTurns: turns.length - measured.length,
    costUsdEstimate: cost === null ? null : Math.round(cost * 1e6) / 1e6, costUnknownTurns: turns.length - priced.length,
  };
}

function taskRows(turns: readonly LedgerTurn[], provider: Provider): LedgerTaskRow[] {
  const byTask = new Map<string, LedgerTurn[]>();
  for (const t of turns) if (t.taskId !== null) byTask.set(t.taskId, [...(byTask.get(t.taskId) ?? []), t]);
  return [...byTask.keys()].sort().map((taskId) => {
    const list = byTask.get(taskId)!;
    return {
      taskId,
      district: list[list.length - 1].district,
      workers: [...new Set(list.map((t) => t.workerId))].sort(),
      totals: totalsOf(list, provider),
    };
  });
}

function rowsOf(turns: readonly LedgerTurn[], provider: Provider): LedgerRows {
  const withoutTask = turns.filter((t) => t.taskKnown && t.taskId === null);
  const taskUnknown = turns.filter((t) => !t.taskKnown);
  const districts = [...new Set(turns.map((t) => t.district))].sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0));
  return {
    totals: totalsOf(turns, provider),
    byTask: taskRows(turns, provider),
    withoutTask: totalsOf(withoutTask, provider),
    taskUnknown: totalsOf(taskUnknown, provider),
    byDistrict: districts.map((district) => {
      const here = turns.filter((t) => t.district === district);
      return {
        district,
        totals: totalsOf(here, provider),
        byTask: taskRows(here, provider),
        withoutTask: totalsOf(here.filter((t) => t.taskKnown && t.taskId === null), provider),
        taskUnknown: totalsOf(here.filter((t) => !t.taskKnown), provider),
      };
    }),
  };
}

/** The window a period covers for one provider, at `nowMs`. */
export function ledgerWindow(period: LedgerPeriod, u: ProviderUsage | undefined, nowMs: number, timeZone: string): LedgerWindow {
  const end = new Date(nowMs).toISOString();
  if (period === 'today') return { start: new Date(startOfLocalDay(nowMs, timeZone)).toISOString(), end, unknownReason: null };
  const reading = period === 'session' ? u?.session : u?.weekly;
  const name = period === 'session' ? 'the 5-hour window' : 'the weekly window';
  if (!reading || reading.resetsAt === null) return { start: null, end, unknownReason: `No reset time has been reported for ${name}.` };
  const resets = Date.parse(reading.resetsAt);
  if (!Number.isFinite(resets)) return { start: null, end, unknownReason: `The reset time reported for ${name} can't be read.` };
  if (resets <= nowMs) return { start: null, end, unknownReason: `The last reading of ${name} is from a window that has already reset.` };
  return { start: new Date(resets - (period === 'session' ? SESSION_MS : WEEK_MS)).toISOString(), end, unknownReason: null };
}

/** The ledger for one period: per provider, its window, its rows and its plan figure. Pure. */
export function computeLedgerView(input: LedgerInput): LedgerView {
  const { period, nowMs, timeZone } = input;
  const since = input.recordsSince !== null ? Date.parse(input.recordsSince) : NaN;
  const providers = (['claude', 'codex'] as Provider[]).map((provider): ProviderLedger => {
    const u = input.usage.find((x) => x.provider === provider);
    const window = ledgerWindow(period, u, nowMs, timeZone);
    const staleAfterMs = u?.staleAfterMs ?? 10 * 60 * 1000;
    const plan: LedgerPlan = period === 'today'
      ? { kind: 'today', readout: u ? describeToday(u.today, nowMs, staleAfterMs) : { status: 'unknown', usedPct: null, lowerBound: false, ageMs: null, reason: 'No usage has been reported.' } }
      : { kind: 'window', readout: describeWindow((period === 'session' ? u?.session : u?.weekly) ?? UNKNOWN_READING, nowMs, staleAfterMs) };
    if (input.turns === null) return { provider, window, rows: null, rowsUnknownReason: 'Per-turn records are not in the feed yet.', partial: false, plan };
    if (window.start === null) return { provider, window, rows: null, rowsUnknownReason: window.unknownReason, partial: false, plan };
    const start = Date.parse(window.start);
    const inWindow = input.turns.filter((t) => t.provider === provider && Date.parse(t.endedAt) >= start && Date.parse(t.endedAt) <= nowMs);
    return { provider, window, rows: rowsOf(inWindow, provider), rowsUnknownReason: null, partial: !(Number.isFinite(since) && since <= start), plan };
  });
  return { ledgerVersion: LEDGER_VERSION, period, generatedAt: new Date(nowMs).toISOString(), timeZone, origin: input.origin, providers };
}

/** Client → server: ask for one period's ledger. */
export type LedgerClientMessage = { type: 'ledger-get'; id: string; ledgerVersion: number; period: LedgerPeriod };

/** Server → client. A v1 or track client ignores both. */
export type LedgerServerMessage =
  | { type: 'ledger-view'; id: string; view: LedgerView }
  | { type: 'ledger-error'; id: string | null; code: 'unsupported-version' | 'invalid-message' | 'not-available'; message: string };

/** An untrusted ledger client message, validated; null when it is not one. Unknown fields are dropped. */
export function parseLedgerClientMessage(v: unknown): LedgerClientMessage | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  if (m.type !== 'ledger-get' || !isLedgerId(m.id) || typeof m.ledgerVersion !== 'number') return null;
  if (!LEDGER_PERIODS.includes(m.period as LedgerPeriod)) return null;
  return { type: 'ledger-get', id: m.id, ledgerVersion: m.ledgerVersion, period: m.period as LedgerPeriod };
}

export function ledgerGet(id: string, period: LedgerPeriod): LedgerClientMessage {
  return { type: 'ledger-get', id, ledgerVersion: LEDGER_VERSION, period };
}
