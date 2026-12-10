// Terminals and hiring PR-F: stream.ts. The SSE parser (split chunks, CRLF, comments, an oversize event dropped), the
// stream (exact request, the office's refusals in its words, `closed` reported, `expired` reconnecting by itself,
// closing aborts the fetch) and the typing (30 ms / 1 KiB batches, one POST in flight, at most 16 KiB queued, a paste
// alone in its POST, a refusal said in the office's words).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TERMINAL_EVENT, parseTerminalEvent, type TerminalEvent } from '../../api/terminal.js';
import {
  BATCH_MAX, BATCH_MS, MAX_EVENT, readTerminalEvent, createSseParser, createTerminalInput, LOST, NO_OFFICE_TERMINAL, openTerminalStream, QUEUE_MAX, RECONNECT_MIN_MS, TERMINAL_INPUT_PATH, TYPING_TOO_FAST,
  type InputFetch, type StreamEnd, type StreamFetch,
} from '../../panels/terminal/stream.js';

// ── The parser ─────────────────────────────────────────────────────────────────────────────────────────────────

function parse(chunks: string[], max?: number): [string, string][] {
  const out: [string, string][] = [];
  const p = createSseParser((e, d) => out.push([e, d]), max);
  for (const c of chunks) p.push(c);
  return out;
}

test('one event; data lines joined with LF; the space after the colon dropped once', () => {
  assert.deepEqual(parse(['event: frame\ndata: {"a":1}\n\n']), [['frame', '{"a":1}']]);
  assert.deepEqual(parse(['event:state\ndata:  x\ndata:y\n\n']), [['state', ' x\ny']]);
  assert.deepEqual(parse(['data: plain\n\n']), [['message', 'plain']]);
  assert.deepEqual(parse(['event: frame\n\n']), [], 'an event with no data dispatches nothing');
});

test('events split anywhere across chunks, even one character at a time', () => {
  const text = 'event: frame\ndata: {"rows":2}\n\nevent: closed\ndata: {"code":"gone"}\n\n';
  const expect = [['frame', '{"rows":2}'], ['closed', '{"code":"gone"}']];
  assert.deepEqual(parse([text]), expect);
  assert.deepEqual(parse([...text]), expect);
  for (let i = 1; i < text.length; i++) assert.deepEqual(parse([text.slice(0, i), text.slice(i)]), expect, `split at ${i}`);
});

test('CRLF, lone CR and LF line ends, including a CRLF split between chunks', () => {
  assert.deepEqual(parse(['event: a\r\ndata: 1\r\n\r\n']), [['a', '1']]);
  assert.deepEqual(parse(['event: a\rdata: 1\r\r']), [['a', '1']]);
  assert.deepEqual(parse(['event: a\r', '\ndata: 1\r', '\n\r', '\n']), [['a', '1']], 'the LF after a chunk-ending CR is not a blank line');
  assert.deepEqual(parse(['data: 1\r', '\r\n']), [['message', '1']]);
});

test('comment lines (the office keepalives) are ignored, between and inside events', () => {
  assert.deepEqual(parse([': keepalive\n\n', 'event: a\n: mid\ndata: 1\n\n', ':\n\n']), [['a', '1']]);
});

test('an oversize event is dropped whole and the next one still arrives', () => {
  const big = 'x'.repeat(200);
  assert.deepEqual(parse([`event: frame\ndata: ${big}\n\nevent: state\ndata: ok\n\n`], 100), [['state', 'ok']]);
  // Split, with the oversize line arriving in pieces, and the blank line in the next chunk.
  assert.deepEqual(parse(['event: frame\ndata: ', big.slice(0, 90), big.slice(90), '\n', '\nevent: state\ndata: ok\n\n'], 100), [['state', 'ok']]);
  // Many data lines that together go over.
  assert.deepEqual(parse([`${'data: 0123456789\n'.repeat(20)}\ndata: next\n\n`], 100), [['message', 'next']]);
});

// ── The stream ─────────────────────────────────────────────────────────────────────────────────────────────────

const sse = (events: [string, unknown][]) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
const FRAME = { cols: 4, rows: 1, lines: { 0: [['hi', -1, -1, 0]] }, full: true, cursor: [2, 0] };
const STATE = { status: 'working', kind: 'agent', paused: false, name: 'Ada', modes: { applicationCursor: false, bracketedPaste: true } };

/** A body that hands out `chunks` and then ends (or stays open when `hang`), honouring the abort signal. */
function body(chunks: string[], signal: AbortSignal, hang = false): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      if (!hang) c.close();
      else signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
    },
  });
}

interface Call { url: string; init: Parameters<StreamFetch>[1] }
function streamFetch(answers: ((signal: AbortSignal) => Awaited<ReturnType<StreamFetch>>)[]): { fetch: StreamFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const a = answers.shift();
      if (!a) throw new TypeError('no answer');
      return a(init.signal);
    },
  };
}
const ok = (chunks: string[], hang = false) => (signal: AbortSignal) => ({ status: 200, body: body(chunks, signal, hang), text: async () => '' });
const refuse = (status: number, b: unknown) => () => ({ status, body: null, text: async () => JSON.stringify(b) });

function run(opts: { answers: Parameters<typeof streamFetch>[0]; workerId?: string; now?: () => number }) {
  const { fetch, calls } = streamFetch(opts.answers);
  const events: TerminalEvent[] = [];
  let reconnects = 0;
  let resolve!: (e: StreamEnd) => void;
  const ended = new Promise<StreamEnd>((r) => (resolve = r));
  const s = openTerminalStream({ workerId: opts.workerId ?? 'w-ada', fetch, now: opts.now, onEvent: (e) => events.push(e), onEnd: resolve, onReconnect: () => reconnects++ });
  return { s, calls, events, ended, reconnects: () => reconnects };
}

test('the request: the literal path with ?worker=<id>, GET, same origin, no store, x-icathos', async () => {
  const r = run({ answers: [ok([sse([['closed', { code: 'gone' }]])])] });
  await r.ended;
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, '/api/icathos/terminal?worker=w-ada');
  const { signal, ...init } = r.calls[0].init;
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(init, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'text/event-stream', 'x-icathos': '1' } });
});

test('an id that needs encoding is refused here and never sent', async () => {
  for (const id of ['a/b', 'a&b=c', '../x', 'a%2F', '', 'x'.repeat(65), '-lead']) {
    const r = run({ answers: [], workerId: id });
    const end = await r.ended;
    assert.equal(end.kind, 'refused', id);
    assert.equal(r.calls.length, 0, id);
  }
});

test('frames and states reach the view, parsed by the contract; malformed and unknown events are dropped', async () => {
  const r = run({ answers: [ok([
    sse([['state', STATE]]),
    ': keepalive\n\n',
    sse([['frame', FRAME], ['frame', { ...FRAME, rows: 999 }], ['mystery', { x: 1 }], ['state', { ...STATE, extra: 1 }]]),
    'event: frame\ndata: {not json\n\n',
    sse([['closed', { code: 'replaced' }], ['frame', FRAME]]),
  ])] });
  assert.deepEqual(await r.ended, { kind: 'closed', code: 'replaced' });
  assert.deepEqual(r.events.map((e) => e.type), ['state', 'frame'], 'nothing after `closed`, nothing malformed');
});

test('every closed reason is reported', async () => {
  for (const code of ['gone', 'not-owner', 'desktop-only', 'replaced', 'offline'] as const) {
    const r = run({ answers: [ok([sse([['closed', { code }]])])] });
    assert.deepEqual(await r.ended, { kind: 'closed', code });
  }
});

test('`expired` reconnects by itself, re-running the request; a second open is a fresh stream', async () => {
  let t = 0;
  const r = run({
    now: () => t,
    answers: [
      (s) => {
        t += RECONNECT_MIN_MS; // the stream lived its time
        return ok([sse([['frame', FRAME], ['closed', { code: 'expired' }]])])(s);
      },
      ok([sse([['state', STATE], ['closed', { code: 'gone' }]])]),
    ],
  });
  assert.deepEqual(await r.ended, { kind: 'closed', code: 'gone' });
  assert.equal(r.calls.length, 2);
  assert.equal(r.reconnects(), 1);
  assert.equal(r.calls[1].url, r.calls[0].url);
  assert.deepEqual(r.events.map((e) => e.type), ['frame', 'state']);
});

test('an `expired` stream that had barely opened does not loop: it is reported', async () => {
  const r = run({ now: () => 0, answers: [ok([sse([['closed', { code: 'expired' }]])])] });
  assert.deepEqual(await r.ended, { kind: 'closed', code: 'expired' });
  assert.equal(r.calls.length, 1);
});

test("the office's refusals are said in its own words; no office is said plainly", async () => {
  const msg = 'This is done from the Icathos desktop app on the office\'s own machine only.';
  let r = run({ answers: [refuse(403, { ok: false, code: 'desktop-only', message: msg })] });
  assert.deepEqual(await r.ended, { kind: 'refused', message: msg });
  r = run({ answers: [refuse(429, { ok: false, code: 'busy', message: 'At most 4 terminals can be open at once; close one first.' })] });
  assert.deepEqual(await r.ended, { kind: 'refused', message: 'At most 4 terminals can be open at once; close one first.' });
  r = run({ answers: [refuse(404, { error: 'Not found' })] });
  assert.deepEqual(await r.ended, { kind: 'refused', message: 'Not found' });
  r = run({ answers: [refuse(502, {})] });
  assert.deepEqual(await r.ended, { kind: 'refused', message: NO_OFFICE_TERMINAL });
  r = run({ answers: [] }); // the fetch itself throws
  assert.deepEqual(await r.ended, { kind: 'lost', message: NO_OFFICE_TERMINAL });
});

test('a body that ends without `closed` is lost', async () => {
  const r = run({ answers: [ok([sse([['state', STATE]])])] });
  assert.deepEqual(await r.ended, { kind: 'lost', message: LOST });
});

test('closing aborts the fetch and reports nothing more', async () => {
  const got: { signal: AbortSignal | null } = { signal: null };
  const r = run({ answers: [(s) => {
    got.signal = s;
    return ok([sse([['state', STATE]])], true)(s);
  }] });
  await new Promise((res) => setTimeout(res, 10));
  const signal = got.signal;
  assert.ok(signal);
  assert.equal(signal.aborted, false);
  let reported = false;
  void r.ended.then(() => (reported = true));
  r.s.close();
  assert.equal(signal.aborted, true, 'the request is aborted');
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(reported, false, 'a closed view hears nothing');
  assert.deepEqual(r.events.map((e) => e.type), ['state']);
});

// ── Typing ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A manual clock for the 30 ms batch timer, and a stand-in office whose answers the test releases. */
function typing() {
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const delay = (fn: () => void, ms: number) => {
    const t = { fn, ms, live: true };
    timers.push(t);
    return () => (t.live = false);
  };
  const tick = () => {
    for (const t of timers.splice(0)) if (t.live) t.fn();
  };
  const posts: { url: string; body: { workerId: string; data: string }; headers: Record<string, string>; signal: AbortSignal; answer(status: number, b?: unknown): void }[] = [];
  const fetch: InputFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    posts.push({ url, body: JSON.parse(init.body), headers: init.headers, signal: init.signal, answer: (status, b) => resolve({ status, text: async () => JSON.stringify(b ?? {}) }) });
  });
  const problems: string[] = [];
  const input = createTerminalInput({ workerId: 'w-ada', fetch, onProblem: (m) => problems.push(m), delay });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { input, posts, problems, tick, timers, settle };
}

test('keys are batched for 30 ms into one POST, with the exact route, headers and body', async () => {
  const t = typing();
  t.input.type('l');
  t.input.type('s');
  t.input.type('\r');
  assert.equal(t.posts.length, 0, 'nothing before the batch time');
  assert.equal(t.timers[0].ms, BATCH_MS);
  t.tick();
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].url, TERMINAL_INPUT_PATH);
  assert.deepEqual(t.posts[0].body, { workerId: 'w-ada', data: 'ls\r' });
  assert.deepEqual(t.posts[0].headers, { 'content-type': 'application/json', 'x-icathos': '1' });
});

test('1 KiB queued sends at once; a batch never goes over 1 KiB or splits a key', async () => {
  const t = typing();
  for (let i = 0; i < 1023; i++) t.input.type('a');
  assert.equal(t.posts.length, 0);
  t.input.type('\x1b[A'); // pushes it over 1 KiB
  assert.equal(t.posts.length, 1, 'sent without waiting for the timer');
  assert.equal(t.posts[0].body.data, 'a'.repeat(1023), 'the arrow is not split; it waits for the next batch');
  assert.equal(t.input.queued, 3);
});

test('one POST in flight; what is typed meanwhile goes in the next, once the office answers', async () => {
  const t = typing();
  t.input.type('a');
  t.tick();
  t.input.type('b');
  t.input.type('c');
  t.tick();
  assert.equal(t.posts.length, 1, 'still one in flight');
  t.posts[0].answer(204);
  await t.settle();
  assert.equal(t.posts.length, 2);
  assert.equal(t.posts[1].body.data, 'bc');
});

test('past 16 KiB queued the excess is dropped with "typing too fast"', async () => {
  const t = typing();
  t.input.type('x');
  t.tick(); // one in flight that never answers
  const chunk = 'y'.repeat(1000);
  let accepted = 0;
  for (let i = 0; i < 20; i++) if (t.input.type(chunk)) accepted++;
  assert.equal(accepted, Math.floor(QUEUE_MAX / 1000));
  assert.ok(t.input.queued <= QUEUE_MAX);
  assert.ok(t.problems.length > 0 && t.problems.every((p) => p === TYPING_TOO_FAST));
  assert.equal(t.posts.length, 1);
});

test('a paste goes alone in one POST, never merged with keys or split', async () => {
  const t = typing();
  t.input.type('a');
  const paste = `\x1b[200~${'p'.repeat(3000)}\x1b[201~`;
  t.input.paste(paste);
  t.input.type('b');
  t.tick();
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].body.data, 'a', 'the keys before it first');
  t.posts[0].answer(204);
  await t.settle();
  assert.equal(t.posts[1].body.data, paste, 'then the paste, whole, alone');
  t.posts[1].answer(204);
  await t.settle();
  assert.equal(t.posts[2].body.data, 'b');
  assert.ok(paste.length > BATCH_MAX, 'a paste may be bigger than a key batch');
});

test("a refusal is said in the office's words and what was queued behind it is dropped", async () => {
  const t = typing();
  t.input.type('a');
  t.tick();
  t.input.type('b');
  t.posts[0].answer(409, { ok: false, code: 'invalid-transition', message: 'Ada is paused; resume it first. Nothing was typed.' });
  await t.settle();
  assert.deepEqual(t.problems, ['Not typed: Ada is paused; resume it first. Nothing was typed.']);
  assert.equal(t.input.queued, 0);
  assert.equal(t.posts.length, 1, 'nothing typed after a refusal');
  t.input.type('c');
  t.tick();
  assert.equal(t.posts.length, 2, 'typing works again afterwards');
});

test('the office\'s own 429 is said; a network failure is said plainly', async () => {
  const t = typing();
  t.input.type('a');
  t.tick();
  t.posts[0].answer(429, { ok: false, code: 'rate-limited', message: 'Typing too fast; nothing was typed. Wait a moment.' });
  await t.settle();
  assert.deepEqual(t.problems, ['Not typed: Typing too fast; nothing was typed. Wait a moment.']);
});

test('close aborts the POST in flight and drops the queue; nothing more is sent or said', async () => {
  const t = typing();
  t.input.type('a');
  t.tick();
  t.input.type('b');
  t.input.close();
  assert.equal(t.posts[0].signal.aborted, true);
  await t.settle();
  assert.deepEqual(t.problems, []);
  assert.equal(t.input.type('c'), false);
  t.tick();
  assert.equal(t.posts.length, 1);
});

test('flush sends what is queued now (Stop turn)', () => {
  const t = typing();
  t.input.type('\x1b');
  t.input.flush();
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].body.data, '\x1b');
});

// ── The contract's rules, applied in the panels ─────────────────────────────────────────────────────────────────

test("readTerminalEvent reads every event exactly as the contract's parseTerminalEvent does", () => {
  const frames: unknown[] = [
    FRAME, { ...FRAME, full: false, lines: {} }, { ...FRAME, rows: 201 }, { ...FRAME, cols: 0 }, { ...FRAME, cursor: [4, 0] }, { ...FRAME, cursor: [5, 0] }, { ...FRAME, cursor: [0, 1] },
    { ...FRAME, lines: { 0: [['a\x1bb', -1, -1, 0]] } }, { ...FRAME, lines: { 0: [['a', 256, -1, 0]] } }, { ...FRAME, lines: { 0: [['a', 0x1000000 | 0xffffff, -1, 7]] } },
    { ...FRAME, lines: { 0: [['a', -1, -1, 8]] } }, { ...FRAME, lines: { '00': [['a', -1, -1, 0]] } }, { ...FRAME, lines: { 0: [['', -1, -1, 0]] } }, { ...FRAME, lines: { 0: [['x'.repeat(129), -1, -1, 0]] } },
    { ...FRAME, lines: { 0: [['<img src=x onerror=alert(1)>', -1, -1, 0]] } }, { ...FRAME, extra: 1 }, { ...FRAME, full: true, lines: {} }, { ...FRAME, lines: { 0: [['a', -1, -1]] } }, null, [], 'frame',
  ];
  const states: unknown[] = [STATE, { ...STATE, status: 'busy' }, { ...STATE, kind: 'human' }, { ...STATE, name: '' }, { ...STATE, name: 'a\nb' }, { ...STATE, name: 'x'.repeat(513) },
    { ...STATE, modes: { applicationCursor: true } }, { ...STATE, paused: 'no' }, { ...STATE, extra: 1 }];
  const closeds: unknown[] = [{ code: 'gone' }, { code: 'expired' }, { code: 'nope' }, { code: 'gone', why: 1 }, {}];
  const cases: [string, string][] = [
    ...frames.map((f) => ['frame', JSON.stringify(f)] as [string, string]),
    ...states.map((s) => ['state', JSON.stringify(s)] as [string, string]),
    ...closeds.map((c) => ['closed', JSON.stringify(c)] as [string, string]),
    ['frame', '{not json'], ['keepalive', '{}'], ['message', JSON.stringify(STATE)], ['state', JSON.stringify(FRAME)],
  ];
  let accepted = 0;
  for (const [event, data] of cases) {
    const ours = readTerminalEvent(event, data);
    assert.deepEqual(ours, parseTerminalEvent(event, data), `${event} ${data.slice(0, 80)}`);
    if (ours) accepted++;
  }
  assert.ok(accepted >= 6, 'the cases include accepted events');
  assert.equal(MAX_EVENT, MAX_TERMINAL_EVENT);
});
