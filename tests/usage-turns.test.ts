// The usage ledger's raw facts (Stage 4, S4-L1; icathos/docs/stage4-plan.md §2.2 and L-1 to L-6): one record per
// finished worker turn, and plan readings kept on disk. Temporary folders only; no worker, CLI or network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PlanReadings, RETAIN_MONTHS, TurnLedger, turnTokens, type TurnRecord, type TurnWorker } from '../src/server/usage-turns.js';
import { Ledger, newTracker, scanSession } from '../src/server/usage.js';
import { newWorker } from '../src/server/workers/worker.js';
import type { PlanLimits, Usage, WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';

const T0 = Date.parse('2026-12-02T15:00:00.000Z');

function tmp(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'usage-turns-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const usage = (p: Partial<Usage> = {}): Usage => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0, calls: 0, ...p });
const limits = (at: number, pct = 30): PlanLimits => ({ plan: 'max', windows: [{ label: '5h session', pct, resetsAt: at + 3_600_000 }, { label: 'Week', pct: pct / 2 }], at });

function office(dir: string, now: { t: number }, settleMs = 0) {
  const readings = new PlanReadings(dir, () => now.t);
  const turns = new TurnLedger(dir, readings, () => now.t, settleMs);
  return { readings, turns };
}
function worker(p: Partial<TurnWorker['info']> = {}, owner?: string): TurnWorker {
  return { info: { id: 'w1', kind: 'agent', provider: 'claude', status: 'idle', usage: usage(), ...p }, owner };
}
/** Moves `w` to `next` the way the manager does: the ledger first (old status still on w), then the record. */
const go = (turns: TurnLedger, w: TurnWorker, next: WorkerStatus) => {
  turns.status(w, next);
  w.info.status = next;
};
function records(dir: string): TurnRecord[] {
  return readdirSync(dir).filter((f) => f.startsWith('usage-turns-') && f.endsWith('.jsonl')).sort()
    .flatMap((f) => readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TurnRecord));
}

test('a turn: working until it comes to rest; its usage is the change in the session totals; task, floor and plan readings', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  const { readings, turns } = office(dir, now);
  turns.placeOf = (id) => (id === 'w1' ? { district: 'icathos', taskId: 'task-1' } : undefined);
  readings.record('claude', null, limits(T0 - 60_000, 30));
  const w = worker({ usage: usage({ input: 100, output: 50, cacheRead: 1000, cacheWrite: 10, cost: 1, model: 'claude-opus-5-5' }) });
  go(turns, w, 'working');
  go(turns, w, 'needs_input'); // a permission prompt: the same turn
  go(turns, w, 'working');
  w.info.usage = usage({ input: 160, output: 90, cacheRead: 1500, cacheWrite: 30, cost: 1.25, model: 'claude-opus-5-5' });
  now.t = T0 + 90_000;
  readings.record('claude', null, limits(T0 + 80_000, 34));
  go(turns, w, 'done');
  const [r] = records(dir);
  assert.equal(records(dir).length, 1);
  assert.deepEqual(r.tokens, { input: 60, cachedInput: 500, cacheWrite: 20, output: 40, reasoning: null }, 'Claude reports no reasoning count: unknown, not 0');
  assert.deepEqual([r.workerId, r.provider, r.account, r.district, r.taskId, r.taskKnown, r.outcome], ['w1', 'claude', null, 'icathos', 'task-1', true, 'done']);
  assert.deepEqual([r.startedAt, r.endedAt], [T0, T0 + 90_000]);
  assert.equal(r.costUsdEstimate, 0.25);
  assert.equal(r.costKnown, true);
  assert.equal(r.model, 'claude-opus-5-5');
  assert.deepEqual(r.planAt.start?.windows[0], { label: '5h session', pct: 30, resetsAt: T0 - 60_000 + 3_600_000 });
  assert.equal(r.planAt.end?.windows[0].pct, 34);
});

test('unknown stays unknown, never 0: no totals, totals that went down, Codex cost, no readings, no task resolver', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  const { turns } = office(dir, now);
  const a = worker({ id: 'a', usage: undefined }); // restored with no saved totals (not a new session)
  go(turns, a, 'working');
  a.info.usage = usage({ input: 10 });
  go(turns, a, 'done');
  const b = worker({ id: 'b', usage: usage({ input: 500, output: 100 }) });
  go(turns, b, 'working');
  b.info.usage = usage({ input: 20, output: 5 }); // a new session (/clear): the totals went down
  go(turns, b, 'done');
  const c = worker({ id: 'c', provider: 'codex', usage: usage({ input: 10, costKnown: false }) });
  go(turns, c, 'working');
  c.info.usage = usage({ input: 30, costKnown: false });
  go(turns, c, 'done');
  const [ra, rb, rc] = records(dir);
  assert.equal(ra.tokens, null);
  assert.equal(rb.tokens, null);
  assert.deepEqual(rc.tokens?.input, 20, 'Codex tokens are measured');
  for (const r of [ra, rb, rc]) {
    assert.equal(r.costUsdEstimate, null);
    assert.equal(r.costKnown, false);
    assert.deepEqual(r.planAt, { start: null, end: null }, 'no reading: unknown, not 0%');
    assert.equal(r.taskKnown, false, 'no resolver: unknown, never "no task"');
    assert.equal(r.taskId, null);
  }
  assert.equal(turnTokens(usage(), usage()) !== null, true, 'a real 0 is a measured 0');
});

test('outcomes: done; stopped (back to idle); crashed (exited or offline); a shell has no turns', (t) => {
  const dir = tmp(t);
  const { turns } = office(dir, { t: T0 });
  for (const [id, end] of [['d', 'done'], ['s', 'idle'], ['x', 'exited'], ['o', 'offline']] as const) {
    const w = worker({ id });
    go(turns, w, 'working');
    go(turns, w, end);
  }
  const sh = worker({ id: 'sh', kind: 'shell' });
  go(turns, sh, 'working');
  go(turns, sh, 'done');
  assert.deepEqual(records(dir).map((r) => [r.workerId, r.outcome]), [['d', 'done'], ['s', 'stopped'], ['x', 'crashed'], ['o', 'crashed']]);
});

test('L-1: exactly one record per finished turn across a restart, a turn left open, and a crash after writing', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  let o = office(dir, now);
  // A turn open when the office stops; the worker's terminal outlives it (adopted, still working).
  const w = worker({ usage: usage({ input: 1 }) });
  go(o.turns, w, 'working');
  assert.equal(o.turns.openTurns().length, 1);
  o = office(dir, now); // restart
  assert.equal(o.turns.openTurns().length, 1, 'the open turn came back');
  w.info.usage = usage({ input: 11 });
  go(o.turns, w, 'done');
  assert.equal(records(dir).length, 1);
  assert.equal(records(dir)[0].tokens?.input, 10);
  o = office(dir, now); // restart again: nothing left open, nothing written twice
  assert.equal(o.turns.openTurns().length, 0);
  // A turn whose process died with the office: the worker comes back offline, then starts a new turn.
  const v = worker({ id: 'v', usage: usage({ input: 5 }) });
  go(o.turns, v, 'working');
  o = office(dir, now);
  v.info.status = 'offline'; // restored offline (not through the ledger)
  go(o.turns, v, 'working');
  go(o.turns, v, 'done');
  const vs = records(dir).filter((r) => r.workerId === 'v');
  assert.deepEqual(vs.map((r) => r.outcome), ['crashed', 'done'], 'the lost turn recorded once as crashed, then the new one');
  // A crash right after a record was written but before the open file was saved: never written twice.
  const before = records(dir).length;
  const open = JSON.parse(readFileSync(path.join(dir, 'usage-turns-open.json'), 'utf8'));
  writeFileSync(path.join(dir, 'usage-turns-open.json'), JSON.stringify([...open, { ...records(dir)[0], usage: null, plan: null }]));
  o = office(dir, now);
  assert.equal(o.turns.openTurns().includes(records(dir)[0].turnId), false);
  assert.equal(records(dir).length, before);
});

test('the usage is read a moment after the turn ends, so the last scan is in; a new turn never adds to an old one', async (t) => {
  const dir = tmp(t);
  const { turns } = office(dir, { t: T0 }, 40);
  const w = worker({ usage: usage({ output: 1 }) });
  go(turns, w, 'working');
  go(turns, w, 'done');
  w.info.usage = usage({ output: 9 }); // the scan after the Stop hook
  assert.equal(records(dir).length, 0, 'not yet');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(records(dir)[0].tokens?.output, 8);
});

// ── Reviewer C's probes (fuzyb/agent-office#61) ─────────────────────────────────

test("C's probe 1: a newly hired worker's first turn is measured from 0, not unknown; a restored one with no totals stays unknown", (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  const { turns } = office(dir, now);
  // Hired now: `starting` with no totals yet (the first scan comes after a hook and an assistant line).
  const fresh: TurnWorker = { info: { id: 'new', kind: 'agent', provider: 'claude', status: 'starting', usage: undefined }, newSession: true };
  go(turns, fresh, 'working');
  fresh.info.usage = usage({ input: 5_000, output: 1_200, cost: 0.4 });
  go(turns, fresh, 'done');
  // The same, restored from workers.json with no saved totals: its session may hold anything already.
  const restored: TurnWorker = { info: { id: 'old', kind: 'agent', provider: 'claude', status: 'starting', usage: undefined } };
  go(turns, restored, 'working');
  restored.info.usage = usage({ input: 5_000, output: 1_200, cost: 0.4 });
  go(turns, restored, 'done');
  const [rn, ro] = records(dir);
  assert.deepEqual(rn.tokens, { input: 5_000, cachedInput: 0, cacheWrite: 0, output: 1_200, reasoning: null });
  assert.deepEqual([rn.costUsdEstimate, rn.costKnown], [0.4, true]);
  assert.deepEqual([ro.tokens, ro.costUsdEstimate, ro.costKnown], [null, null, false]);
  // Its next turn starts from its real totals, as any other.
  go(turns, fresh, 'working');
  fresh.info.usage = usage({ input: 5_100, output: 1_300, cost: 0.5 });
  go(turns, fresh, 'done');
  assert.equal(records(dir)[2].tokens?.input, 100);
});

test("the Scene desk's re-review probe: the known 0 is used once; after a session switch clears the totals, the next turn is unknown, not 5,000", (t) => {
  const dir = tmp(t);
  const { turns } = office(dir, { t: T0 });
  // Hired in this run, on Codex.
  const w: TurnWorker = { info: { id: 'cx', kind: 'agent', provider: 'codex', status: 'starting', usage: undefined }, newSession: true };
  go(turns, w, 'working');
  w.info.usage = usage({ output: 20, costKnown: false }); // its first turn spends 20, from a known 0
  go(turns, w, 'done');
  // Its session switches (providers/codex.ts onSessionSwitch, providers/opencode.ts): the totals are cleared.
  w.info.usage = undefined;
  go(turns, w, 'working');
  w.info.usage = usage({ output: 5_000, costKnown: false }); // an existing session's 4,980, plus this turn's 20
  go(turns, w, 'done');
  assert.deepEqual(records(dir).map((r) => r.tokens?.output ?? null), [20, null], 'unknown, never measured from a 0 it does not have (the probe recorded 5,000)');
  assert.equal(w.newSession, false, 'the known 0 is spent on the first turn');
  // Even a first turn that starts with totals already scanned uses the mark up, so it can never apply later.
  const v: TurnWorker = { info: { id: 'v', kind: 'agent', provider: 'claude', status: 'starting', usage: usage({ output: 3 }) }, newSession: true };
  go(turns, v, 'working');
  assert.equal(v.newSession, false);
});

test('only a hire is a new session: newWorker marks it when asked; the manager asks on hiring, workers.json never does', () => {
  const info = { id: 'w', kind: 'agent', provider: 'claude', status: 'starting' } as WorkerInfo;
  assert.equal(newWorker(info, newTracker(), 'token', true).newSession, true);
  assert.equal(newWorker(info, newTracker()).newSession, undefined);
  const read = (f: string) => readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'workers', f), 'utf8');
  assert.match(read('manager.ts'), /const w = newWorker\(info, newTracker\(\), undefined, true\);/);
  assert.match(read('persist.ts'), /newWorker\(info, tracker, typeof s\.hookToken === 'string' && s\.hookToken \? s\.hookToken : undefined\);/);
  assert.equal((read('manager.ts').match(/newWorker\(/g) ?? []).length, 1);
});

test("C's probe 2: a turn starting while the last one settles ends that one now, so no scan counts in both", async (t) => {
  const dir = tmp(t);
  const { turns } = office(dir, { t: T0 }, 60);
  const w = worker({ usage: usage({ output: 100 }) });
  go(turns, w, 'working');
  w.info.usage = usage({ output: 110 }); // turn 1 spends 10
  go(turns, w, 'done');
  go(turns, w, 'working'); // a queued prompt: turn 2 starts at once, inside turn 1's settle window
  w.info.usage = usage({ output: 140 }); // turn 2's first scan (+30), inside that window
  await new Promise((r) => setTimeout(r, 90)); // turn 1's timer would fire here
  go(turns, w, 'done');
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(records(dir).map((r) => r.tokens?.output), [10, 30], '40 spent, 40 recorded (not 40 and 30)');
  assert.equal(turns.openTurns().length, 0);
});

test("the Scene desk's probe (blocker 1): a whole next turn inside the read delay; A + B is the real change, not 90 for 50", async (t) => {
  const dir = tmp(t);
  const { turns } = office(dir, { t: T0 }, 60);
  const w = worker({ usage: usage({ output: 100 }) });
  go(turns, w, 'working');
  w.info.usage = usage({ output: 110 }); // A's work: 100 → 110
  go(turns, w, 'done');
  go(turns, w, 'working'); // B starts at once (the queue's next task, a chained prompt, a /tell)
  w.info.usage = usage({ output: 150 }); // B's work: 110 → 150
  go(turns, w, 'done'); // B ends before A's delayed read would have run
  await new Promise((r) => setTimeout(r, 150)); // A's old timer and B's own read are both past
  const [a, b] = records(dir).map((r) => r.tokens?.output);
  assert.deepEqual([a, b], [10, 40], 'A 10 and B 40 (at fc04c71: A 50 and B 40)');
  assert.equal(a! + b!, 150 - 100, 'the two records add up to the real change');
  assert.equal(records(dir).length, 2, 'each written once');
});

test('unknown, not 0: a total still loading (incomplete) makes the turn unknown; reasoning is measured only where reported', (t) => {
  assert.equal(turnTokens(usage({ input: 1 }), usage({ input: 5, incomplete: true })), null);
  assert.equal(turnTokens(usage({ input: 1, incomplete: true }), usage({ input: 5 })), null);
  assert.equal(turnTokens(usage({ input: 1 }), usage({ input: 5 }))?.reasoning, null, 'not reported: unknown');
  assert.equal(turnTokens(usage({ reasoning: 4 }), usage({ reasoning: 10 }))?.reasoning, 6, 'reported (Codex): measured');
  assert.equal(turnTokens(usage({ reasoning: 0 }), usage({ reasoning: 0 }))?.reasoning, 0, 'a reported 0 is a 0');
  assert.equal(turnTokens(usage({ reasoning: 9 }), usage({ reasoning: 3 })), null, 'went down: a new session');
  const dir = tmp(t);
  const { turns } = office(dir, { t: T0 });
  const w = worker({ provider: 'codex', usage: usage({ input: 1, costKnown: false }) });
  go(turns, w, 'working');
  w.info.usage = usage({ input: 9, costKnown: false, incomplete: true });
  go(turns, w, 'done');
  assert.equal(records(dir)[0].tokens, null);
});

test('a worker sent home mid-turn: its turn ends then, as stopped, once; nothing is left open', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  const { turns } = office(dir, now, 10_000);
  const w = worker({ usage: usage({ input: 1 }) });
  go(turns, w, 'working');
  w.info.usage = usage({ input: 4 });
  now.t = T0 + 5_000;
  turns.forget('w1');
  assert.deepEqual(records(dir).map((r) => [r.outcome, r.tokens?.input, r.endedAt]), [['stopped', 3, T0 + 5_000]]);
  assert.deepEqual(turns.openTurns(), []);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'usage-turns-open.json'), 'utf8')), []);
  turns.forget('w1');
  turns.forget('nobody');
  assert.equal(records(dir).length, 1);
  // Sent home while its last turn settles: that one is written now, with its outcome.
  const v = worker({ id: 'v', usage: usage({ input: 1 }) });
  go(turns, v, 'working');
  v.info.usage = usage({ input: 2 });
  go(turns, v, 'done');
  turns.forget('v');
  assert.deepEqual(records(dir).filter((r) => r.workerId === 'v').map((r) => [r.outcome, r.tokens?.input]), [['done', 1]]);
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'workers', 'manager.ts'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /this\.workers\.delete\(id\);\n {4}this\.tasks\.forget\(id\);\n {4}this\.ledger\.turns\.forget\(id\);/, 'kill() tells the ledger');
});

test('stopping during the settle window: a clean stop writes the turn with its real outcome; a hard stop writes it once at the next start', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  // A clean stop: the office's Ledger.flush (server.ts, on shutdown) writes it now.
  const ledger = new Ledger(dir, { pauseHiring: false }, () => {}, () => {});
  const w = worker({ usage: usage({ input: 1 }) });
  go(ledger.turns, w, 'working');
  w.info.usage = usage({ input: 6 });
  go(ledger.turns, w, 'done');
  assert.equal(records(dir).length, 0, 'settling');
  ledger.flush();
  assert.deepEqual(records(dir).map((r) => [r.outcome, r.tokens?.input]), [['done', 5]]);
  // A hard stop (no flush) inside the window: the next start writes it, with its outcome and end, usage unknown.
  let o = office(dir, now, 10_000);
  const v = worker({ id: 'v', usage: usage({ input: 1 }) });
  go(o.turns, v, 'working');
  now.t = T0 + 7_000;
  go(o.turns, v, 'idle');
  now.t = T0 + 60_000;
  o = office(dir, now, 10_000); // restart
  const vs = records(dir).filter((r) => r.workerId === 'v');
  assert.deepEqual(vs.map((r) => [r.outcome, r.endedAt, r.tokens]), [['stopped', T0 + 7_000, null]], 'not crashed, not later, not 0');
  assert.deepEqual(o.turns.openTurns(), [], 'not reopened');
  o = office(dir, now, 10_000);
  assert.equal(records(dir).filter((r) => r.workerId === 'v').length, 1, 'written once');
});

test('L-4: plan readings survive a restart; per provider and account; repeats and empty answers are not kept', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  let r = new PlanReadings(dir, () => now.t);
  r.record('claude', null, limits(T0 - 3_600_000, 20));
  r.record('claude', null, limits(T0 - 3_600_000, 20)); // the same answer again
  r.record('claude', null, limits(T0, 25));
  r.record('claude', 'acct-1', limits(T0, 70));
  r.record('codex', null, limits(T0, 5));
  r.record('claude', null, { windows: [], at: T0 + 1 }); // no plan limits: nothing to keep
  r.record('claude', null, null);
  r = new PlanReadings(dir, () => now.t); // restart
  assert.deepEqual(r.since('claude', null, 0).map((p) => p.windows[0].pct), [20, 25]);
  assert.equal(r.latest('claude', 'acct-1')?.windows[0].pct, 70);
  assert.equal(r.latest('codex', null)?.windows[0].pct, 5);
  assert.equal(r.latest('codex', 'acct-1'), null);
  // Older than the in-memory window: still on disk, not in the views.
  now.t = T0 + 9 * 24 * 3_600_000;
  assert.deepEqual(new PlanReadings(dir, () => now.t).since('claude', null, 0), []);
});

test('L-6: no prompt, message, name, plan name or credential in the files: counts, ids and times only', (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  const { readings, turns } = office(dir, now);
  turns.placeOf = () => ({ district: 'icathos', taskId: 'task-1' });
  readings.record('claude', 'acct-1', { ...limits(T0), plan: 'SECRET-PLAN-NAME' });
  const w = { info: { id: 'w1', kind: 'agent', provider: 'claude', status: 'idle', usage: usage({ input: 1 }), name: 'SECRET-NAME', prompt: 'SECRET-PROMPT write the code', activity: 'SECRET-ACTIVITY', task: { name: 'SECRET-TASK', summary: 'SECRET-SUMMARY' }, lastInput: { by: 'SECRET-BY', at: 1 } }, owner: 'acct-1' } as unknown as TurnWorker;
  go(turns, w, 'working');
  w.info.usage = usage({ input: 2 });
  go(turns, w, 'done');
  const all = readdirSync(dir).map((f) => readFileSync(path.join(dir, f), 'utf8')).join('\n');
  assert.ok(all.length > 0);
  for (const bad of ['SECRET', 'prompt', 'summary', 'sk-ant', 'ghp_', 'github_pat_', '"token"', '"apiKey"', '"password"', 'Bearer']) assert.equal(all.includes(bad), false, `the files contain ${bad}`);
  for (const f of readdirSync(dir)) assert.match(f, /^usage-(turns|limits)-\d{4}-\d{2}\.jsonl$|^usage-turns-open\.json$/);
});

test(`retention: month files older than ${RETAIN_MONTHS} months are removed when the office starts`, (t) => {
  const dir = tmp(t);
  mkdirSync(dir, { recursive: true });
  for (const m of ['2026-07', '2026-08', '2026-09', '2026-10', '2026-12']) {
    writeFileSync(path.join(dir, `usage-turns-${m}.jsonl`), '');
    writeFileSync(path.join(dir, `usage-limits-${m}.jsonl`), '');
  }
  office(dir, { t: T0 });
  const left = readdirSync(dir).sort();
  assert.deepEqual(left, ['usage-limits-2026-09.jsonl', 'usage-limits-2026-10.jsonl', 'usage-limits-2026-12.jsonl', 'usage-turns-2026-09.jsonl', 'usage-turns-2026-10.jsonl', 'usage-turns-2026-12.jsonl']);
});

test("scanSession (moved from the manager): new totals on the worker, the difference booked, false when nothing changed", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'session.jsonl');
  const line = (output: number) => JSON.stringify({ type: 'assistant', timestamp: '2026-12-02T15:00:00.000Z', message: { id: `m${output}`, model: 'claude-opus-5-5', role: 'assistant', usage: { input_tokens: 10, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n';
  writeFileSync(file, line(5));
  const tracker = newTracker();
  tracker.transcript = file;
  const info: { usage?: Usage } = {};
  const added: Usage[] = [];
  assert.equal(scanSession(info, tracker, { add: (u: Usage) => void added.push(u) }), true);
  assert.equal(info.usage?.output, 5);
  assert.equal(scanSession(info, tracker, { add: (u: Usage) => void added.push(u) }), false, 'nothing new');
  writeFileSync(file, line(7), { flag: 'a' });
  assert.equal(scanSession(info, tracker, { add: (u: Usage) => void added.push(u) }), true);
  assert.deepEqual(added.map((u) => u.output), [5, 7]);
  tracker.transcript = path.join(dir, 'missing.jsonl');
  assert.equal(scanSession(info, tracker, { add: () => assert.fail('nothing to book') }), false, 'unreadable: retried later');
});

test("the Scene desk's blocker 2: an exit mid-turn ends the turn then, as crashed; a stale turn ends as crashed at once", async (t) => {
  const dir = tmp(t);
  const now = { t: T0 };
  const { turns } = office(dir, now, 40);
  // The process dies mid-turn (the manager's exit path, startFailed, a lost folder, an ACP exit: markStatus).
  const w = worker({ usage: usage({ output: 1 }) });
  go(turns, w, 'working');
  w.info.usage = usage({ output: 21 });
  now.t = T0 + 30_000;
  go(turns, w, 'exited');
  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(records(dir).map((r) => [r.outcome, r.endedAt, r.tokens?.output]), [['crashed', T0 + 30_000, 20]], 'ended when it died, not at the next turn');
  // A turn left open across a restart whose process went with the office: the worker is back, not mid-turn, and
  // comes to rest (starting → idle): that turn ends now, as crashed, without waiting.
  const v = worker({ id: 'v', usage: usage({ output: 5 }) });
  go(turns, v, 'working');
  v.info.status = 'starting'; // restored and started again (not through the ledger)
  now.t = T0 + 90_000;
  go(turns, v, 'idle');
  assert.deepEqual(records(dir).filter((r) => r.workerId === 'v').map((r) => [r.outcome, r.endedAt]), [['crashed', T0 + 90_000]]);
  assert.deepEqual(turns.openTurns(), []);
});

test('nothing in src/server/workers/ sets a status without the turn ledger hearing it', () => {
  const dir = path.join(import.meta.dirname, '..', 'src', 'server', 'workers');
  // The only direct assignments, each one reviewed: none of them is a turn's start or end.
  const allowed = new Map<string, string>([
    ['w.info.status = status;', 'setStatus, after it tells the ledger'],
    ["w.info.status = 'starting';", 'resume: a worker that is not running starts again (no turn yet)'],
    ["info.status = 'idle';", 'launch: a new process is up (from starting; no turn yet)'],
    ['info.status = saved.status;', 'adopt: a terminal that outlived the office carries on as it was (a turn open through a restart stays open)'],
  ]);
  const found: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
    const src = readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
    for (const line of src.split('\n')) {
      const l = line.replace(/\/\/.*$/, '').trim();
      if (/\.status\s*=[^=]/.test(l) && !l.startsWith('markStatus:')) found.push(`${f}: ${l}`);
    }
  }
  assert.deepEqual(found.filter((l) => !allowed.has(l.slice(l.indexOf(': ') + 2))), [], 'a status set directly: use ctx.markStatus (or setStatus) so the turn ledger hears it');
  const manager = readFileSync(path.join(dir, 'manager.ts'), 'utf8');
  assert.match(manager, /markStatus: \(w, status\) => void \(this\.ledger\.turns\.status\(w, status\), \(w\.info\.status = status\)\)/);
  assert.equal((manager.match(/this\.ctx\.markStatus\(w, 'exited'\)/g) ?? []).length, 3, 'the exit, startFailed and a lost folder');
  assert.match(readFileSync(path.join(dir, 'acp.ts'), 'utf8'), /ctx\.markStatus\(w, 'exited'\)/);
});

test('the manager hands every status change to the turn ledger first, with the old status still on the worker', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'workers', 'manager.ts'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /private setStatus\(w: Worker, status: WorkerStatus\) \{\n {4}if \(w\.info\.status === status\) return;\n {4}this\.ledger\.turns\.status\(w, status\);/);
});
