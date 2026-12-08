// The terminal's two office routes through the shell (terminals and hiring PR-D; the office side is PR-C,
// fuzyb/agent-office#98): GET /api/icathos/terminal?worker=<id> (the stream) and POST /api/icathos/terminal/input.
//   - decided on the LITERAL url before anything is fetched or read: every other spelling fetches nothing;
//   - the stream alone among the reads carries x-icathos, the office's Origin and this run's desktop proof, read
//     in the main process for that one request; no other read ever reads the proof;
//   - nothing of the app's own request is passed on (no Cookie, Authorization, Origin or x-icathos of its own);
//   - the input is a second write with its own exact shape, sent like a command;
//   - when the app stops reading the stream, the office request ends too (a real loopback server sees it close).
// No session value is used: the office fetch is a stand-in or a throwaway loopback server, and the proof a placeholder.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createAppHandler } from '../../shell/app-protocol.js';
import {
  DESKTOP_PROOF_HEADER, MAX_COMMAND_BODY, MAX_TERMINAL_INPUT, NO_OFFICE_COMMAND, TERMINAL_INPUT_PATH, TERMINAL_PATH, commandRoute, isTerminalStream, officeTarget, readRequestHeaders, terminalInputProblem,
} from '../../shell/office.js';
import { APP_ORIGIN } from '../../shell/security.js';

const OFFICE = 'http://127.0.0.1:4613';
const PROOF = 'placeholder-proof-for-tests-0123456789';
const STREAM = `${APP_ORIGIN}${TERMINAL_PATH}?worker=w1`;
const INPUT = `${APP_ORIGIN}${TERMINAL_INPUT_PATH}`;

type Call = { url: string; headers: Record<string, string>; body?: string };
function harness(office: string | null = OFFICE, proof: string | null = PROOF, answer: () => Response = () => new Response('event: state\ndata: {}\n\n', { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'placeholder', 'x-private': 'placeholder' } })) {
  const fetched: Call[] = [];
  const posted: Call[] = [];
  let proofReads = 0;
  const handler = createAppHandler({
    office, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async (url, headers) => { fetched.push({ url, headers }); return answer(); },
    postOffice: async (url, headers, body) => { posted.push({ url, headers, body }); return new Response(null, { status: 204 }); },
    desktopProof: async () => { proofReads++; return proof; },
    readFile: async () => { throw new Error('not found'); },
  });
  return { handler, fetched, posted, proofReads: () => proofReads };
}
/** A literal request, as protocol.handle hands it over: its spelling is kept, nothing is normalised. */
const literal = (url: string, method = 'GET', headers: Record<string, string> = {}) => ({ url, method, headers: new Headers(headers) }) as Request;
const post = (url: string, body: string, headers: Record<string, string> = { 'content-type': 'application/json', 'x-icathos': '1' }, method = 'POST') =>
  new Request(url, { method, headers, body });

// ── The stream ─────────────────────────────────────────────────────────────────

test('the stream: one literal worker key, an id needing no encoding; every other spelling is refused before any fetch', () => {
  const t = (url: string, method = 'GET') => officeTarget(OFFICE, APP_ORIGIN, url, method);
  assert.equal(t(STREAM), `${OFFICE}${TERMINAL_PATH}?worker=w1`);
  assert.equal(t(`${APP_ORIGIN}${TERMINAL_PATH}?worker=a.b:c-d_9`), `${OFFICE}${TERMINAL_PATH}?worker=a.b:c-d_9`);
  assert.equal(t(`${APP_ORIGIN}${TERMINAL_PATH}?worker=${'a'.repeat(64)}`), `${OFFICE}${TERMINAL_PATH}?worker=${'a'.repeat(64)}`);
  for (const url of [
    `${APP_ORIGIN}${TERMINAL_PATH}`, `${APP_ORIGIN}${TERMINAL_PATH}?`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=`, `${APP_ORIGIN}${TERMINAL_PATH}?worker`,
    `${APP_ORIGIN}${TERMINAL_PATH}?worker=%77%31`, `${APP_ORIGIN}${TERMINAL_PATH}?%77orker=w1`, `${APP_ORIGIN}${TERMINAL_PATH}?Worker=w1`, `${APP_ORIGIN}${TERMINAL_PATH}?WORKER=w1`,
    `${APP_ORIGIN}${TERMINAL_PATH}?worker=w1&worker=w2`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=w1&x=1`, `${APP_ORIGIN}${TERMINAL_PATH}?x=1&worker=w1`,
    `${APP_ORIGIN}${TERMINAL_PATH}?worker=w1#x`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=../w1`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=w/1`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=-w1`,
    `${APP_ORIGIN}${TERMINAL_PATH}?worker=w 1`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=w+1`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=${'a'.repeat(65)}`,
    `${APP_ORIGIN}${TERMINAL_PATH}/?worker=w1`, `${APP_ORIGIN}/api/icathos/%74erminal?worker=w1`, `${APP_ORIGIN}/api/icathos/./terminal?worker=w1`, `${APP_ORIGIN}/api/icathos/x/../terminal?worker=w1`,
    `${APP_ORIGIN}${TERMINAL_PATH}x?worker=w1`, `${APP_ORIGIN}${TERMINAL_INPUT_PATH}`, `${APP_ORIGIN}${TERMINAL_INPUT_PATH}?worker=w1`,
    `icathos://other${TERMINAL_PATH}?worker=w1`, `http://127.0.0.1:4613${TERMINAL_PATH}?worker=w1`,
  ]) assert.equal(t(url), null, url);
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'get']) assert.equal(t(STREAM, method), null, method);
  assert.equal(officeTarget(null, APP_ORIGIN, STREAM, 'GET'), null, 'no office: nothing');
});

test("the stream is sent with x-icathos, the office's Origin and this run's proof, read once for it; nothing of the app's own", async () => {
  const h = harness();
  const res = await h.handler(new Request(STREAM, { headers: { accept: 'text/event-stream', cookie: 'placeholder=from-the-app', authorization: 'Bearer placeholder', 'x-icathos': '0', [DESKTOP_PROOF_HEADER]: 'from-the-app' } }));
  assert.deepEqual(h.fetched, [{ url: `${OFFICE}${TERMINAL_PATH}?worker=w1`, headers: { accept: 'text/event-stream', 'x-icathos': '1', origin: OFFICE, [DESKTOP_PROOF_HEADER]: PROOF } }]);
  assert.equal(h.proofReads(), 1);
  assert.deepEqual(h.posted, []);
  // the answer reaches the app with only the allowlisted headers, streamed as it came
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('x-private'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  assert.equal(await res.text(), 'event: state\ndata: {}\n\n');
  // a proof that can't be read: the stream still goes, without the header (the office then refuses it, desktop only)
  const none = harness(OFFICE, null);
  await none.handler(new Request(STREAM));
  assert.deepEqual(none.fetched[0].headers, { accept: '*/*', 'x-icathos': '1', origin: OFFICE });
});

test('no other read ever reads the proof or sends more than Accept; refused stream spellings fetch and read nothing', async () => {
  const h = harness();
  for (const url of [`${APP_ORIGIN}/api/observer`, `${APP_ORIGIN}/api/whoami`, `${APP_ORIGIN}/api/icathos/sites`, `${APP_ORIGIN}/api/icathos/hiring`]) {
    await h.handler(new Request(url, { headers: { accept: 'application/json' } }));
    assert.deepEqual(h.fetched.at(-1), { url: url.replace(APP_ORIGIN, OFFICE), headers: { accept: 'application/json' } }, url);
  }
  assert.equal(h.proofReads(), 0);
  const before = h.fetched.length;
  for (const url of [`${APP_ORIGIN}${TERMINAL_PATH}`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=%77`, `${APP_ORIGIN}${TERMINAL_PATH}?worker=w1&x=1`, `${APP_ORIGIN}/api/icathos/%74erminal?worker=w1`]) {
    const r = await h.handler(literal(url));
    assert.equal(r.status, 404, url);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) await h.handler(literal(STREAM, method));
  assert.equal(h.fetched.length, before);
  assert.equal(h.proofReads(), 0, 'nothing refused reads the proof');
  // with no office, the stream URL is just a file the bundle doesn't have
  const none = harness(null);
  assert.equal((await none.handler(new Request(STREAM))).status, 404);
  assert.deepEqual([none.fetched.length, none.proofReads()], [0, 0]);
});

test('the header rule on its own: only the exact terminal stream target gets the proof', () => {
  assert.equal(isTerminalStream(OFFICE, `${OFFICE}${TERMINAL_PATH}?worker=w1`), true);
  for (const target of [`${OFFICE}${TERMINAL_PATH}`, `${OFFICE}${TERMINAL_PATH}x?worker=w1`, `${OFFICE}/api/observer`, `http://127.0.0.1:9999${TERMINAL_PATH}?worker=w1`]) {
    assert.equal(isTerminalStream(OFFICE, target), false, target);
    assert.deepEqual(readRequestHeaders(OFFICE, target, null, PROOF), { accept: '*/*' }, target);
  }
});

// ── Stopping ───────────────────────────────────────────────────────────────────

test('when the app stops reading, the office request is aborted through its signal (Electron does not end it otherwise)', async () => {
  // Probed live with Electron 45.5.0: a page's abort cancels the body the protocol handler returned, but never fires
  // the request's own signal, and cancelling a session fetch's body leaves the office request open. Only an aborted
  // fetch signal closes it, so every read gets one, and the app's cancel aborts it.
  const signals: AbortSignal[] = [];
  let officeCancelled = false;
  const fetchOffice = async (_url: string, _headers: Record<string, string>, signal?: AbortSignal) => {
    signals.push(signal!);
    const office = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('event: frame\ndata: {}\n\n')); }, cancel() { officeCancelled = true; } });
    return new Response(office, { headers: { 'content-type': 'text/event-stream' } });
  };
  const handler = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'", fetchOffice,
    postOffice: async () => { throw new Error('no POST'); }, desktopProof: async () => PROOF, readFile: async () => { throw new Error('not found'); },
  });
  const res = await handler(new Request(STREAM));
  assert.equal(signals.length, 1);
  assert.ok(signals[0] instanceof AbortSignal);
  const reader = res.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: frame/);
  assert.equal(signals[0].aborted, false, 'not while the app reads');
  await reader.cancel();
  assert.equal(signals[0].aborted, true, 'the office request is aborted');
  assert.equal(officeCancelled, true, 'and its body cancelled');
  // Every read gets its own signal (the observer feed is open-ended too), and a read that just ends is never aborted.
  const once = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async (_u, _h, signal) => { signals.push(signal!); return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }); },
    postOffice: async () => { throw new Error('no POST'); }, desktopProof: async () => { throw new Error('no proof for this read'); }, readFile: async () => { throw new Error('not found'); },
  });
  assert.deepEqual(await (await once(new Request(`${APP_ORIGIN}/api/whoami`))).json(), { ok: true });
  assert.equal(signals.length, 2);
  assert.equal(signals[1].aborted, false);
  // An office that can't be reached: the request's signal is aborted too, and the app gets a bare 502.
  const down = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async (_u, _h, signal) => { signals.push(signal!); throw new Error('ECONNREFUSED 127.0.0.1'); },
    postOffice: async () => { throw new Error('no POST'); }, desktopProof: async () => PROOF, readFile: async () => { throw new Error('not found'); },
  });
  const r = await down(new Request(STREAM));
  assert.equal(r.status, 502);
  assert.doesNotMatch(await r.text(), /ECONNREFUSED|127\.0\.0\.1/);
  assert.equal(signals[2].aborted, true);
});

test('end to end with a real loopback server: the app stops reading, and the office sees its request close', async (t) => {
  const closed: string[] = [];
  const seen: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: state\ndata: {}\n\n');
    const timer = setInterval(() => res.write('event: frame\ndata: {}\n\n'), 20);
    req.on('close', () => { clearInterval(timer); closed.push(req.url ?? ''); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const office = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const handler = createAppHandler({
    office, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    // As main.ts does with the session's fetch: the headers, and the signal that ends the request.
    fetchOffice: (url, headers, signal) => fetch(url, { headers, redirect: 'manual', signal }),
    postOffice: async () => { throw new Error('no POST'); },
    desktopProof: async () => PROOF,
    readFile: async () => { throw new Error('not found'); },
  });
  const res = await handler(new Request(STREAM));
  const reader = res.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: state/);
  assert.equal(seen[0]['x-icathos'], '1');
  assert.equal(seen[0].origin, office);
  assert.equal(seen[0][DESKTOP_PROOF_HEADER], PROOF);
  assert.equal(seen[0].cookie, undefined);
  await reader.cancel();
  for (let i = 0; i < 100 && !closed.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(closed, [`${TERMINAL_PATH}?worker=w1`]);
});

// ── Typing ─────────────────────────────────────────────────────────────────────

test('the input is the second write: its own literal URL, POST, JSON, x-icathos; anything else there sends nothing', () => {
  const r = (url: string, method = 'POST', ct: string | null = 'application/json', xi: string | null = '1', office: string | null = OFFICE) => commandRoute(office, APP_ORIGIN, url, method, ct, xi);
  assert.deepEqual(r(INPUT), { kind: 'forward', url: `${OFFICE}${TERMINAL_INPUT_PATH}` });
  assert.deepEqual(r(INPUT, 'GET'), { kind: 'refused', status: 405, error: 'POST only' });
  assert.deepEqual(r(INPUT, 'POST', 'text/plain'), { kind: 'refused', status: 415, error: 'Send JSON' });
  assert.deepEqual(r(INPUT, 'POST', 'application/json', null), { kind: 'refused', status: 403, error: 'Forbidden' });
  assert.deepEqual(r(INPUT, 'POST', 'application/json', '1', null), { kind: 'no-office' });
  for (const url of [`${INPUT}?`, `${INPUT}?x=1`, `${INPUT}/`, `${INPUT}#x`, `${APP_ORIGIN}/api/icathos/terminal/%69nput`, `${APP_ORIGIN}/api/icathos/terminal/./input`, `${APP_ORIGIN}${TERMINAL_PATH}`]) assert.equal(r(url), null, url);
});

test('the input body: exactly workerId and data, 1 to 4096 characters of well-formed text', () => {
  for (const ok of ['{"workerId":"w1","data":"ls\\r"}', '{"data":"\\u0003","workerId":"a.b:c-d_9"}', `{"workerId":"w1","data":"${'x'.repeat(MAX_TERMINAL_INPUT)}"}`, '{"workerId":"w1","data":"\\ud83d\\ude00"}']) assert.equal(terminalInputProblem(ok), null, ok);
  for (const bad of [
    '', 'x', 'null', '[]', '1', '{}', '{"workerId":"w1"}', '{"data":"x"}', '{"workerId":"w1","data":"x","extra":1}', '{"workerId":"w1","data":""}',
    `{"workerId":"w1","data":"${'x'.repeat(MAX_TERMINAL_INPUT + 1)}"}`, '{"workerId":"w1","data":5}', '{"workerId":"w1","data":["x"]}', '{"workerId":"","data":"x"}',
    '{"workerId":"../w1","data":"x"}', '{"workerId":"w/1","data":"x"}', `{"workerId":"${'w'.repeat(65)}","data":"x"}`, '{"workerId":7,"data":"x"}',
    '{"workerId":"w1","data":"\\ud83d"}', '{"workerId":"w1","data":"a\\ude00"}', '{"type":"worker.pause","workerId":"w1"}',
  ]) assert.notEqual(terminalInputProblem(bad), null, bad);
});

test('the actual callback: one POST to exactly the office input route with the shell headers and the exact text; refusals send nothing', async () => {
  const h = harness();
  const body = '{"workerId":"w1","data":"echo hi\\r"}';
  const ok = await h.handler(post(INPUT, body, { 'content-type': 'application/json; charset=utf-8', 'x-icathos': '1', cookie: 'placeholder=from-the-app', authorization: 'Bearer placeholder', origin: 'icathos://app' }));
  assert.equal(ok.status, 204);
  assert.deepEqual(h.posted, [{ url: `${OFFICE}${TERMINAL_INPUT_PATH}`, headers: { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE, [DESKTOP_PROOF_HEADER]: PROOF }, body }]);
  assert.equal(h.proofReads(), 1);
  const refused: [Request, number][] = [
    [post(INPUT, '{"workerId":"w1"}'), 400],
    [post(INPUT, '{"type":"worker.pause","workerId":"w1"}'), 400],
    [post(INPUT, body, { 'content-type': 'text/plain', 'x-icathos': '1' }), 415],
    [post(INPUT, body, { 'content-type': 'application/json' }), 403],
    [post(INPUT, body, { 'content-type': 'application/json', 'x-icathos': '1' }, 'PUT'), 405],
    [post(INPUT, `{"workerId":"w1","data":"${'x'.repeat(MAX_COMMAND_BODY)}"}`), 413],
    [post(`${INPUT}?x=1`, body), 404],
    // a command's body at the input URL, and an input's body at the command URL: each URL takes only its own shape
    [post(INPUT, '{"type":"worker.hire","floorId":"icathos","brief":"b"}'), 400],
    [post(`${APP_ORIGIN}/api/icathos/command`, body), 400],
  ];
  for (const [req, status] of refused) assert.equal((await h.handler(req)).status, status, `${req.method} ${req.url}`);
  assert.equal(h.posted.length, 1, 'nothing more was sent');
  assert.equal(h.fetched.length, 0);
  // no office: answered here, nothing sent, the proof not read
  const none = harness(null);
  const r = await none.handler(post(INPUT, body));
  assert.deepEqual(await r.json(), { ok: false, code: 'not-available', message: NO_OFFICE_COMMAND });
  assert.deepEqual([none.posted.length, none.proofReads()], [0, 0]);
});
