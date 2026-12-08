// The one-click launcher, L3: attach or spawn (attach.ts). Is the office on the port this launcher's own office?
// First the decision table on stand-in probes and a stand-in clock, then the real probes against a stand-in office
// on 127.0.0.1 and an office home in a temp folder. No real office, nothing off this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  decideOffice, healthInstance, healthKind, nodeAttachDeps, OFFICE_RUN_FILE, parseOfficeRun, refusalMessage, RUN_FILE_MAX_BYTES, SERVE_WAIT_MS,
  type AttachDeps, type RefuseReason,
} from '../../launcher/attach.js';
import { officeGet, type OfficeAnswer } from '../../launcher/gate.js';
import { freePort, makeOfficeHome, startFakeOffice, startSilentPort } from './world.js';

const PORT = 4610;
const INSTANCE = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const SHA = 'c'.repeat(40);
const ok = (body: unknown): OfficeAnswer => ({ status: 200, body: JSON.stringify(body) });
const run = (o: Partial<{ pid: number; port: number; instance: string }> = {}) => JSON.stringify({ pid: 4242, port: PORT, instance: INSTANCE, startedAt: '2026-12-08T10:00:00.000Z', ...o });

/** A stand-in machine: what the port answers (by ms since the decision began), the run file, which pids run. */
interface Machine {
  health?: (ms: number) => OfficeAnswer;
  version?: OfficeAnswer;
  taken?: (ms: number) => boolean;
  runFile?: string | null;
  runs?: (pid: number) => boolean;
}

function probes(m: Machine) {
  const clock = { now: 5_000_000 };
  const t0 = clock.now;
  const calls: string[] = [];
  const deps: AttachDeps = {
    port: PORT,
    readRun: () => {
      calls.push('readRun');
      return m.runFile ?? null;
    },
    health: async () => {
      calls.push('health');
      return m.health ? m.health(clock.now - t0) : null;
    },
    version: async () => m.version ?? null,
    portTaken: async () => (m.taken ? m.taken(clock.now - t0) : false),
    pidRuns: (pid) => (m.runs ? m.runs(pid) : true),
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
    },
  };
  return { deps, calls, waited: () => clock.now - t0 };
}

// ── The decision table ───────────────────────────────────────────────────────────

test('nothing answers and nothing holds the port: spawn, at once, without reading the run file', async () => {
  const p = probes({ runFile: run() });
  assert.deepEqual(await decideOffice(p.deps), { kind: 'spawn' });
  assert.equal(p.waited(), 0);
  assert.ok(!p.calls.includes('readRun'), 'a run file alone (a crashed office) vouches for nothing');
});

test("this launcher's own office answers (same instance, same port, its pid runs): attach, with the version it runs", async () => {
  const p = probes({ health: () => ok({ ok: true, instance: INSTANCE }), version: ok({ sha: SHA }), runFile: run() });
  assert.deepEqual(await decideOffice(p.deps), { kind: 'attach', pid: 4242, instance: INSTANCE, version: SHA });
});

test('attach reads the run file only after the office has answered (an older file never vouches for a newer answer)', async () => {
  const p = probes({ health: () => ok({ ok: true, instance: INSTANCE }), runFile: run() });
  await decideOffice(p.deps);
  assert.deepEqual(p.calls, ['health', 'readRun']);
});

test('an attached office that says no version, or not a commit, is still attached; the version is reported as it said', async () => {
  const none = probes({ health: () => ok({ ok: true, instance: INSTANCE }), version: null, runFile: run() });
  assert.deepEqual(await decideOffice(none.deps), { kind: 'attach', pid: 4242, instance: INSTANCE, version: null });
  const odd = probes({ health: () => ok({ ok: true, instance: INSTANCE }), version: ok({ sha: 'dev' }), runFile: run() });
  const out = await decideOffice(odd.deps);
  assert.equal(out.kind === 'attach' ? out.version : 'x', 'dev');
});

const refusals: [string, Machine, RefuseReason][] = [
  ['an office with another instance than the run file names (another office on this port)', { health: () => ok({ ok: true, instance: OTHER }), runFile: run() }, 'foreign'],
  ['an office answering with an instance while this office home has no run file', { health: () => ok({ ok: true, instance: INSTANCE }), runFile: null }, 'foreign'],
  ['a run file naming another port', { health: () => ok({ ok: true, instance: INSTANCE }), runFile: run({ port: 4600 }) }, 'foreign'],
  ["a run file whose pid no longer runs (a stale file from a crash; the answer is someone else's)", { health: () => ok({ ok: true, instance: INSTANCE }), runFile: run(), runs: () => false }, 'foreign'],
  ['a run file that is not one', { health: () => ok({ ok: true, instance: INSTANCE }), runFile: '{"pid":"4242"}' }, 'foreign'],
  ['an office that answers { ok: true } only (from before L1, started by hand)', { health: () => ok({ ok: true }), runFile: run() }, 'unproven'],
  ['an office whose instance is not 32 hex characters', { health: () => ok({ ok: true, instance: 'abc' }), runFile: run() }, 'unproven'],
  ['another program speaking HTTP on the port (a 404)', { health: () => ({ status: 404, body: 'Not Found' }) }, 'port-taken'],
  ['another program answering 200 with something that is not an office', { health: () => ({ status: 200, body: '<html></html>' }) }, 'port-taken'],
  ['a 200 whose JSON says ok: false', { health: () => ok({ ok: false, instance: INSTANCE }), runFile: run() }, 'port-taken'],
];
for (const [name, machine, reason] of refusals) {
  test(`refused, nothing started: ${name}`, async () => {
    const p = probes(machine);
    const out = await decideOffice(p.deps);
    assert.deepEqual(out, { kind: 'refuse', reason, message: refusalMessage(reason, PORT) });
    assert.equal(p.waited(), 0, 'decided at once');
  });
}

test('a port held but not serving is waited on, then refused as taken by another program', async () => {
  const p = probes({ taken: () => true });
  const out = await decideOffice(p.deps);
  assert.equal(out.kind === 'refuse' ? out.reason : out.kind, 'port-taken');
  assert.ok(p.waited() >= SERVE_WAIT_MS, 'it waited for the port to start serving first');
  assert.ok(p.waited() < SERVE_WAIT_MS + 5_000, 'and not much longer');
});

test('a port held while its office finishes starting: once it serves as this office, attach', async () => {
  const serving = (ms: number) => ms >= 3_000;
  const p = probes({ taken: () => true, health: (ms) => (serving(ms) ? ok({ ok: true, instance: INSTANCE }) : null), runFile: run() });
  assert.equal((await decideOffice(p.deps)).kind, 'attach');
  assert.ok(p.waited() >= 3_000 && p.waited() < SERVE_WAIT_MS);
});

test('a port held only briefly (an office quitting): once it frees, spawn', async () => {
  const p = probes({ taken: (ms) => ms < 2_000 });
  assert.deepEqual(await decideOffice(p.deps), { kind: 'spawn' });
});

test('the refusal texts name the port and what to do, never a path, pid or instance', () => {
  for (const reason of ['foreign', 'unproven', 'port-taken'] as const) {
    const m = refusalMessage(reason, PORT);
    assert.match(m, /4610/);
    assert.match(m, /Nothing was started\.$/);
    assert.doesNotMatch(m, /[A-Za-z]:\\|\/Users\/|4242|[0-9a-f]{32}/);
  }
  assert.match(refusalMessage('unproven', PORT), /Close it when its workers are idle, then open Icathos again/);
});

// ── The formats ──────────────────────────────────────────────────────────────────

test('parseOfficeRun: pid, port and instance are checked; anything else in the file (startedAt in any form) is ignored', () => {
  assert.deepEqual(parseOfficeRun(run()), { pid: 4242, port: PORT, instance: INSTANCE });
  assert.deepEqual(parseOfficeRun(JSON.stringify({ pid: 1, port: 1, instance: INSTANCE, startedAt: 1765188000000, home: 'x' })), { pid: 1, port: 1, instance: INSTANCE });
  assert.deepEqual(parseOfficeRun(`﻿${run()}`), { pid: 4242, port: PORT, instance: INSTANCE }, 'a byte-order mark is allowed');
  for (const bad of [
    '', 'null', '[]', '"x"', '{', run({ pid: 0 }), run({ pid: -1 }), run({ pid: 1.5 }), JSON.stringify({ pid: '4242', port: PORT, instance: INSTANCE }),
    run({ port: 0 }), run({ port: 70000 }), run({ instance: INSTANCE.toUpperCase() }), run({ instance: `${INSTANCE}0` }), JSON.stringify({ port: PORT, instance: INSTANCE }),
    `${run().slice(0, -1)},"pad":"${'x'.repeat(RUN_FILE_MAX_BYTES)}"}`,
  ]) {
    assert.equal(parseOfficeRun(bad), null, bad.slice(0, 60));
  }
});

test("L1's format as merged (src/server/office-run.ts, fuzyb/agent-office#97): one JSON line with a newline, and health's { ok, instance }", () => {
  // office-run.ts writes `${JSON.stringify({ pid, port, instance, startedAt: new Date().toISOString() })}\n`, exactly
  // those keys; pages.ts answers /api/health with { ok: true, instance }, where instance is undefined (so left out of
  // the JSON) for an office context without a run file.
  const line = `${JSON.stringify({ pid: 31337, port: 4610, instance: INSTANCE, startedAt: '2026-12-08T21:04:05.678Z' })}\n`;
  assert.deepEqual(parseOfficeRun(line), { pid: 31337, port: 4610, instance: INSTANCE });
  assert.deepEqual(healthKind(ok({ ok: true, instance: INSTANCE })), { kind: 'office', instance: INSTANCE });
  assert.deepEqual(healthKind(ok({ ok: true, instance: undefined })), { kind: 'office-unproven' });
});

test('healthInstance / healthKind: only a 200 { ok: true, instance } names an instance', () => {
  assert.equal(healthInstance(ok({ ok: true, instance: INSTANCE })), INSTANCE);
  assert.equal(healthInstance({ status: 500, body: JSON.stringify({ ok: true, instance: INSTANCE }) }), null);
  assert.equal(healthInstance(ok({ instance: INSTANCE })), null);
  assert.equal(healthInstance(null), null);
  assert.deepEqual(healthKind(null), { kind: 'none' });
  assert.deepEqual(healthKind(ok({ ok: true })), { kind: 'office-unproven' });
  assert.deepEqual(healthKind({ status: 200, body: 'not json' }), { kind: 'other' });
  assert.deepEqual(healthKind(ok({ ok: true, instance: INSTANCE })), { kind: 'office', instance: INSTANCE });
});

test('attach.ts only reads and asks: no process is started or stopped, and a pid is only asked whether it runs', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', '..', 'launcher', 'attach.ts'), 'utf8');
  assert.doesNotMatch(src, /child_process|spawn\(|exec\(|taskkill|process\.kill|writeFile|rmSync|unlink/);
  assert.match(src, /import \{ pidRuns \} from '\.\/lock\.js'/, "the pid check is the lock's signal-0 check");
});

// ── The real probes, against a stand-in office on loopback ───────────────────────

test('real probes: the stand-in office whose instance this office home names (with a running pid) is attached', async (t) => {
  const office = await startFakeOffice({ ok: true, instance: INSTANCE }, { sha: SHA });
  t.after(() => office.close());
  const home = makeOfficeHome({ pid: process.pid, port: office.port, instance: INSTANCE, startedAt: '2026-12-08T10:00:00.000Z' });
  t.after(() => home.dispose());
  assert.deepEqual(await decideOffice(nodeAttachDeps(home.dataDir, office.port)), { kind: 'attach', pid: process.pid, instance: INSTANCE, version: SHA });
});

test('real probes: the same office answering a different instance (another office on that port) is refused', async (t) => {
  const office = await startFakeOffice({ ok: true, instance: OTHER });
  t.after(() => office.close());
  const home = makeOfficeHome({ pid: process.pid, port: office.port, instance: INSTANCE });
  t.after(() => home.dispose());
  const out = await decideOffice(nodeAttachDeps(home.dataDir, office.port));
  assert.equal(out.kind === 'refuse' ? out.reason : out.kind, 'foreign');
});

test('real probes: an oversized run file is not read as one', async (t) => {
  const office = await startFakeOffice({ ok: true, instance: INSTANCE });
  t.after(() => office.close());
  const home = makeOfficeHome();
  t.after(() => home.dispose());
  writeFileSync(path.join(home.dataDir, OFFICE_RUN_FILE), `${run({ port: office.port, pid: process.pid }).slice(0, -1)},"pad":"${'x'.repeat(RUN_FILE_MAX_BYTES)}"}`);
  const out = await decideOffice(nodeAttachDeps(home.dataDir, office.port));
  assert.equal(out.kind === 'refuse' ? out.reason : out.kind, 'foreign');
});

test('real probes: a free port means spawn', async (t) => {
  const home = makeOfficeHome();
  t.after(() => home.dispose());
  const port = await freePort();
  assert.deepEqual(await decideOffice(nodeAttachDeps(home.dataDir, port)), { kind: 'spawn' });
});

test('real probes: a port held by a program that never answers is refused (after the wait, on a stand-in clock)', async (t) => {
  const silent = await startSilentPort();
  t.after(() => silent.close());
  const home = makeOfficeHome();
  t.after(() => home.dispose());
  let now = 0;
  // A stand-in clock for the wait, and a short health timeout so the test doesn't sit through the real 2 s per ask.
  const deps = {
    ...nodeAttachDeps(home.dataDir, silent.port),
    health: () => officeGet(silent.port, '/api/health', 200),
    now: () => now,
    sleep: async (ms: number) => void (now += ms),
  };
  const out = await decideOffice(deps);
  assert.equal(out.kind === 'refuse' ? out.reason : out.kind, 'port-taken');
});
