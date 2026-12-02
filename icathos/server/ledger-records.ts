// TEMPORARY MIRROR. Types only, logic-free.
//
// The office's per-turn record and plan-reading record, exactly as fuzyb/agent-office#61 (S4-L1) writes them
// to `usage-turns-YYYY-MM.jsonl` and `usage-limits-YYYY-MM.jsonl` (its `TurnRecord` and `PlanReadingRecord`
// in src/server/usage-turns.ts). That PR isn't merged, so this PR doesn't import it and isn't stacked on it.
//
// When fuzyb/agent-office#61 merges, delete this file and import the office's own types instead:
//   import type { TurnRecord, PlanReadingRecord } from '../../src/server/usage-turns.js';
// (a type-only import, which the boundary test allows). The test "the mirror matches the office's TurnRecord…" in
// `icathos/tests/backend/ledger.test.ts` compares these fields with the office's file whenever that file is
// present, so the two can't drift apart unseen.

/** Epoch milliseconds, as the office writes them. */
type Ms = number;

export interface OfficePlanPoint {
  at: Ms;
  windows: { label: string; pct: number; resetsAt?: Ms }[];
}

export interface OfficeTurnRecord {
  v: 1;
  turnId: string;
  workerId: string;
  provider: string | null;
  account: string | null;
  district: string | null;
  taskId: string | null;
  taskKnown: boolean;
  startedAt: Ms;
  endedAt: Ms;
  tokens: { input: number; cachedInput: number; cacheWrite: number; output: number; reasoning: number | null } | null;
  model: string | null;
  costUsdEstimate: number | null;
  costKnown: boolean;
  planAt: { start: OfficePlanPoint | null; end: OfficePlanPoint | null };
  outcome: 'done' | 'stopped' | 'crashed';
}

export interface OfficePlanReadingRecord {
  v: 1;
  provider: string;
  account: string | null;
  at: Ms;
  windows: OfficePlanPoint['windows'];
}
