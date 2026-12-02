// The Codex limits reader (src/server/codex-limits.ts) against a FAKE `codex app-server`.
// No real Codex is started: every test injects its own launcher.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_METHODS, CodexLimitsReader, parseRateLimits, type AppServerProcess } from '../../../src/server/codex-limits.js';

const AT = Date.parse('2026-12-01T17:30:00Z');
const RESULT = {
  rateLimits: {
    primary: { usedPercent: 34, windowDurationMins: 300, resetsAt: 1764613800 },
    secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: 1764860400 },
    planType: 'plus',
  },
};

/** A scripted fake app-server. `reply(msg)` decides what it answers to each line the reader writes. */
function fake(reply: (msg: any, out: (o: unknown) => void) => void = standard) {
  const sent: any[] = [];
  let data: (c: string) => void = () => {};
  let exit: () => void = () => {};
  let kills = 0;
  let launches = 0;
  const out = (o: unknown) => queueMicrotask(() => data(typeof o === 'string' ? o : JSON.stringify(o) + '\n'));
  const launcher = (): AppServerProcess => {
    launches++;
    return {
      write: (line) => {
        const msg = JSON.parse(line);
        sent.push(msg);
        reply(msg, out);
      },
      onData: (fn) => { data = fn; },
      onExit: (fn) => { exit = fn; },
      kill: () => { kills++; },
    };
  };
  return { launcher, sent, get kills() { return kills; }, get launches() { return launches; }, exit: () => exit() };
}

function standard(msg: any, out: (o: unknown) => void) {
  if (msg.method === 'initialize') out({ id: msg.id, result: { userAgent: 'fake' } });
  if (msg.method === 'account/rateLimits/read') out({ id: msg.id, result: RESULT });
}

const reader = (launcher: (() => AppServerProcess) | null, onChange = (_: unknown) => {}, extra = {}) =>
  new CodexLimitsReader({ launcher, wanted: () => true, onChange, autoStart: false, now: () => AT, ...extra });

test('a read sends exactly initialize, initialized, account/rateLimits/read: no thread, no turn', async () => {
  const f = fake();
  const seen: unknown[] = [];
  const r = reader(f.launcher, (l) => seen.push(l));
  await r.read();
  assert.deepEqual(f.sent.map((m) => m.method), [...CODEX_METHODS]);
  assert.ok(!f.sent.some((m) => /thread|turn|login|logout|config|exec/i.test(m.method)), 'no other method');
  assert.equal(f.sent[1].id, undefined, 'initialized is a notification');
  assert.deepEqual(r.state, {
    plan: 'plus',
    windows: [
      { label: '5h session', pct: 34, resetsAt: 1764613800_000 },
      { label: 'Week', pct: 16, resetsAt: 1764860400_000 },
    ],
    at: AT,
  });
  assert.equal(seen.length, 1);
  assert.equal(f.kills, 1, 'the process is stopped after answering');
});

test('requests from Codex (approvals, sign-in) are refused, never acted on', async () => {
  const f = fake((msg, out) => {
    if (msg.method === 'initialize') {
      out({ id: 'srv-1', method: 'item/commandExecution/requestApproval', params: { command: 'rm -rf /' } });
      out({ method: 'account/updated', params: {} });
      out({ id: msg.id, result: {} });
    }
    if (msg.method === 'account/rateLimits/read') out({ id: msg.id, result: RESULT });
  });
  const r = reader(f.launcher);
  await r.read();
  const refusal = f.sent.find((m) => m.id === 'srv-1');
  assert.deepEqual(refusal?.error?.code, -32601);
  assert.deepEqual(f.sent.filter((m) => m.method).map((m) => m.method), [...CODEX_METHODS]);
  assert.equal(r.state.windows.length, 2);
});

test('bounded: a silent Codex is killed after the timeout and the limits stay unknown', async () => {
  const f = fake(() => {});
  const r = reader(f.launcher, undefined, { timeoutMs: 30 });
  const t0 = Date.now();
  await r.read();
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(f.kills, 1);
  assert.deepEqual(r.state, { windows: [], at: 0 }, 'unknown, not 0%');
});

test('bounded: runaway output is cut off', async () => {
  const f = fake((msg, out) => {
    if (msg.method === 'initialize') out('x'.repeat(1_100_000));
  });
  const r = reader(f.launcher);
  await r.read();
  assert.equal(f.kills, 1);
  assert.equal(r.state.at, 0);
});

test('an initialize error stops the read before anything else is sent', async () => {
  const f = fake((msg, out) => {
    if (msg.method === 'initialize') out({ id: msg.id, error: { code: 1, message: 'not signed in' } });
  });
  const r = reader(f.launcher);
  await r.read();
  assert.deepEqual(f.sent.map((m) => m.method), ['initialize']);
  assert.equal(r.state.at, 0);
});

test('Codex exiting early, a launcher that throws, or no Codex at all: unknown, no crash', async () => {
  const early = fake((msg) => { if (msg.method === 'initialize') queueMicrotask(() => early.exit()); });
  await reader(early.launcher).read();
  const throws = reader(() => { throw new Error('spawn EINVAL'); });
  await throws.read();
  assert.equal(throws.state.at, 0);
  const none = reader(null);
  await none.read();
  assert.equal(none.state.at, 0);
});

test('bounded: one read at a time, and refresh() at most once per gap', async () => {
  let clock = AT;
  const f = fake();
  const r = reader(f.launcher, undefined, { now: () => clock, minGapMs: 60_000 });
  const a = r.read();
  const b = r.read(); // while the first is running
  await Promise.all([a, b]);
  assert.equal(f.launches, 1);
  r.refresh(); // within the gap
  clock += 59_000;
  r.refresh();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(f.launches, 1);
  clock += 2_000;
  r.refresh();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(f.launches, 2);
  r.close();
  clock += 120_000;
  r.refresh();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(f.launches, 2, 'nothing after close()');
});

test('parseRateLimits: by-id fallback, seconds or ms, clamping, and garbage', () => {
  assert.deepEqual(parseRateLimits({ rateLimitsByLimitId: { codex: { primary: { usedPercent: 120, windowDurationMins: 300 } } } }, AT), {
    windows: [{ label: '5h session', pct: 100 }],
    at: AT,
  });
  assert.equal(parseRateLimits({ rateLimits: { primary: { usedPercent: 5, resetsAt: 1764613800000 } } }, AT)!.windows[0].resetsAt, 1764613800000);
  assert.equal(parseRateLimits(null, AT), null);
  assert.equal(parseRateLimits({ rateLimits: { primary: { usedPercent: 'lots' } } }, AT), null);
  assert.equal(parseRateLimits({ rateLimits: {} }, AT), null, 'no window: unknown, not 0%');
});

test('the module never touches files or credentials, and starts Codex only as `codex app-server` with no shell', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'server', 'codex-limits.ts'), 'utf8');
  for (const banned of ["'node:fs'", 'node:fs/promises', 'readFile', 'auth.json', '.codex', 'CODEX_HOME', 'homedir', 'process.env', 'exec(', 'execSync']) {
    assert.equal(src.includes(banned), false, `codex-limits.ts mentions ${banned}`);
  }
  // One start, in appServerLauncher: the resolved command (codex-launch.ts) with fixed arguments ending in
  // 'app-server', and no shell.
  assert.equal((src.match(/\bstart\(/g) ?? []).length, 1, 'one start, in appServerLauncher');
  assert.match(src, /const args = \[\.\.\.launch\.args, 'app-server'\];/);
  assert.match(src, /start\(launch\.command, args, \{[^}]*shell: false/);
  assert.equal(/\bspawn\(/.test(src), false, 'spawn only through `start`');
});
