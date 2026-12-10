// The one app page on LIVE data, built and run in headless Chrome against a STUB observer: a small loopback server
// speaking the office observer's wire format (GET /api/whoami, GET /api/observer as Server-Sent Events). No office,
// no sign-in, no worker, no session value of any kind: the stub's frames stand in for the office's hooks. The page is
// served by `vite preview` with ICATHOS_OFFICE pointing at the stub, exactly the browser path the renderer's Vite
// proxy gives.
//   - with an office answering, the app chooses live by itself;
//   - the origin label is green "live" ONLY while the feed is live: "connecting" before the first answer, and
//     "resyncing · not live" while the stream is down and after a gap until the resync completes (the stub can
//     hold an answer back, so each of those moments is looked at);
//   - the map and the panels follow the frames: starting → working → needs you → done; nothing paused or invented;
//   - the proxy passes exactly GET /api/observer and GET /api/whoami: other methods, suffixes, encodings and routes
//     never reach the office (the stub logs every request it gets).
// Opened through the capture guard (headless, the app page only; nothing is captured). Chrome: ICATHOS_CHROME,
// else the usual install; without one the tests are skipped, saying so.
//
// The live app also reads Sites (scene/sites-source.ts: GET /api/icathos/sites once when it mounts, then every 60 s),
// and the proxy passes that read too (scene/office-proxy.ts). The stub answers it as an office does for its owner with
// no sites. It used to answer 418, which Chrome logs as a console error; whether the test saw that error depended on
// whether it landed before or after the console listener was attached, a race that the release gate's parallel load
// on Windows lost every time. Now nothing on the page logs an error at any moment, and the test checks that the Sites
// read did reach the stub. The Hire sheet's read (scene/hiring-source.ts: GET /api/icathos/hiring when it mounts) is
// passed and answered the same way, as an office answers its owner when it has no floor to hire into.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, request, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, preview, type PreviewServer } from 'vite';
import { LIVE_CONNECTING, LIVE_RESYNCING } from '../../scene/origin-label.js';
import { assertAppPage, launchForCapture, openAppPage } from './capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const skip = CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)';
// Free ports the system picks (0) unless set: a fixed port another run already holds (several copies of this suite run
// at once on one machine) made the stub's listen fail with nothing to catch it, and the whole file hung.
const STUB_PORT = Number(process.env.ICATHOS_STUB_PORT ?? 0);
const WANT_PORT = Number(process.env.ICATHOS_LIVE_TEST_PORT ?? 0);
/** The page server's port and origin, once it listens (before()). */
let PORT = 0;
let APP = '';
const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');
const LIVE_LABEL = '● Agent Office (live, read-only)';

const worker = (status: string) => ({
  id: 'w-live-1', floor: 'proj', name: 'Builder Live', role: 'developer', provider: 'claude', status,
  waitingSince: status === 'needs_input' || status === 'done' ? Date.now() : null, workingSince: status === 'working' ? Date.now() : null,
  exitCode: null, createdAt: Date.now() - 60_000,
});

/** The stub observer: logs every request it gets; can hold an observer answer back until released. */
const stub = {
  server: null as Server | null,
  streams: [] as ServerResponse[],
  requests: [] as string[], // `${method} ${raw url}`, every request that reached the "office"
  seq: 0,
  status: 'starting',
  hold: false,
  held: [] as (() => void)[],
  frame(res: ServerResponse, event: string, data: unknown) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  },
  push(status: string) {
    stub.seq++;
    stub.status = status;
    stub.frame(stub.streams.at(-1)!, 'events', [{ epoch: 'stub-epoch', seq: stub.seq, event: { t: 'worker', worker: worker(status) } }]);
  },
  /** A push from beyond a gap (one event missed), as a dropped message would cause. */
  gap() {
    stub.seq += 2;
    stub.frame(stub.streams.at(-1)!, 'events', [{ epoch: 'stub-epoch', seq: stub.seq, event: { t: 'worker', worker: worker(stub.status) } }]);
  },
  release() {
    stub.hold = false;
    for (const answer of stub.held.splice(0)) answer();
  },
};

let out = '';
let server: PreviewServer | null = null;
let browser: Browser | null = null;

before(async () => {
  if (skip) return;
  stub.server = createServer((req, res) => {
    stub.requests.push(`${req.method} ${req.url}`);
    const url = new URL(req.url ?? '/', 'http://stub');
    if (req.method === 'GET' && req.url === '/api/whoami') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    // The live app's Sites read: an office's answer to its owner when no site is set up (no error, nothing to show).
    if (req.method === 'GET' && req.url === '/api/icathos/sites') return void res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end('{"sites":[]}');
    // The live app's hiring read: an office's answer to its owner with no floor to hire into (no error, nothing to send).
    if (req.method === 'GET' && req.url === '/api/icathos/hiring') return void res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end('{"floors":[],"workers":{"active":0,"limit":null},"claudeSignIn":"ready","roles":[]}');
    if (req.method !== 'GET' || url.pathname !== '/api/observer') return void res.writeHead(418).end('the stub office got this');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    stub.streams.push(res);
    const resume = url.searchParams.get('resume');
    const answer = () => {
      if (resume === `stub-epoch:${stub.seq}`) stub.frame(res, 'events', []);
      else stub.frame(res, 'snapshot', { epoch: 'stub-epoch', seq: stub.seq, workers: [worker(stub.status)], tasks: [], limits: { claude: null, codex: null } });
    };
    if (stub.hold) stub.held.push(answer);
    else answer();
  });
  // A port that can't be had fails the run at once, never hangs it.
  await new Promise<void>((done, fail) => {
    stub.server!.once('error', fail);
    stub.server!.listen(STUB_PORT, '127.0.0.1', done);
  });
  process.env.ICATHOS_OFFICE = `http://127.0.0.1:${(stub.server.address() as AddressInfo).port}`;
  out = mkdtempSync(join(tmpdir(), 'icathos-live-page-'));
  await build({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
  server = await preview({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out }, preview: { port: WANT_PORT, strictPort: true, host: '127.0.0.1' } });
  PORT = (server.httpServer.address() as AddressInfo).port;
  APP = `http://127.0.0.1:${PORT}`;
  browser = await launchForCapture(chromium, CHROME!);
});

after(async () => {
  await browser?.close();
  if (server) await new Promise<void>((done) => server!.httpServer.close(() => done()));
  for (const res of stub.streams) res.destroy();
  if (stub.server) await new Promise<void>((done) => stub.server!.close(() => done()));
  delete process.env.ICATHOS_OFFICE;
  if (out) rmSync(out, { recursive: true, force: true });
});

const read = (page: Page) =>
  page.evaluate(() => {
    const shown = window.__icathos!.shown();
    const tag = document.querySelector<HTMLElement>('.ic-sample-tag')!;
    const note = document.querySelector<HTMLElement>('.icp-origin');
    return {
      feed: document.getElementById('app')!.dataset.feed,
      map: shown.status,
      panels: document.querySelector<HTMLElement>('[data-icathos-panels]')!.dataset.status,
      unit: shown.units.find((u) => u.id === 'w-live-1')?.state ?? null,
      label: tag.hidden ? null : tag.textContent,
      green: tag.classList.contains('ic-sample-tag--live'),
      fixtureNote: note && !note.hidden ? note.textContent : null,
      text: document.body.innerText,
    };
  });

test('live page: the label is green "live" only while live; connecting, dropped and after a gap it says not live', { skip, timeout: 120_000 }, async () => {
  stub.hold = true; // the office doesn't answer yet
  const page = await openAppPage(browser!, APP, '/', { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
  await assertAppPage(page, APP);
  // function predicates only: the page's CSP forbids evaluating strings
  const untilState = (want: string) =>
    page.waitForFunction((w) => window.__icathos!.shown().units.find((u) => u.id === 'w-live-1')?.state === w, want, { timeout: 30_000 });
  const untilLive = (want: boolean) => page.waitForFunction((w) => (window.__icathos!.shown().status === 'live') === w, want, { timeout: 30_000 });
  const untilConnections = (n: number) => {
    const t0 = Date.now();
    return new Promise<void>((done, fail) => {
      const check = () => (stub.streams.length >= n ? done() : Date.now() - t0 > 30_000 ? fail(new Error(`no connection ${n}`)) : setTimeout(check, 50));
      check();
    });
  };
  const untilRequest = (line: string) => {
    const t0 = Date.now();
    return new Promise<void>((done, fail) => {
      const check = () => (stub.requests.includes(line) ? done() : Date.now() - t0 > 30_000 ? fail(new Error(`no ${line}`)) : setTimeout(check, 50));
      check();
    });
  };

  // 1. before the office first answers: connecting everywhere, no live label
  await untilConnections(1);
  await page.waitForTimeout(400);
  let s = await read(page);
  assert.equal(s.feed, 'live', 'an office answered whoami, so the app chose live');
  assert.deepEqual([s.map, s.panels], ['connecting', 'connecting'], 'map and panels both say connecting (no snapshot yet)');
  assert.equal(s.label, LIVE_CONNECTING);
  assert.equal(s.green, false, 'not green before the first answer');
  assert.equal(s.unit, null);

  // 2. the office answers: live, green, the one origin label
  stub.release();
  await untilState('starting');
  await untilLive(true);
  s = await read(page);
  assert.equal(s.label, LIVE_LABEL);
  assert.equal(s.green, true);
  assert.equal(s.fixtureNote, null, 'no fixture label');
  assert.doesNotMatch(s.text, /FIXTURE|sample data/i);
  for (const [office, shown] of [
    ['working', 'working'],
    ['needs_input', 'needs-you'],
    ['working', 'working'],
    ['done', 'done'],
  ] as const) {
    stub.push(office);
    await untilState(shown);
    s = await read(page);
    assert.deepEqual([s.map, s.panels, s.green], ['live', 'live', true]);
  }
  await page.evaluate(() => window.__icathos!.select('w-live-1'));
  s = await read(page);
  assert.doesNotMatch(s.text, /\bpaused\b/i);

  // 3. the stream drops and the reconnect is held: resyncing · not live everywhere, not green
  stub.hold = true;
  const before = stub.streams.length;
  stub.streams.at(-1)!.end();
  await untilLive(false);
  await untilConnections(before + 1);
  await page.waitForTimeout(300);
  s = await read(page);
  assert.notEqual(s.panels, 'live');
  assert.equal(s.label, LIVE_RESYNCING);
  assert.equal(s.green, false, 'not green while the link is down');
  stub.release();
  await untilLive(true);
  assert.ok(stub.requests.includes(`GET /api/observer?resume=stub-epoch%3A${stub.seq}`), 'it resumed where it was');
  s = await read(page);
  assert.deepEqual([s.label, s.green, s.unit], [LIVE_LABEL, true, 'done']);

  // 4. a gap: a fresh snapshot is asked for (held), and nothing is live or green until it arrives
  stub.hold = true;
  const beforeGap = stub.streams.length;
  stub.gap();
  await untilLive(false);
  await untilConnections(beforeGap + 1);
  await page.waitForTimeout(300);
  s = await read(page);
  assert.equal(s.label, LIVE_RESYNCING);
  assert.equal(s.green, false, 'not green after a gap until the resync completes');
  assert.equal(stub.requests.at(-1), 'GET /api/observer', 'a fresh snapshot, without resuming');
  stub.release();
  await untilLive(true);
  s = await read(page);
  assert.deepEqual([s.label, s.green], [LIVE_LABEL, true]);
  // The live app's Sites and hiring reads reached the stub and were answered, and nothing but the four reads the
  // proxy passes ever reached it while this page was open.
  await untilRequest('GET /api/icathos/sites');
  await untilRequest('GET /api/icathos/hiring');
  assert.deepEqual(stub.requests.filter((r) => !/^GET \/api\/(whoami|icathos\/(sites|hiring)|observer(\?resume=[^&]+)?)$/.test(r)), []);
  assert.deepEqual(errors, []);
  await page.close();
});

/** One raw request to the page's server (the path is sent exactly as written). */
const raw = (method: string, path: string) =>
  new Promise<number>((done, fail) => {
    const req = request({ host: '127.0.0.1', port: PORT, method, path }, (res) => {
      res.resume();
      res.on('end', () => done(res.statusCode ?? 0));
    });
    req.on('error', fail);
    req.end();
  });

test('the proxy passes exactly GET /api/observer and GET /api/whoami: nothing else reaches the office', { skip, timeout: 60_000 }, async () => {
  const refused: [string, string][] = [
    ['POST', '/api/observer'],
    ['PUT', '/api/observer'],
    ['DELETE', '/api/observer'],
    ['POST', '/api/whoami'],
    ['PUT', '/api/whoami'],
    ['DELETE', '/api/whoami'],
    ['PATCH', '/api/whoami'],
    ['GET', '/api/observer/x'],
    ['GET', '/api/observerx'],
    ['GET', '/api/observer-extra'],
    ['GET', '/api/observer%2fextra'],
    ['GET', '/api/whoami/..'],
    ['GET', '/api/whoami/extra'],
    ['GET', '/api/whoami?x=1'],
    ['GET', '/api/observer?floor=x'],
    ['GET', '/api/observer?resume=a:1&floor=x'],
    ['GET', '/api/login'],
    ['POST', '/api/login'],
    ['GET', '/api/workers'],
  ];
  const before = stub.requests.length;
  for (const [method, path] of refused) {
    const status = await raw(method, path);
    assert.notEqual(status, 418, `${method} ${path} must not reach the office`);
  }
  assert.deepEqual(stub.requests.slice(before), [], 'none of them reached the office');
  // and the two allowed requests do
  assert.equal(await raw('GET', '/api/whoami'), 200);
  assert.deepEqual(stub.requests.slice(before), ['GET /api/whoami']);
});
