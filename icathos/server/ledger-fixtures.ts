// FIXTURE DATA for the ledger (Stage 4, S4-L3 part 1). Office turn records, in the shape fuzyb/agent-office#61
// writes, for building the Ledger panel without a live office. Nothing here is a real turn, worker, task or
// reading: the ids are the v1 fixtures' (fx-*), and the view is labelled `origin.kind: 'fixture'`.
//
// One record for each case the panel must show: turns on tasks; a turn without a task (L-2); a turn whose task
// the office couldn't tell; a turn whose tokens nobody measured (L-3); Codex turns with no cost; a turn from
// yesterday (Weekly only); one from last week (in none); and three lines that aren't true records (skipped).

import type { ProviderUsage } from '../api/model.js';
import { computeTodayShare, type LedgerTurn } from '../api/usage.js';
import { FIXTURE_ORIGIN } from './fake-adapter.js';
import { ledgerTurnsFromRecords, type LedgerSource } from './ledger.js';
import type { OfficeTurnRecord } from './ledger-records.js';

/** The fixtures' "now": 10:00 in New York. */
export const FIXTURE_LEDGER_NOW = Date.parse('2026-12-02T15:00:00.000Z');
export const FIXTURE_LEDGER_TZ = 'America/New_York';
/** The oldest kept month the records cover. */
export const FIXTURE_LEDGER_SINCE = '2026-09-01T00:00:00.000Z';

const M = 60_000;
const H = 60 * M;
const N = FIXTURE_LEDGER_NOW;
const toks = (input: number, cachedInput: number, cacheWrite: number, output: number, reasoning: number | null = null) => ({ input, cachedInput, cacheWrite, output, reasoning });

function rec(p: Partial<OfficeTurnRecord> & Pick<OfficeTurnRecord, 'turnId' | 'startedAt' | 'endedAt'>): OfficeTurnRecord {
  return {
    v: 1, workerId: 'fx-builder', provider: 'claude', account: null, district: 'icathos', taskId: 'fx-t2', taskKnown: true,
    tokens: null, model: 'claude-opus-5-5', costUsdEstimate: null, costKnown: false, planAt: { start: null, end: null }, outcome: 'done', ...p,
  };
}

export const FIXTURE_TURN_RECORDS: readonly unknown[] = [
  rec({ turnId: 'fx-turn-1', startedAt: N - 50 * M, endedAt: N - 30 * M, tokens: toks(1200, 30000, 2000, 900), costUsdEstimate: 0.42, costKnown: true }),
  rec({ turnId: 'fx-turn-2', startedAt: N - 260 * M, endedAt: N - 4 * H, tokens: toks(800, 20000, 1500, 600), costUsdEstimate: 0.31, costKnown: true }),
  rec({ turnId: 'fx-turn-3', workerId: 'fx-chief', taskId: 'fx-t1', startedAt: N - 70 * M, endedAt: N - H, tokens: toks(500, 9000, 0, 400), costUsdEstimate: 0.12, costKnown: true, outcome: 'stopped' }),
  // L-2: the office knows this turn served no task.
  rec({ turnId: 'fx-turn-4', taskId: null, startedAt: N - 130 * M, endedAt: N - 2 * H, tokens: toks(300, 4000, 0, 150), costUsdEstimate: 0.05, costKnown: true }),
  // The office couldn't tell its task, and its tokens weren't measured (its process died): unknown, never 0.
  rec({ turnId: 'fx-turn-5', workerId: 'fx-designer', taskId: null, taskKnown: false, startedAt: N - 25 * M, endedAt: N - 20 * M, outcome: 'crashed' }),
  // Yesterday evening in New York: Weekly only.
  rec({ turnId: 'fx-turn-6', startedAt: Date.parse('2026-12-01T19:40:00.000Z'), endedAt: Date.parse('2026-12-01T20:00:00.000Z'), tokens: toks(1000, 15000, 800, 700), costUsdEstimate: 0.5, costKnown: true }),
  // Codex: tokens with reasoning, and no cost reported.
  rec({ turnId: 'fx-turn-7', workerId: 'fx-reviewer', provider: 'codex', taskId: 'fx-t4', model: 'gpt-5.5-codex', startedAt: N - 40 * M, endedAt: N - 15 * M, tokens: toks(2500, 12000, 0, 700, 350) }),
  rec({ turnId: 'fx-turn-8', workerId: 'fx-reviewer', provider: 'codex', district: 'galexii', taskId: 'fx-t6', model: 'gpt-5.5-codex', startedAt: Date.parse('2026-11-28T14:00:00.000Z'), endedAt: Date.parse('2026-11-28T15:00:00.000Z'), tokens: toks(1800, 6000, 0, 500, 120) }),
  // Last week: in no current window.
  rec({ turnId: 'fx-turn-9', startedAt: Date.parse('2026-11-20T14:00:00.000Z'), endedAt: Date.parse('2026-11-20T15:00:00.000Z'), tokens: toks(100, 0, 0, 100), costUsdEstimate: 0.01, costKnown: true }),
  // Not true records, skipped: a provider Icathos doesn't show, an end before its start, and a turn written twice.
  rec({ turnId: 'fx-turn-10', provider: 'custom', startedAt: N - 3 * H, endedAt: N - 2 * H }),
  rec({ turnId: 'fx-turn-11', startedAt: N - H, endedAt: N - 2 * H }),
  rec({ turnId: 'fx-turn-1', startedAt: N - 50 * M, endedAt: N - 30 * M, tokens: toks(1200, 30000, 2000, 900), costUsdEstimate: 0.42, costKnown: true }),
];

const reading = (kind: 'provider', label: string) => ({ kind, label });
const CLAUDE_SOURCE = reading('provider', "Claude Code's plan limits (get_usage) (FIXTURE)");
const CODEX_SOURCE = reading('provider', 'Codex account/rateLimits/read (FIXTURE)');
const claudeWeeklyReset = '2026-12-06T05:00:00.000Z';
const codexWeeklyReset = '2026-12-04T00:00:00.000Z';

/** The v1 usage readings the fixtures' windows and plan figures come from. Codex reports no 5-hour reset time. */
export function fixtureLedgerUsage(): ProviderUsage[] {
  const observed = new Date(N - 2 * M).toISOString();
  return [
    {
      provider: 'claude', staleAfterMs: 10 * M,
      session: { usedPct: 34, resetsAt: new Date(N + 2 * H).toISOString(), observedAt: observed, source: CLAUDE_SOURCE },
      weekly: { usedPct: 22, resetsAt: claudeWeeklyReset, observedAt: observed, source: CLAUDE_SOURCE },
      today: computeTodayShare([
        { observedAt: '2026-12-02T04:55:00.000Z', usedPct: 16, resetsAt: claudeWeeklyReset },
        { observedAt: observed, usedPct: 22, resetsAt: claudeWeeklyReset },
      ], N, FIXTURE_LEDGER_TZ),
    },
    {
      provider: 'codex', staleAfterMs: 10 * M,
      session: { usedPct: 12, resetsAt: null, observedAt: new Date(N - 5 * M).toISOString(), source: CODEX_SOURCE },
      weekly: { usedPct: 40, resetsAt: codexWeeklyReset, observedAt: new Date(N - 5 * M).toISOString(), source: CODEX_SOURCE },
      today: computeTodayShare([{ observedAt: new Date(N - 5 * M).toISOString(), usedPct: 40, resetsAt: codexWeeklyReset }], N, FIXTURE_LEDGER_TZ),
    },
  ];
}

/** The fixture turns, as the API sees them (after the records are checked). */
export function fixtureLedgerTurns(): { turns: LedgerTurn[]; skipped: number } {
  return ledgerTurnsFromRecords(FIXTURE_TURN_RECORDS);
}

/** A ledger source over the fixtures, at the fixtures' "now" unless a test says otherwise. */
export function createFixtureLedgerSource(opts: { now?: () => number; inFeed?: boolean } = {}): LedgerSource {
  return {
    now: opts.now ?? (() => FIXTURE_LEDGER_NOW),
    timeZone: FIXTURE_LEDGER_TZ,
    origin: FIXTURE_ORIGIN,
    records: () => (opts.inFeed === false ? null : { turns: fixtureLedgerTurns().turns, since: FIXTURE_LEDGER_SINCE }),
    usage: fixtureLedgerUsage,
  };
}
