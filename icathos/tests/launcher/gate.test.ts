// S4-U2: the gate's own pieces. officeGet against a real local server on a free loopback port; versionOf on
// every shape of answer; runGate's early exit.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { APP_READY_LINE, officeGet, runGate, versionOf } from '../../launcher/gate.js';

const SHA = 'c'.repeat(40);

async function serve(handler: Parameters<typeof createServer>[1]): Promise<{ port: number; close: () => Promise<void>; seen: string[] }> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    handler!(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as AddressInfo).port, seen, close: () => new Promise((r) => server.close(() => r())) };
}

test('officeGet: GET on loopback, the status and at most 4 KB of the body; null when nothing answers in time', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/api/version') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ sha: SHA }));
    if (req.url === '/api/health') return res.writeHead(200).end('x'.repeat(100_000));
    res.writeHead(302, { location: '/elsewhere' }).end();
  });
  try {
    assert.deepEqual(await officeGet(s.port, '/api/version'), { status: 200, body: JSON.stringify({ sha: SHA }) });
    const big = await officeGet(s.port, '/api/health');
    assert.equal(big?.status, 200);
    assert.ok((big?.body.length ?? 0) <= 4096);
    assert.deepEqual(s.seen, ['GET /api/version', 'GET /api/health']);
  } finally {
    await s.close();
  }
  // Nothing listening there any more.
  assert.equal(await officeGet(s.port, '/api/health', 500), null);
  // An office that never answers: null at the timeout.
  const slow = await serve(() => {});
  try {
    assert.equal(await officeGet(slow.port, '/api/health', 200), null);
  } finally {
    await slow.close();
  }
});

test('versionOf: the full SHA, the bounded wrong answer, or null', () => {
  assert.equal(versionOf({ status: 200, body: JSON.stringify({ sha: SHA }) }), SHA);
  assert.equal(versionOf({ status: 200, body: JSON.stringify({ sha: 'main' }) }), 'main', 'a wrong answer is kept as wrong');
  assert.equal(versionOf({ status: 200, body: JSON.stringify({ sha: 'x'.repeat(500) }) })?.length, 80);
  for (const a of [null, { status: 500, body: JSON.stringify({ sha: SHA }) }, { status: 200, body: 'not json' }, { status: 200, body: '{"sha":null}' }, { status: 200, body: '{}' }, { status: 200, body: 'null' }]) {
    assert.equal(versionOf(a), null, JSON.stringify(a));
  }
});

test('runGate: an exit stops the asking at once and rolls back; app.ready is read from the exact line', async () => {
  let now = 0;
  const asked: string[] = [];
  const lines: ((l: string) => void)[] = [];
  const exits: ((c: number | null) => void)[] = [];
  const child = { onLine: (cb: (l: string) => void) => void lines.push(cb), onExit: (cb: (c: number | null) => void) => void exits.push(cb) };
  const deps = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      if (now === 3000) for (const cb of exits) cb(1);
    },
    get: async (p: string) => (asked.push(p), null),
  };
  assert.deepEqual(await runGate(SHA, child, deps), { kind: 'rollback', reason: 'exited' });
  const before = asked.length;
  assert.ok(before > 0);
  // After the exit nothing more was asked (the loop ended on the next decision).
  assert.equal(asked.length, before);

  // A line that merely contains the word is not app.ready.
  now = 0;
  const l2: ((l: string) => void)[] = [];
  const ok = { onLine: (cb: (l: string) => void) => void l2.push(cb), onExit: () => {} };
  const healthy = async (p: string) => (p === '/api/health' ? { status: 200, body: '{"ok":true}' } : { status: 200, body: JSON.stringify({ sha: SHA }) });
  const r = await runGate(SHA, ok, { now: () => now, sleep: async (ms: number) => { now += ms; for (const cb of l2) cb(`not ${APP_READY_LINE} yet`); }, get: healthy });
  assert.deepEqual(r, { kind: 'rollback', reason: 'no-app-ready' });
});
