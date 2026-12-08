// GET /api/icathos/terminal (terminals and hiring, PR-C): the owner's view of a worker's screen from the Icathos
// desktop app. A stand-in office with real headless terminals, a fake clock and a fake response: no real worker,
// PTY, CLI or network. Every refusal is checked to open nothing; an open stream is checked to end on every change of
// who may watch.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import headless from '@xterm/headless';
import {
  handleTerminalStream, KEYFRAME_MS, LIFETIME_MS, MAX_STREAMS, OPENS_PER_MINUTE, SLOW_BYTES, TerminalStreams, TERMINAL_PATH, TICK_MS,
  type Clock, type TerminalCtx, type TerminalWorkers,
} from '../src/server/icathos-terminal.js';
import { terminalRoutes } from '../src/server/http/routes/icathos-terminal.js';
import { routes } from '../src/server/http/routes/index.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import { snapshotScreen } from '../src/server/workers/terminal.js';
import { WorkerManager } from '../src/server/workers/manager.js';
import type { OwnerState } from '../src/server/accounts.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

// A throwaway data folder with its own desktop proof, generated at run time: no key is written in this source.
const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-term-proof-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const HOST = 'office.test:4800';
const OWNER = 'owner-acct';

type Term = InstanceType<typeof headless.Terminal>;
const newTerm = () => new headless.Terminal({ cols: 40, rows: 6, allowProposedApi: true });
const type = (t: Term, s: string) => new Promise<void>((r) => t.write(s, r));

function info(id: string, p: Partial<WorkerInfo> = {}): WorkerInfo {
  return { id, kind: 'agent', provider: 'claude', deskId: 'd', name: id.toUpperCase(), color: '#fff', status: 'idle', acked: true, createdBy: 'x', createdAt: 1, cols: 40, rows: 6, viewers: [], viewerIds: [], ...p } as WorkerInfo;
}

/** A stand-in office: workers with real headless screens, an owner, a session and a proof that tests can change. */
function office(opts: { owner?: OwnerState; trustProxy?: boolean } = {}) {
  const state = { owner: opts.owner ?? ({ kind: 'named', id: OWNER } as OwnerState), session: OWNER as string | null, proofOk: true };
  const workers = new Map<string, WorkerInfo>([['w1', info('w1')], ['w2', info('w2')], ['w3', info('w3')], ['w4', info('w4')], ['w5', info('w5')], ['sh', info('sh', { kind: 'shell' })]]);
  const terms = new Map<string, Term>([...workers.keys()].map((id) => [id, newTerm()]));
  const writes: { id: string; data: string; by: string }[] = [];
  const floorWorkers: TerminalWorkers = {
    get: (id) => workers.get(id),
    screenFrame: (id, last) => {
      const t = terms.get(id);
      return t ? { frame: snapshotScreen(t, last), modes: { applicationCursor: t.modes.applicationCursorKeysMode, bracketedPaste: t.modes.bracketedPasteMode } } : null;
    },
    write: (id, data, by) => void writes.push({ id, data, by }),
  };
  const ctx: TerminalCtx = {
    cfg: { trustProxy: opts.trustProxy ?? false } as TerminalCtx['cfg'],
    accounts: { get owner() { return state.owner; } },
    desktopProof: { matches: (p) => state.proofOk && PROOF.matches(p) },
    auth: { fromRequest: () => (state.session ? { account: { id: state.session, name: 'Sky' } } : undefined) as never },
    workerFloor: (id) => (workers.has(id) ? { workers: floorWorkers } : undefined),
  };
  return { ctx, state, workers, terms, writes };
}

class FakeRes extends EventEmitter {
  status = 0;
  headers: Record<string, string> = {};
  chunks: string[] = [];
  writableLength = 0;
  writableEnded = false;
  writeHead(s: number, h: Record<string, string> = {}) { this.status = s; this.headers = h; return this; }
  write(c: string) { this.chunks.push(String(c)); return true; }
  end(c?: string) { if (c) this.chunks.push(String(c)); this.writableEnded = true; }
  get text() { return this.chunks.join(''); }
  /** The SSE events written, in order (comments as `comment`). */
  events(): { event: string; data?: any }[] {
    return this.text.split('\n\n').filter(Boolean).map((block) => {
      if (block.startsWith(':')) return { event: 'comment' };
      const ev = /^event: (.*)$/m.exec(block)?.[1] ?? '';
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return { event: ev, data: data === undefined ? undefined : JSON.parse(data) };
    });
  }
}

function fakeClock(start = 1_000_000) {
  let t = start;
  const fns = new Set<() => void>();
  const clock: Clock = { now: () => t, every: (_ms, fn) => { fns.add(fn); return () => fns.delete(fn); } };
  return { clock, running: () => fns.size, advance(ms: number) { const end = t + ms; while (t < end) { t = Math.min(end, t + TICK_MS); for (const f of [...fns]) f(); } } };
}

interface Over { url?: string; method?: string; account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string | undefined> }
function request(over: Over = {}) {
  const headers: Record<string, string | undefined> = { origin: ORIGIN, host: HOST, 'x-icathos': '1', ...(over.desktop === false ? {} : { [DESKTOP_PROOF_HEADER]: KEY }), ...over.headers };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  return Object.assign(new EventEmitter(), { method: over.method ?? 'GET', url: over.url ?? `${TERMINAL_PATH}?worker=w1`, headers, socket: { remoteAddress: over.remote ?? '127.0.0.1' } }) as unknown as http.IncomingMessage & EventEmitter;
}
function open(o: ReturnType<typeof office>, streams: TerminalStreams, clock: Clock, over: Over = {}) {
  const req = request(over);
  const res = new FakeRes();
  const account = over.account === undefined ? OWNER : over.account;
  handleTerminalStream(o.ctx, streams, { req, res: res as unknown as http.ServerResponse, session: { account: account === null ? undefined : { id: account, name: 'Sky' } } as never }, clock);
  return { req, res };
}
const lastClosed = (res: FakeRes) => res.events().filter((e) => e.event === 'closed').map((e) => e.data.code);

// ── Registered ─────────────────────────────────────────────────────────────────

test('both routes are registered, signed-in only, and match every method so nothing else answers them', () => {
  for (const r of [terminalRoutes.stream, terminalRoutes.input]) {
    assert.ok(routes.includes(r));
    assert.equal(r.auth, 'session');
    assert.equal((r as { method?: string }).method, undefined);
  }
});

// ── Who may open one ───────────────────────────────────────────────────────────

test('no owner, a revoked owner, the shared password and other accounts open nothing, agent or shell', () => {
  for (const [owner, account, url] of [
    [{ kind: 'none' }, OWNER, undefined], [{ kind: 'missing', id: OWNER }, OWNER, undefined], [{ kind: 'named', id: OWNER }, null, undefined],
    [{ kind: 'named', id: OWNER }, 'someone-else', undefined], [{ kind: 'none' }, OWNER, `${TERMINAL_PATH}?worker=sh`], [{ kind: 'named', id: OWNER }, 'someone-else', `${TERMINAL_PATH}?worker=sh`],
  ] as [OwnerState, string | null, string | undefined][]) {
    const o = office({ owner });
    const streams = new TerminalStreams();
    const c = fakeClock();
    const { res } = open(o, streams, c.clock, { account, url });
    assert.equal(res.status, 403);
    const body = JSON.parse(res.text);
    assert.equal(body.code, 'not-owner');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(streams.count(account ?? ''), 0);
    assert.equal(c.running(), 0);
  }
});

test('the desktop app only: no proof, a wrong or changed proof, a proxy, a forwarded header or another machine open nothing', () => {
  const variants: [string, Over, boolean?][] = [
    ['a browser (no proof)', { desktop: false }],
    ['a wrong proof', { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: 'not-the-key' } }],
    ['the proof with a suffix', { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: `${KEY}x` } }],
    ['another machine', { remote: '192.168.1.20' }],
    ['a forwarded request', { headers: { 'x-forwarded-for': '203.0.113.9' } }],
    ['a Forwarded header', { headers: { forwarded: 'for=203.0.113.9' } }],
    ['an office behind a proxy', {}, true],
  ];
  for (const [what, over, trustProxy] of variants) {
    const o = office({ trustProxy });
    const streams = new TerminalStreams();
    const { res } = open(o, streams, fakeClock().clock, over);
    assert.equal(res.status, 403, what);
    assert.equal(JSON.parse(res.text).code, 'desktop-only', what);
    assert.equal(streams.count(OWNER), 0, what);
  }
});

test('only the one literal URL, GET, with no body, the office Origin and x-icathos: 1', () => {
  const bad: [Over, number][] = [
    [{ url: TERMINAL_PATH }, 400], [{ url: `${TERMINAL_PATH}?` }, 400], [{ url: `${TERMINAL_PATH}?worker=` }, 400], [{ url: `${TERMINAL_PATH}?worker=%77%31` }, 400],
    [{ url: `${TERMINAL_PATH}?worker=w1&worker=w2` }, 400], [{ url: `${TERMINAL_PATH}?worker=w1&x=1` }, 400], [{ url: `${TERMINAL_PATH}?x=1&worker=w1` }, 400],
    [{ url: `${TERMINAL_PATH}?worker=w1#x` }, 400], [{ url: `${TERMINAL_PATH}/?worker=w1` }, 400], [{ url: `/api/icathos/%74erminal?worker=w1` }, 400],
    [{ url: `${TERMINAL_PATH}?Worker=w1` }, 400], [{ url: `${TERMINAL_PATH}?worker=../w1` }, 400], [{ url: `${TERMINAL_PATH}?worker=${'a'.repeat(65)}` }, 400],
    [{ url: `${TERMINAL_PATH}?worker=-w1` }, 400], [{ method: 'POST' }, 405], [{ method: 'HEAD' }, 405],
    [{ headers: { 'content-length': '2' } }, 400], [{ headers: { 'transfer-encoding': 'chunked' } }, 400],
    [{ headers: { origin: undefined } }, 403], [{ headers: { origin: 'http://evil.test' } }, 403], [{ headers: { 'x-icathos': undefined } }, 403],
  ];
  for (const [over, status] of bad) {
    const o = office();
    const streams = new TerminalStreams();
    const { res } = open(o, streams, fakeClock().clock, over);
    assert.equal(res.status, status, JSON.stringify(over));
    assert.equal(streams.count(OWNER), 0);
  }
});

test('an unknown worker is a 404 for the owner; nobody else learns whether it exists', () => {
  const o = office();
  const { res } = open(o, new TerminalStreams(), fakeClock().clock, { url: `${TERMINAL_PATH}?worker=ghost` });
  assert.equal(res.status, 404);
  assert.equal(JSON.parse(res.text).code, 'unknown-worker');
  const other = open(o, new TerminalStreams(), fakeClock().clock, { url: `${TERMINAL_PATH}?worker=ghost`, account: 'someone-else' });
  assert.equal(other.res.status, 403);
});

// ── What it sends ──────────────────────────────────────────────────────────────

test("the owner's stream: no-store SSE, the state, then the whole screen, then only what changes; never raw bytes", async () => {
  const o = office();
  await type(o.terms.get('w1')!, 'hello from w1\x1b]0;a title\x07\x1b]52;c;c2VjcmV0\x07');
  const streams = new TerminalStreams();
  const c = fakeClock();
  const { res } = open(o, streams, c.clock);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.ok(streams.has(OWNER, 'w1'));
  const [state, frame] = res.events();
  assert.deepEqual(state, { event: 'state', data: { name: 'W1', kind: 'agent', status: 'idle', paused: false, modes: { applicationCursor: false, bracketedPaste: false } } });
  assert.equal(frame.event, 'frame');
  assert.equal(frame.data.full, true);
  assert.deepEqual([frame.data.cols, frame.data.rows], [40, 6]);
  assert.equal(frame.data.lines[0][0][0], 'hello from w1');
  // The OSC title and clipboard write were the office terminal's to interpret: nothing of them reaches the app.
  assert.doesNotMatch(res.text, /a title|c2VjcmV0|\\u001b|\x1b/);
  const before = res.events().length;
  c.advance(TICK_MS * 5);
  assert.equal(res.events().length, before, 'nothing changed, nothing sent');
  await type(o.terms.get('w1')!, '\r\nsecond line');
  c.advance(TICK_MS);
  const next = res.events().at(-1)!;
  assert.equal(next.event, 'frame');
  assert.equal(next.data.full, false);
  assert.deepEqual(Object.keys(next.data.lines), ['1']);
  assert.equal(next.data.lines[1][0][0], 'second line');
});

test('the state event follows the worker and the modes its program asked for', async () => {
  const o = office();
  const c = fakeClock();
  const { res } = open(o, new TerminalStreams(), c.clock);
  await type(o.terms.get('w1')!, '\x1b[?2004h\x1b[?1h');
  o.workers.set('w1', info('w1', { status: 'working', paused: { by: 'Sky', at: 1 } }));
  c.advance(TICK_MS);
  const state = res.events().filter((e) => e.event === 'state').at(-1)!;
  assert.deepEqual(state.data, { name: 'W1', kind: 'agent', status: 'working', paused: true, modes: { applicationCursor: true, bracketedPaste: true } });
});

test('a quiet screen still gets a whole keyframe every few seconds (which also keeps the connection open)', () => {
  const o = office();
  const c = fakeClock();
  const { res } = open(o, new TerminalStreams(), c.clock);
  c.advance(KEYFRAME_MS - TICK_MS);
  assert.equal(res.events().filter((e) => e.event === 'frame').length, 1);
  c.advance(TICK_MS);
  const frames = res.events().filter((e) => e.event === 'frame');
  assert.equal(frames.length, 2);
  assert.equal(frames[1].data.full, true);
  c.advance(KEYFRAME_MS * 3);
  assert.equal(res.events().filter((e) => e.event === 'frame').length, 5);
});

test('a slow reader: frames are skipped while output is backed up, and the next one is whole', async () => {
  const o = office();
  const c = fakeClock();
  const { res } = open(o, new TerminalStreams(), c.clock);
  const sent = res.events().length;
  res.writableLength = SLOW_BYTES + 1;
  await type(o.terms.get('w1')!, 'busy output');
  c.advance(TICK_MS * 3);
  assert.equal(res.events().length, sent, 'nothing written while backed up');
  res.writableLength = 0;
  c.advance(TICK_MS);
  const f = res.events().at(-1)!;
  assert.equal(f.event, 'frame');
  assert.equal(f.data.full, true);
});

test("the manager's own accessor: the screen's frame and modes, read only; null without a screen", async () => {
  const t = newTerm();
  await type(t, 'abc\x1b[?2004h');
  const fake = { workers: new Map([['x', { term: t }], ['y', {}]]) };
  const read = (id: string, last: string[]) => WorkerManager.prototype.screenFrame.call(fake as never, id, last);
  const last: string[] = [];
  const got = read('x', last)!;
  assert.equal(got.frame!.full, true);
  assert.equal(got.frame!.lines[0][0][0], 'abc');
  assert.deepEqual(got.modes, { applicationCursor: false, bracketedPaste: true });
  assert.equal(read('x', last)!.frame, null, 'unchanged: no frame');
  assert.equal(read('y', []), null);
  assert.equal(read('z', []), null);
});

// ── Asked again on every tick ──────────────────────────────────────────────────

test('an open stream ends at once when who may watch changes: owner, account, session, proof, worker, screen, lifetime', async () => {
  const cases: [string, (o: ReturnType<typeof office>) => void, string][] = [
    ['owner cleared', (o) => { o.state.owner = { kind: 'none' }; }, 'not-owner'],
    ['owner revoked', (o) => { o.state.owner = { kind: 'missing', id: OWNER }; }, 'not-owner'],
    ['another owner named', (o) => { o.state.owner = { kind: 'named', id: 'someone-else' }; }, 'not-owner'],
    ['session gone (account revoked or cookie expired)', (o) => { o.state.session = null; }, 'not-owner'],
    ['session of another account', (o) => { o.state.session = 'someone-else'; }, 'not-owner'],
    ['desktop proof no longer matches', (o) => { o.state.proofOk = false; }, 'desktop-only'],
    ['worker sent home', (o) => { o.workers.delete('w1'); }, 'gone'],
    ['screen gone', (o) => { o.terms.delete('w1'); }, 'offline'],
  ];
  for (const [what, change, code] of cases) {
    const o = office();
    const streams = new TerminalStreams();
    const c = fakeClock();
    const { res } = open(o, streams, c.clock);
    change(o);
    c.advance(TICK_MS);
    assert.deepEqual(lastClosed(res), [code], what);
    assert.equal(res.writableEnded, true, what);
    assert.equal(streams.has(OWNER, 'w1'), false, what);
    assert.equal(c.running(), 0, what);
  }
  const o = office();
  const c = fakeClock();
  const { res } = open(o, new TerminalStreams(), c.clock);
  c.advance(LIFETIME_MS - TICK_MS);
  assert.deepEqual(lastClosed(res), []);
  c.advance(TICK_MS);
  assert.deepEqual(lastClosed(res), ['expired']);
});

test('a shell stream ends when the shell rule says no, like an agent stream', () => {
  const o = office();
  const c = fakeClock();
  const { res } = open(o, new TerminalStreams(), c.clock, { url: `${TERMINAL_PATH}?worker=sh` });
  assert.equal(res.status, 200);
  o.state.owner = { kind: 'none' };
  c.advance(TICK_MS);
  assert.deepEqual(lastClosed(res), ['not-owner']);
});

test('closing the connection forgets the stream and stops its clock', () => {
  const o = office();
  const streams = new TerminalStreams();
  const c = fakeClock();
  const { req, res } = open(o, streams, c.clock);
  req.emit('close');
  assert.equal(streams.has(OWNER, 'w1'), false);
  assert.equal(c.running(), 0);
  assert.equal(res.writableEnded, true);
  assert.deepEqual(lastClosed(res), []);
});

// ── Caps ───────────────────────────────────────────────────────────────────────

test(`at most ${MAX_STREAMS} streams an account, one a worker (a new one replaces the old), ${OPENS_PER_MINUTE} opens a minute`, () => {
  const o = office();
  const streams = new TerminalStreams();
  const c = fakeClock();
  const first = open(o, streams, c.clock);
  const again = open(o, streams, c.clock);
  assert.deepEqual(lastClosed(first.res), ['replaced']);
  assert.equal(again.res.status, 200);
  assert.equal(streams.count(OWNER), 1);
  for (const id of ['w2', 'w3', 'w4']) assert.equal(open(o, streams, c.clock, { url: `${TERMINAL_PATH}?worker=${id}` }).res.status, 200);
  assert.equal(streams.count(OWNER), MAX_STREAMS);
  const fifth = open(o, streams, c.clock, { url: `${TERMINAL_PATH}?worker=w5` });
  assert.equal(fifth.res.status, 429);
  assert.equal(JSON.parse(fifth.res.text).code, 'busy');
  // A replacement doesn't count against the cap; the open-rate limit (6 a minute) still does.
  assert.equal(open(o, streams, c.clock, { url: `${TERMINAL_PATH}?worker=w2` }).res.status, 200);
  const rate = open(o, streams, c.clock, { url: `${TERMINAL_PATH}?worker=w3` });
  assert.equal(rate.res.status, 429);
  assert.match(JSON.parse(rate.res.text).message, /this minute/);
  c.advance(60_000);
});

// ── Logs ───────────────────────────────────────────────────────────────────────

test('logs say only who, the step and a code: never the screen, a header or the desktop proof', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (...a: unknown[]) => void lines.push(a.join(' ')));
  const o = office();
  await type(o.terms.get('w1')!, 'TOPSECRET-screen-text');
  // A clock of its own, far from the other tests', so the once-a-minute log limit lets these lines through.
  const c = fakeClock(9_000_000_000_000);
  open(o, new TerminalStreams(), c.clock);
  open(o, new TerminalStreams(), c.clock, { account: 'someone-else' });
  c.advance(TICK_MS * 3);
  assert.equal(lines.length, 2);
  const all = lines.join('\n');
  assert.doesNotMatch(all, /TOPSECRET|office\.test|x-icathos/);
  assert.equal(all.includes(KEY.trim()), false);
  for (const l of lines) assert.match(l, /^ {2}icathos: \S+ asked terminal\.open: [a-z-]+$/);
});
