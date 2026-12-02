// The ledger's server side (Stage 4, S4-L3 part 1): the office's per-turn records turned into the API's
// `LedgerTurn`s, and the `ledger-get` → `ledger-view` answer. Read-only: nothing here writes, runs or sends
// anything, and nothing reads a file (whoever owns the files hands the records over).
//
// The records are untrusted input (lines of a file on disk): each one is checked, and one that isn't a true
// record is skipped and counted, never repaired. Turns of providers Icathos doesn't show (only Claude and
// Codex) are skipped the same way.

import type { DataOrigin, Iso, Provider, ProviderUsage } from '../api/model.js';
import {
  LEDGER_VERSION, computeLedgerView, ledgerTurnProblem, parseLedgerClientMessage,
  type LedgerServerMessage, type LedgerTurn,
} from '../api/usage.js';
import type { OfficeTurnRecord } from './ledger-records.js';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The latest time a JavaScript Date can hold (8.64e15 ms); past it, `toISOString()` throws. */
const MAX_DATE_MS = 8.64e15;
const isMs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= MAX_DATE_MS;
const iso = (ms: number): Iso => new Date(ms).toISOString();

/** One office turn record as the API's `LedgerTurn`, or null when it isn't a true one (or not Claude or Codex). */
export function ledgerTurnFromRecord(v: unknown): LedgerTurn | null {
  if (!isObj(v) || v.v !== 1 || !isMs(v.startedAt) || !isMs(v.endedAt)) return null;
  const r = v as unknown as OfficeTurnRecord;
  const k = r.tokens;
  if (k !== null && !isObj(k)) return null;
  // costKnown and the cost must agree; a record that says otherwise isn't a true one.
  if (typeof r.costKnown !== 'boolean' || r.costKnown !== (r.costUsdEstimate !== null)) return null;
  const turn: LedgerTurn = {
    // A provider Icathos doesn't show (only Claude and Codex) is refused by ledgerTurnProblem below.
    turnId: r.turnId, workerId: r.workerId, provider: r.provider as Provider, account: r.account, district: r.district,
    taskId: r.taskId, taskKnown: r.taskKnown, startedAt: iso(r.startedAt), endedAt: iso(r.endedAt),
    tokens: k === null ? null : { input: k.input, cachedInput: k.cachedInput, cacheWrite: k.cacheWrite, output: k.output, reasoning: k.reasoning },
    model: r.model, costUsdEstimate: r.costUsdEstimate, outcome: r.outcome,
  };
  return ledgerTurnProblem(turn) === null ? turn : null;
}

/** Every record that is a true one, oldest end first; `skipped` counts the rest. A turn id seen twice is kept once. */
export function ledgerTurnsFromRecords(records: readonly unknown[]): { turns: LedgerTurn[]; skipped: number } {
  const seen = new Set<string>();
  const turns: LedgerTurn[] = [];
  let skipped = 0;
  for (const r of records) {
    const t = ledgerTurnFromRecord(r);
    if (!t || seen.has(t.turnId)) {
      skipped++;
      continue;
    }
    seen.add(t.turnId);
    turns.push(t);
  }
  turns.sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt) || (a.turnId < b.turnId ? -1 : 1));
  return { turns, skipped };
}

/** Where the ledger's facts come from. */
export interface LedgerSource {
  now(): number;
  timeZone: string;
  origin: DataOrigin;
  /** The turn records and the earliest time they cover; `null`: no per-turn records in the feed. */
  records(): { turns: readonly LedgerTurn[]; since: Iso | null } | null;
  /** The v1 usage readings (windows, reset times, today's share). */
  usage(): readonly ProviderUsage[];
}

/** Answer one untrusted ledger message. */
export function handleLedgerMessage(source: LedgerSource, raw: unknown): LedgerServerMessage[] {
  const msg = parseLedgerClientMessage(raw);
  const id = typeof (raw as { id?: unknown } | null)?.id === 'string' ? ((raw as { id: string }).id).slice(0, 200) : null;
  if (!msg) return [{ type: 'ledger-error', id, code: 'invalid-message', message: 'Not a valid ledger message.' }];
  if (msg.ledgerVersion !== LEDGER_VERSION) {
    return [{ type: 'ledger-error', id: msg.id, code: 'unsupported-version', message: `Server speaks ledger v${LEDGER_VERSION}, client sent v${msg.ledgerVersion}.` }];
  }
  const recs = source.records();
  const view = computeLedgerView({
    period: msg.period, nowMs: source.now(), timeZone: source.timeZone, origin: source.origin,
    turns: recs ? recs.turns : null, recordsSince: recs ? recs.since : null, usage: source.usage(),
  });
  return [{ type: 'ledger-view', id: msg.id, view }];
}
