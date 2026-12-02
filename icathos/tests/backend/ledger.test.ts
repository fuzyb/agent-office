// The ledger (Stage 4, S4-L3 part 1; icathos/docs/stage4-plan.md §2.2 to §2.4): the API's Today, Session and
// Weekly views over the office's per-turn records, the `ledger-get` → `ledger-view` messages, and the fixtures.
// Unknown stays unknown (L-3); a turn with no task shows under "Turns without a task" (L-2). No office, file,
// process or network is used.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_VERSION, type ProviderUsage } from '../../api/model.js';
import { ClientStore } from '../../api/client.js';
import {
  LEDGER_VERSION, computeLedgerView, ledgerGet, ledgerTurnProblem, ledgerWindow, parseLedgerClientMessage,
  type LedgerInput, type LedgerPeriod, type LedgerTotals, type LedgerTurn, type LedgerView,
} from '../../api/usage.js';
import { handleClientMessage } from '../../server/adapter.js';
import { FIXTURE_ORIGIN } from '../../server/fake-adapter.js';
import { createFixtureBackend } from '../../server/fixtures.js';
import { handleLedgerMessage, ledgerTurnFromRecord, ledgerTurnsFromRecords } from '../../server/ledger.js';
import {
  FIXTURE_LEDGER_NOW, FIXTURE_LEDGER_SINCE, FIXTURE_LEDGER_TZ, FIXTURE_TURN_RECORDS, createFixtureLedgerSource, fixtureLedgerTurns, fixtureLedgerUsage,
} from '../../server/ledger-fixtures.js';

const H = 3_600_000;
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function view(period: LedgerPeriod, p: Partial<LedgerInput> = {}): LedgerView {
  return computeLedgerView({
    period, nowMs: FIXTURE_LEDGER_NOW, timeZone: FIXTURE_LEDGER_TZ, origin: FIXTURE_ORIGIN,
    turns: fixtureLedgerTurns().turns, recordsSince: FIXTURE_LEDGER_SINCE, usage: fixtureLedgerUsage(), ...p,
  });
}
const of = (v: LedgerView, provider: 'claude' | 'codex') => v.providers.find((x) => x.provider === provider)!;
const sums = (t: LedgerTotals) => [t.turns, t.tokens?.input ?? null, t.tokens?.output ?? null, t.costUsdEstimate, t.tokensUnknownTurns, t.costUnknownTurns];

test('the fixtures: true office records become turns; the three that are not true records are skipped', () => {
  const { turns, skipped } = fixtureLedgerTurns();
  assert.equal(skipped, 3, 'a provider Icathos does not show, an end before its start, and a turn written twice');
  assert.deepEqual(turns.map((t) => t.turnId), ['fx-turn-9', 'fx-turn-8', 'fx-turn-6', 'fx-turn-2', 'fx-turn-4', 'fx-turn-3', 'fx-turn-1', 'fx-turn-5', 'fx-turn-7'], 'oldest end first');
  assert.ok(turns.every((t) => ledgerTurnProblem(t) === null));
  assert.equal(turns.find((t) => t.turnId === 'fx-turn-1')!.endedAt, new Date(FIXTURE_LEDGER_NOW - H / 2).toISOString(), 'epoch ms become ISO times');
});

test('Today: since local midnight in New York; by provider, then by task; turns without a task apart (L-2); today\'s share of the weekly limit', () => {
  const v = view('today');
  assert.deepEqual([v.ledgerVersion, v.period, v.timeZone, v.origin.kind], [LEDGER_VERSION, 'today', FIXTURE_LEDGER_TZ, 'fixture']);
  assert.deepEqual(v.providers.map((p) => p.provider), ['claude', 'codex']);
  const c = of(v, 'claude');
  assert.deepEqual(c.window, { start: '2026-12-02T05:00:00.000Z', end: '2026-12-02T15:00:00.000Z', unknownReason: null });
  assert.equal(c.partial, false);
  const r = c.rows!;
  // Turns 1 to 5: four measured, one not (fx-turn-5): a lower bound, said so, never a 0 for that turn.
  assert.deepEqual(sums(r.totals), [5, 2800, 2050, 0.9, 1, 1]);
  assert.deepEqual(r.totals.tokens, { input: 2800, cachedInput: 63000, cacheWrite: 3500, output: 2050, reasoning: null });
  assert.deepEqual(r.byTask.map((t) => [t.taskId, t.workers, ...sums(t.totals)]), [
    ['fx-t1', ['fx-chief'], 1, 500, 400, 0.12, 0, 0],
    ['fx-t2', ['fx-builder'], 2, 2000, 1500, 0.73, 0, 0],
  ]);
  assert.deepEqual(sums(r.withoutTask), [1, 300, 150, 0.05, 0, 0], 'L-2: shown under "Turns without a task", not spread onto a task');
  assert.deepEqual(sums(r.taskUnknown), [1, null, null, null, 1, 1], 'the office could not tell its task: apart, and not "no task"');
  assert.deepEqual(c.plan, { kind: 'today', readout: { status: 'fresh', usedPct: 6, lowerBound: false, ageMs: 2 * 60_000, reason: null } });
  const x = of(v, 'codex');
  assert.deepEqual(x.rows!.totals.tokens, { input: 2500, cachedInput: 12000, cacheWrite: 0, output: 700, reasoning: 350 }, 'Codex reasoning is measured');
  assert.deepEqual([x.rows!.totals.costUsdEstimate, x.rows!.totals.costUnknownTurns], [null, 1], 'Codex cost: not reported, never $0');
  assert.equal(x.plan.kind === 'today' && x.plan.readout.status, 'unknown');
  assert.match(x.plan.kind === 'today' ? x.plan.readout.reason ?? '' : '', /need a second/);
});

test('Session: the current 5-hour window from its reset time; no reset time is an unknown window with no rows', () => {
  const v = view('session');
  const c = of(v, 'claude');
  assert.equal(c.window.start, '2026-12-02T12:00:00.000Z', 'resets at 17:00, so it began at 12:00');
  assert.deepEqual(c.rows!.byTask.map((t) => t.taskId), ['fx-t1', 'fx-t2']);
  assert.deepEqual(sums(c.rows!.totals), [4, 2000, 1450, 0.59, 1, 1], 'fx-turn-2 ended at 11:00, before the window');
  assert.deepEqual(c.plan.kind === 'window' && [c.plan.readout.status, c.plan.readout.usedPct], ['fresh', 34]);
  const x = of(v, 'codex');
  assert.deepEqual([x.window.start, x.rows], [null, null]);
  assert.equal(x.rowsUnknownReason, 'No reset time has been reported for the 5-hour window.');
  assert.deepEqual(x.plan.kind === 'window' && [x.plan.readout.status, x.plan.readout.usedPct], ['fresh', 12], 'the % itself is still known');
  // A window that has already reset is not stretched over the next one.
  const later = of(view('session', { nowMs: FIXTURE_LEDGER_NOW + 3 * H }), 'claude');
  assert.deepEqual([later.rows, later.rowsUnknownReason], [null, 'The last reading of the 5-hour window is from a window that has already reset.']);
});

test('Weekly: from the weekly reset minus 7 days; rows by district, then by task; last week is in none', () => {
  const v = view('weekly');
  const c = of(v, 'claude');
  assert.equal(c.window.start, '2026-11-29T05:00:00.000Z');
  assert.deepEqual(sums(c.rows!.totals), [6, 3800, 2750, 1.4, 1, 1], "yesterday's fx-turn-6 is in; fx-turn-9 (Nov 20) is not");
  assert.deepEqual(c.rows!.byDistrict.map((d) => [d.district, d.totals.turns, d.byTask.map((t) => t.taskId), d.withoutTask.turns, d.taskUnknown.turns]), [['icathos', 6, ['fx-t1', 'fx-t2'], 1, 1]]);
  const x = of(v, 'codex');
  assert.equal(x.window.start, '2026-11-27T00:00:00.000Z');
  assert.deepEqual(x.rows!.byDistrict.map((d) => [d.district, d.byTask.map((t) => t.taskId)]), [['galexii', ['fx-t6']], ['icathos', ['fx-t4']]]);
  assert.equal(x.rows!.totals.tokens!.reasoning, 470);
  assert.deepEqual(x.plan.kind === 'window' && x.plan.readout.usedPct, 40);
});

test('unknown stays unknown (L-3): no records in the feed, records that start late, turns none of which was measured', () => {
  for (const period of ['today', 'session', 'weekly'] as const) {
    for (const p of view(period, { turns: null }).providers) {
      assert.equal(p.rows, null, `${period} ${p.provider}`);
      assert.match(p.rowsUnknownReason ?? '', /not in the feed yet|reset time/);
    }
  }
  // Records that only start after the window began: every total there is a lower bound.
  assert.equal(of(view('today', { recordsSince: new Date(FIXTURE_LEDGER_NOW - H).toISOString() }), 'claude').partial, true);
  assert.equal(of(view('today', { recordsSince: null }), 'claude').partial, true, 'when the records start is unknown');
  // Turns, none measured: unknown, never 0.
  const unmeasured = fixtureLedgerTurns().turns.map((t) => ({ ...t, tokens: null, costUsdEstimate: null }));
  const u = of(view('today', { turns: unmeasured }), 'claude').rows!.totals;
  assert.deepEqual([u.turns, u.tokens, u.costUsdEstimate, u.tokensUnknownTurns, u.costUnknownTurns], [5, null, null, 5, 5]);
  // No turns at all in a known window, with the records covering it: a measured nothing.
  const empty = view('today', { turns: [] });
  assert.deepEqual(of(empty, 'claude').rows!.totals, { turns: 0, tokens: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: null }, tokensUnknownTurns: 0, costUsdEstimate: 0, costUnknownTurns: 0 });
  assert.equal(of(empty, 'codex').rows!.totals.costUsdEstimate, null, 'Codex cost stays "not reported" even with no turns');
  // No usage reported at all: the plan figures are unknown, with a reason.
  const bare = view('weekly', { usage: [] });
  assert.ok(bare.providers.every((p) => p.rows === null && p.plan.readout.status === 'unknown'));
  assert.equal(of(view('today', { usage: [] }), 'claude').plan.readout.status, 'unknown');
});

test('a turn counts in the period it ended in: one spanning local midnight is today\'s', () => {
  const t: LedgerTurn = {
    turnId: 'span', workerId: 'w', provider: 'claude', account: null, district: null, taskId: null, taskKnown: true,
    startedAt: '2026-12-02T04:50:00.000Z', endedAt: '2026-12-02T05:10:00.000Z', tokens: null, model: null, costUsdEstimate: null, outcome: 'done',
  };
  assert.equal(of(view('today', { turns: [t] }), 'claude').rows!.totals.turns, 1);
  assert.equal(of(view('today', { turns: [{ ...t, endedAt: '2026-12-02T04:59:59.000Z' }] }), 'claude').rows!.totals.turns, 0);
  assert.deepEqual(of(view('today', { turns: [t] }), 'claude').rows!.byDistrict.map((d) => d.district), [null], 'no floor: its own row');
  assert.deepEqual(ledgerWindow('today', undefined, Date.parse('2026-07-01T03:00:00.000Z'), FIXTURE_LEDGER_TZ).start, '2026-06-30T04:00:00.000Z', 'summer time: midnight is 04:00 UTC');
});

test('records are untrusted: each is checked, and a false one is skipped, never repaired; only counts, ids and times come through', () => {
  const good = { ...(FIXTURE_TURN_RECORDS[0] as Record<string, unknown>) };
  assert.ok(ledgerTurnFromRecord(good));
  for (const [why, bad] of [
    ['another version', { ...good, v: 2 }],
    ['cost said known but missing', { ...good, costUsdEstimate: null }],
    ['cost said unknown but present', { ...good, costKnown: false }],
    ['a negative count', { ...good, tokens: { input: -1, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: null } }],
    ['a count that is not a whole number', { ...good, tokens: { input: 1.5, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: null } }],
    ['a task named but said unknown', { ...good, taskKnown: false }],
    ['no worker', { ...good, workerId: '' }],
    ['a Codex cost', { ...good, provider: 'codex' }],
    ['an unknown outcome', { ...good, outcome: 'exploded' }],
    ['a time that is not epoch ms', { ...good, endedAt: '2026-12-02' }],
    ['not an object', 'fx-turn-1'],
  ] as const) assert.equal(ledgerTurnFromRecord(bad), null, why);
  const t = ledgerTurnFromRecord({ ...good, prompt: 'SECRET prompt', workerName: 'SECRET name', planAt: { start: { at: 1, windows: [{ label: 'SECRET', pct: 1 }] }, end: null } })!;
  assert.equal(JSON.stringify(t).includes('SECRET'), false, 'extra fields and plan points never come through');
  assert.deepEqual(Object.keys(t).sort(), ['account', 'costUsdEstimate', 'district', 'endedAt', 'model', 'outcome', 'provider', 'startedAt', 'taskId', 'taskKnown', 'tokens', 'turnId', 'workerId']);
  assert.deepEqual(ledgerTurnsFromRecords([good, good, null]).skipped, 2, 'a turn written twice counts once');
  // The Scene desk's probe (fuzyb/agent-office#65): a time past the latest JavaScript date (8.64e15 ms) threw a
  // RangeError in toISOString and took the whole batch down. It is a false record: skipped and counted.
  for (const far of [{ ...good, turnId: 'far-start', startedAt: 9_000_000_000_000_000 }, { ...good, turnId: 'far-end', endedAt: 8_640_000_000_000_001 }]) {
    assert.equal(ledgerTurnFromRecord(far), null);
  }
  const batch = ledgerTurnsFromRecords([good, { ...good, turnId: 'far', startedAt: 9_000_000_000_000_000 }]);
  assert.deepEqual([batch.turns.map((x) => x.turnId), batch.skipped], [['fx-turn-1'], 1], 'the true record is kept, the damaged one skipped and counted');
  const lastYear = Date.parse('9999-12-31T23:59:59.999Z');
  assert.ok(ledgerTurnFromRecord({ ...good, startedAt: lastYear - 1000, endedAt: lastYear }), 'a far but writable time is still a time');
  const source = { ...createFixtureLedgerSource(), records: () => ({ turns: ledgerTurnsFromRecords([...FIXTURE_TURN_RECORDS, { ...good, turnId: 'far', endedAt: 9e15 }]).turns, since: FIXTURE_LEDGER_SINCE }) };
  assert.equal(handleLedgerMessage(source, ledgerGet('far', 'weekly'))[0].type, 'ledger-view', 'every view still answers');
});

test('the messages: ledger-get → ledger-view; a wrong version or a bad message is answered with an error; v1 never sees them', () => {
  const source = createFixtureLedgerSource();
  const [ok] = handleLedgerMessage(source, { ...ledgerGet('q1', 'weekly'), extra: 'dropped' });
  assert.equal(ok.type, 'ledger-view');
  assert.deepEqual(ok.type === 'ledger-view' && [ok.id, ok.view.period, ok.view.origin.kind], ['q1', 'weekly', 'fixture']);
  assert.deepEqual(ok.type === 'ledger-view' && ok.view, view('weekly'), 'the same view the API computes');
  assert.deepEqual(handleLedgerMessage(source, { ...ledgerGet('q2', 'today'), ledgerVersion: 2 })[0], { type: 'ledger-error', id: 'q2', code: 'unsupported-version', message: 'Server speaks ledger v1, client sent v2.' });
  for (const bad of [{ type: 'ledger-get', id: 'q3', ledgerVersion: 1, period: 'month' }, { type: 'ledger-get', id: '', ledgerVersion: 1, period: 'today' }, { type: 'ledger-set', id: 'q4' }, null, 'ledger-get']) {
    assert.equal(parseLedgerClientMessage(bad), null, JSON.stringify(bad));
    assert.equal(handleLedgerMessage(source, bad)[0].type, 'ledger-error');
  }
  assert.equal(handleLedgerMessage(source, { type: 'ledger-get', id: 'q3', ledgerVersion: 1, period: 'month' })[0].id, 'q3', 'the error names the request');
  const off = handleLedgerMessage(createFixtureLedgerSource({ inFeed: false }), ledgerGet('q5', 'today'))[0];
  assert.ok(off.type === 'ledger-view' && off.view.providers.every((p) => p.rows === null && p.rowsUnknownReason === 'Per-turn records are not in the feed yet.'));
  // v1: a v1 server refuses a ledger message, and a v1 ClientStore ignores a ledger answer.
  const core = createFixtureBackend();
  assert.equal(handleClientMessage(core, ledgerGet('q6', 'today'))[0].type, 'error');
  const store = new ClientStore({ send: (m) => handleClientMessage(core, m).forEach((x) => store.receive(x)) });
  store.connect();
  const before = store.state;
  store.receive(ok as never);
  assert.equal(store.state, before);
  assert.equal(API_VERSION, 1, 'v1 unchanged');
});

test('read-only and pure: the ledger files load no Node built-in, process, network or office runtime', () => {
  for (const f of ['icathos/api/usage.ts', 'icathos/server/ledger.ts', 'icathos/server/ledger-fixtures.ts', 'icathos/server/ledger-records.ts']) {
    const src = readFileSync(join(root, f), 'utf8');
    for (const banned of ['node:', 'child_process', 'fetch(', 'spawn(', 'writeFile', 'readFile']) assert.equal(src.includes(banned), false, `${f} mentions ${banned}`);
  }
  const records = readFileSync(join(root, 'icathos/server/ledger-records.ts'), 'utf8');
  assert.match(records, /^\/\/ TEMPORARY MIRROR\. Types only, logic-free\./);
  assert.equal(/\b(function|const|let|class)\b/.test(records.replace(/^\s*\/\/.*$/gm, '')), false, 'the mirror holds types only');
});

// ── The TEMPORARY mirror against the office's own record (fuzyb/agent-office#61) ──────────────────────

/** The top-level field names of `export interface <name> { … }` in `src`, in order. */
function fieldsOf(src: string, name: string): string[] {
  const start = src.indexOf(`export interface ${name} {`);
  assert.ok(start >= 0, `interface ${name} not found`);
  const out: string[] = [];
  let depth = 0;
  for (const line of src.slice(start).split('\n').slice(1)) {
    const l = line.replace(/\/\/.*$/, '').trim();
    if (depth === 0 && l.startsWith('}')) break;
    const m = depth === 0 ? /^(\w+)\??:/.exec(l) : null;
    if (m) out.push(m[1]);
    depth += (l.match(/\{/g) ?? []).length - (l.match(/\}/g) ?? []).length;
  }
  return out;
}

test("the mirror matches the office's TurnRecord, field for field, whenever the office's file is here", (t) => {
  const officeFile = join(root, 'src/server/usage-turns.ts');
  if (!existsSync(officeFile)) {
    t.skip('src/server/usage-turns.ts is not on this branch yet (fuzyb/agent-office#61 is not merged)');
    return;
  }
  const office = readFileSync(officeFile, 'utf8').replace(/\r\n/g, '\n');
  const mirror = readFileSync(join(root, 'icathos/server/ledger-records.ts'), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(fieldsOf(mirror, 'OfficeTurnRecord'), fieldsOf(office, 'TurnRecord'));
  assert.deepEqual(fieldsOf(mirror, 'OfficePlanReadingRecord'), fieldsOf(office, 'PlanReadingRecord'));
  assert.deepEqual(/tokens: \{ (.+?) \} \| null;/.exec(mirror)![1].split(';').map((f) => f.trim().split(':')[0]).filter(Boolean), fieldsOf(office, 'TurnTokens'));
  const outcomes = (s: string) => [...s.matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(outcomes(/outcome: ([^;]+);/.exec(mirror)![1]), outcomes(/export type Outcome = ([^;]+);/.exec(office)![1]));
});

test('the fixtures stay honest: fixture origin, made-up ids, and plan figures from readings, not guesses', () => {
  const usage: ProviderUsage[] = fixtureLedgerUsage();
  assert.ok(usage.every((u) => u.session.source.label.includes('FIXTURE') && u.weekly.source.label.includes('FIXTURE')));
  assert.ok(fixtureLedgerTurns().turns.every((t) => t.workerId.startsWith('fx-') && t.turnId.startsWith('fx-turn-')));
  assert.equal(createFixtureLedgerSource().origin.kind, 'fixture');
  assert.equal(usage.find((u) => u.provider === 'claude')!.today.usedPctOfWeekly, 6);
});
