// POST /api/icathos/terminal/input (terminals and hiring, PR-C): the owner's keystrokes, from the Icathos desktop
// app, into a terminal they have open there. A stand-in office: every write is recorded, nothing runs. Every refusal
// is checked to type nothing.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import {
  handleTerminalInput, handleTerminalStream, INPUT_BURST, INPUT_BYTES, INPUT_PER_SECOND, MAX_INPUT, MAX_INPUT_BODY, parseTerminalInput, TerminalStreams, TERMINAL_INPUT_PATH, TERMINAL_PATH,
  type Clock, type TerminalCtx, type TerminalWorkers,
} from '../src/server/icathos-terminal.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import type { OwnerState } from '../src/server/accounts.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-term-input-proof-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const HOST = 'office.test:4800';
const OWNER = 'owner-acct';

function info(id: string, p: Partial<WorkerInfo> = {}): WorkerInfo {
  return { id, kind: 'agent', provider: 'claude', deskId: 'd', name: id.toUpperCase(), color: '#fff', status: 'idle', acked: true, createdBy: 'x', createdAt: 1, cols: 80, rows: 24, viewers: [], viewerIds: [], ...p } as WorkerInfo;
}

function office(opts: { owner?: OwnerState; trustProxy?: boolean } = {}) {
  const state = { owner: opts.owner ?? ({ kind: 'named', id: OWNER } as OwnerState) };
  const workers = new Map<string, WorkerInfo>([
    ['w1', info('w1')], ['sh', info('sh', { kind: 'shell' })], ['working', info('working', { status: 'working' })],
    ['p-idle', info('p-idle', { paused: { by: 'Sky', at: 1 } })], ['p-done', info('p-done', { status: 'done', paused: { by: 'Sky', at: 1 } })],
    ['p-working', info('p-working', { status: 'working', paused: { by: 'Sky', at: 1 } })], ['p-asking', info('p-asking', { status: 'needs_input', paused: { by: 'Sky', at: 1 } })],
    ['offline', info('offline', { status: 'offline' })], ['exited', info('exited', { status: 'exited' })],
  ]);
  const writes: { id: string; data: string; by: string }[] = [];
  const floorWorkers: TerminalWorkers = {
    get: (id) => workers.get(id),
    screenFrame: () => ({ frame: null, modes: { applicationCursor: false, bracketedPaste: false } }),
    write: (id, data, by) => void writes.push({ id, data, by }),
  };
  const ctx: TerminalCtx = {
    cfg: { trustProxy: opts.trustProxy ?? false } as TerminalCtx['cfg'],
    accounts: { get owner() { return state.owner; } },
    desktopProof: PROOF,
    auth: { fromRequest: () => ({ account: { id: OWNER, name: 'Sky' } }) as never },
    workerFloor: (id) => (workers.has(id) ? { workers: floorWorkers } : undefined),
  };
  return { ctx, state, workers, writes };
}

/** A registry with this account's terminals open on `ids` (as an open stream registers itself). */
function openOn(...ids: string[]) {
  const s = new TerminalStreams();
  for (const id of ids) s.add(OWNER, id, { close() {} });
  return s;
}

interface Over { method?: string; url?: string; raw?: string; account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string | undefined>; now?: () => number; req?: http.IncomingMessage }
async function post(o: ReturnType<typeof office>, streams: TerminalStreams, body: unknown, over: Over = {}) {
  const headers: Record<string, string | undefined> = { origin: ORIGIN, host: HOST, 'content-type': 'application/json', 'x-icathos': '1', ...(over.desktop === false ? {} : { [DESKTOP_PROOF_HEADER]: KEY }), ...over.headers };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  const raw = over.raw ?? JSON.stringify(body);
  const req = over.req ?? (Object.assign(Readable.from([Buffer.from(raw)]), { method: over.method ?? 'POST', url: over.url ?? TERMINAL_INPUT_PATH, headers, socket: { remoteAddress: over.remote ?? '127.0.0.1' } }) as unknown as http.IncomingMessage);
  const out = { status: 0, headers: {} as Record<string, string>, text: '' };
  const res = { writeHead: (s: number, h: Record<string, string> = {}) => { out.status = s; out.headers = h; return res; }, end: (b?: string) => { out.text = b ?? ''; } } as unknown as http.ServerResponse;
  const account = over.account === undefined ? OWNER : over.account;
  await handleTerminalInput(o.ctx, streams, { req, res, session: { account: account === null ? undefined : { id: account, name: 'Sky' } } as never }, over.now);
  return { status: out.status, headers: out.headers, json: out.text ? JSON.parse(out.text) : undefined };
}

// ── Typed ──────────────────────────────────────────────────────────────────────

test("the owner's keystrokes reach the terminal exactly, control characters included, as the owner; 204, no-store", async () => {
  const o = office();
  const streams = openOn('w1', 'sh', 'working');
  for (const [id, data] of [['w1', 'ls -la\r'], ['w1', '\x03'], ['w1', '\x1b[A\x1b'], ['sh', 'echo hi\r'], ['working', '\x1b'], ['w1', '\u{1F600} ünï']]) {
    const r = await post(o, streams, { workerId: id, data });
    assert.equal(r.status, 204, `${id} ${JSON.stringify(data)}`);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.deepEqual(o.writes.at(-1), { id, data, by: 'Sky' });
  }
  assert.equal(o.writes.length, 6);
});

test('typing goes only to a terminal this account has open: none open, another worker open, or the stream closed', async () => {
  const o = office();
  assert.equal((await post(o, new TerminalStreams(), { workerId: 'w1', data: 'x' })).json.code, 'no-terminal');
  assert.equal((await post(o, openOn('sh'), { workerId: 'w1', data: 'x' })).json.code, 'no-terminal');
  // A real stream: open, type, close, type again.
  const streams = new TerminalStreams();
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: `${TERMINAL_PATH}?worker=w1`, headers: { origin: ORIGIN, host: HOST, 'x-icathos': '1', [DESKTOP_PROOF_HEADER]: KEY }, socket: { remoteAddress: '127.0.0.1' } });
  const res = Object.assign(new EventEmitter(), { writableLength: 0, writableEnded: false, writeHead() { return res; }, write: () => true, end() { res.writableEnded = true; } });
  const clock: Clock = { now: () => 1, every: () => () => {} };
  handleTerminalStream(o.ctx, streams, { req: req as never, res: res as never, session: { account: { id: OWNER, name: 'Sky' } } as never }, clock);
  assert.equal((await post(o, streams, { workerId: 'w1', data: 'y' })).status, 204);
  req.emit('close');
  const after = await post(o, streams, { workerId: 'w1', data: 'z' });
  assert.equal(after.status, 409);
  assert.equal(after.json.code, 'no-terminal');
  assert.deepEqual(o.writes.map((w) => w.data), ['y']);
});

// ── Who may ────────────────────────────────────────────────────────────────────

test('no owner, a revoked owner, the shared password and other accounts type nothing, into an agent or a shell', async () => {
  for (const [owner, account] of [[{ kind: 'none' }, OWNER], [{ kind: 'missing', id: OWNER }, OWNER], [{ kind: 'named', id: OWNER }, null], [{ kind: 'named', id: OWNER }, 'someone-else']] as [OwnerState, string | null][]) {
    for (const id of ['w1', 'sh', 'ghost']) {
      const o = office({ owner });
      const r = await post(o, openOn('w1', 'sh'), { workerId: id, data: 'whoami\r' }, { account });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'not-owner');
      assert.equal(o.writes.length, 0);
    }
  }
});

test('the desktop app only: no proof, a wrong proof, another machine, a forwarded request or a proxied office type nothing', async () => {
  const variants: [Over, boolean?][] = [
    [{ desktop: false }], [{ desktop: false, headers: { [DESKTOP_PROOF_HEADER]: 'nope' } }], [{ remote: '10.0.0.5' }],
    [{ headers: { 'x-forwarded-for': '203.0.113.9' } }], [{ headers: { 'cf-connecting-ip': '203.0.113.9' } }], [{}, true],
  ];
  for (const [over, trustProxy] of variants) {
    const o = office({ trustProxy });
    const r = await post(o, openOn('w1'), { workerId: 'w1', data: 'x' }, over);
    assert.equal(r.status, 403, JSON.stringify(over));
    assert.equal(r.json.code, 'desktop-only');
    assert.equal(o.writes.length, 0);
  }
});

test('the owner rule is asked after the body is read: an owner cleared while it arrives types nothing', async () => {
  const o = office();
  const body = new PassThrough();
  const req = Object.assign(body, { method: 'POST', url: TERMINAL_INPUT_PATH, headers: { origin: ORIGIN, host: HOST, 'content-type': 'application/json', 'x-icathos': '1', [DESKTOP_PROOF_HEADER]: KEY }, socket: { remoteAddress: '127.0.0.1' } }) as unknown as http.IncomingMessage;
  const pending = post(o, openOn('sh'), null, { req });
  body.write('{"workerId":"sh",');
  await new Promise((r) => setImmediate(r));
  o.state.owner = { kind: 'none' };
  body.end('"data":"rm -rf /\\r"}');
  const r = await pending;
  assert.equal(r.status, 403);
  assert.equal(o.writes.length, 0);
});

// ── What may be sent ───────────────────────────────────────────────────────────

test('exact shape and bounds: two keys, an id, 1 to 4096 characters of well-formed text', async () => {
  const ok = { workerId: 'w1', data: 'a' };
  assert.deepEqual(parseTerminalInput(ok), ok);
  assert.deepEqual(parseTerminalInput({ workerId: 'w1', data: 'x'.repeat(MAX_INPUT) })?.data.length, MAX_INPUT);
  assert.deepEqual(parseTerminalInput({ workerId: 'w1', data: '😀' }), { workerId: 'w1', data: '😀' });
  for (const bad of [
    null, [], 'x', {}, { workerId: 'w1' }, { data: 'a' }, { ...ok, extra: 1 }, { workerId: 'w1', data: '' }, { workerId: 'w1', data: 'x'.repeat(MAX_INPUT + 1) },
    { workerId: 'w1', data: 5 }, { workerId: 'w1', data: ['a'] }, { workerId: '', data: 'a' }, { workerId: '../w1', data: 'a' }, { workerId: 'w'.repeat(65), data: 'a' },
    { workerId: 'w1', data: '\uD83D' }, { workerId: 'w1', data: 'a\uDE00' }, { workerId: 'w1', data: '\uDE00\uD83D' }, { workerId: 7, data: 'a' },
  ]) assert.equal(parseTerminalInput(bad), null, JSON.stringify(bad));
  const o = office();
  const r = await post(o, openOn('w1'), { workerId: 'w1', data: 'x'.repeat(MAX_INPUT + 1) });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'invalid');
  assert.equal(o.writes.length, 0);
});

test('the route guards: POST only, the exact URL, JSON, x-icathos, the office Origin, at most 8 KiB', async () => {
  const cases: [Over, number][] = [
    [{ method: 'GET' }, 405], [{ method: 'PUT' }, 405], [{ url: `${TERMINAL_INPUT_PATH}?x=1` }, 400], [{ url: `${TERMINAL_INPUT_PATH}?` }, 400], [{ url: '/api/icathos/terminal/%69nput' }, 400],
    [{ headers: { 'content-type': 'text/plain' } }, 415], [{ headers: { 'content-type': undefined } }, 415], [{ headers: { 'x-icathos': undefined } }, 403], [{ headers: { 'x-icathos': '0' } }, 403],
    [{ headers: { origin: undefined } }, 403], [{ headers: { origin: 'http://evil.test' } }, 403], [{ raw: 'not json' }, 400], [{ raw: JSON.stringify({ workerId: 'w1', data: 'x'.repeat(MAX_INPUT_BODY) }) }, 413],
  ];
  for (const [over, status] of cases) {
    const o = office();
    const r = await post(o, openOn('w1'), { workerId: 'w1', data: 'x' }, over);
    assert.equal(r.status, status, JSON.stringify(over).slice(0, 80));
    assert.equal(o.writes.length, 0);
  }
});

// ── When ───────────────────────────────────────────────────────────────────────

test('a paused worker takes input mid-turn or at a prompt, never when idle or done (D5); a stopped one never', async () => {
  const o = office();
  const streams = openOn('p-idle', 'p-done', 'p-working', 'p-asking', 'offline', 'exited');
  for (const id of ['p-idle', 'p-done']) {
    const r = await post(o, streams, { workerId: id, data: '\r' });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'invalid-transition');
  }
  for (const id of ['offline', 'exited']) {
    const r = await post(o, streams, { workerId: id, data: 'x' });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'not-available');
  }
  assert.equal(o.writes.length, 0);
  for (const id of ['p-working', 'p-asking']) assert.equal((await post(o, streams, { workerId: id, data: '1' })).status, 204);
  assert.deepEqual(o.writes.map((w) => w.id), ['p-working', 'p-asking']);
});

test(`rate: a burst of ${INPUT_BURST}, then ${INPUT_PER_SECOND} a second; and at most ${INPUT_BYTES / 1024} KiB in ten seconds`, async () => {
  const o = office();
  const streams = openOn('w1');
  let t = 5_000_000;
  const now = () => t;
  for (let i = 0; i < INPUT_BURST; i++) assert.equal((await post(o, streams, { workerId: 'w1', data: 'k' }, { now })).status, 204);
  const over = await post(o, streams, { workerId: 'w1', data: 'k' }, { now });
  assert.equal(over.status, 429);
  assert.equal(over.json.code, 'rate-limited');
  t += 1000;
  for (let i = 0; i < INPUT_PER_SECOND; i++) assert.equal((await post(o, streams, { workerId: 'w1', data: 'k' }, { now })).status, 204);
  assert.equal((await post(o, streams, { workerId: 'w1', data: 'k' }, { now })).status, 429);
  assert.equal(o.writes.length, INPUT_BURST + INPUT_PER_SECOND);

  const o2 = office();
  const s2 = openOn('w1');
  let t2 = 7_000_000;
  const now2 = () => t2;
  const big = 'x'.repeat(MAX_INPUT);
  for (let i = 0; i < INPUT_BYTES / MAX_INPUT; i++) assert.equal((await post(o2, s2, { workerId: 'w1', data: big }, { now: now2 })).status, 204);
  assert.equal((await post(o2, s2, { workerId: 'w1', data: 'x' }, { now: now2 })).status, 429);
  t2 += 10_000;
  assert.equal((await post(o2, s2, { workerId: 'w1', data: big }, { now: now2 })).status, 204);
  // Bytes, not characters: multi-byte text counts for what it weighs. (The 8 KiB body cap binds before 4096
  // characters for it: 4096 three-byte characters are 12 KiB, refused as too large.)
  const o3 = office();
  const s3 = openOn('w1');
  assert.equal((await post(o3, s3, { workerId: 'w1', data: '€'.repeat(MAX_INPUT) })).status, 413);
  const wide = '€'.repeat(2000); // 6000 bytes
  let n = 0;
  let last = 0;
  while ((last = (await post(o3, s3, { workerId: 'w1', data: wide }, { now: () => 9_000_000 })).status) === 204) n++;
  assert.equal(last, 429);
  assert.equal(n, Math.floor(INPUT_BYTES / 6000));
});

test("the input limit is the account's own: one account's typing doesn't use another's", () => {
  const s = new TerminalStreams();
  for (let i = 0; i < INPUT_BURST; i++) assert.equal(s.inputAllowed('a', 1, 1), true);
  assert.equal(s.inputAllowed('a', 1, 1), false);
  assert.equal(s.inputAllowed('b', 1, 1), true);
});

// ── Logs ───────────────────────────────────────────────────────────────────────

test('logs never hold what was typed: success logs nothing, a refusal only its code, once a minute', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (...a: unknown[]) => void lines.push(a.join(' ')));
  const o = office();
  const streams = openOn('w1');
  const secret = 'hunter2-TOPSECRET';
  const at = () => 8_000_000_000_000;
  await post(o, streams, { workerId: 'w1', data: secret }, { now: at });
  assert.deepEqual(lines, []);
  await post(o, streams, { workerId: 'w1', data: secret }, { account: 'someone-else', now: at });
  await post(o, streams, { workerId: 'w1', data: secret }, { account: 'someone-else', now: at });
  await post(o, new TerminalStreams(), { workerId: 'w1', data: secret }, { now: at });
  assert.deepEqual(lines, ['  icathos: Sky asked terminal.input: not-owner', '  icathos: Sky asked terminal.input: no-terminal']);
  assert.doesNotMatch(lines.join('\n'), /hunter2|TOPSECRET/);
});
