// The usage ledger's raw facts (Stage 4, S4-L1; icathos/docs/stage4-plan.md §2.2 and L-1 to L-6): one record per
// finished worker turn, and plan readings kept on disk. Temporary folders only; no worker, CLI or network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PlanReadings, RETAIN_MONTHS, TurnLedger, turnTokens, type TurnRecord, type TurnWorker } from '../src/server/usage-turns.js';
import { newTracker, scanSession } from '../src/server/usage.js';
import type { PlanLimits, Usage, WorkerStatus } from '../src/shared/protocol.js';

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
  assert.deepEqual(r.tokens, { input: 60, cachedInput: 500, cacheWrite: 20, output: 40, reasoning: 0 });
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
  const a = worker({ id: 'a', usage: undefined });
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

test('the manager hands every status change to the turn ledger first, with the old status still on the worker', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'workers', 'manager.ts'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /private setStatus\(w: Worker, status: WorkerStatus\) \{\n {4}if \(w\.info\.status === status\) return;\n {4}this\.ledger\.turns\.status\(w, status\);/);
});
