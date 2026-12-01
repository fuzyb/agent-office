// The one app page on LIVE data, built and run in headless Chrome against a STUB observer: a small loopback server
// speaking the office observer's wire format (GET /api/whoami, GET /api/observer as Server-Sent Events). No office,
// no sign-in, no worker: the stub's frames stand in for the office's hooks. The page is served by `vite preview`
// with ICATHOS_OFFICE pointing at the stub, exactly the browser path the renderer's Vite proxy gives.
//   - with an office answering, the app chooses live by itself, and the one origin label on screen says live;
//   - the map and the panels follow the frames: starting → working → needs you → done;
//   - when the stream drops, both say not live, then it reconnects resuming where it was;
//   - nothing paused, and nothing invented (no message on a live worker).
// Opened through the capture guard (headless, the app page only; nothing is captured). Chrome: ICATHOS_CHROME,
// else the usual install; without one the tests are skipped, saying so.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { build, preview, type PreviewServer } from 'vite';
import { assertAppPage, launchForCapture, openAppPage } from './capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const skip = CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)';
const STUB_PORT = Number(process.env.ICATHOS_STUB_PORT ?? 4835);
const PORT = Number(process.env.ICATHOS_LIVE_TEST_PORT ?? 4836);
const APP = `http://127.0.0.1:${PORT}`;
const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');

const worker = (status: string) => ({
  id: 'w-live-1', floor: 'proj', name: 'Builder Live', role: 'builder', provider: 'claude', status,
  waitingSince: status === 'needs_input' || status === 'done' ? Date.now() : null, workingSince: status === 'working' ? Date.now() : null,
  exitCode: null, createdAt: Date.now() - 60_000,
});

/** The stub observer: remembers each stream so the test can push frames or drop it. */
const stub = {
  server: null as Server | null,
  streams: [] as ServerResponse[],
  urls: [] as string[],
  seq: 0,
  frame(res: ServerResponse, event: string, data: unknown) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  },
  push(status: string) {
    stub.seq++;
    const res = stub.streams.at(-1)!;
    stub.frame(res, 'events', [{ epoch: 'stub-epoch', seq: stub.seq, event: { t: 'worker', worker: worker(status) } }]);
  },
};

let out = '';
let server: PreviewServer | null = null;
let browser: Browser | null = null;

before(async () => {
  if (skip) return;
  stub.server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stub');
    stub.urls.push(url.pathname + url.search);
    if (url.pathname === '/api/whoami') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    if (url.pathname !== '/api/observer') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    stub.streams.push(res);
    const resume = url.searchParams.get('resume');
    if (resume === `stub-epoch:${stub.seq}`) stub.frame(res, 'events', []);
    else stub.frame(res, 'snapshot', { epoch: 'stub-epoch', seq: stub.seq, workers: [worker('starting')], tasks: [], limits: { claude: null, codex: null } });
  });
  await new Promise<void>((done) => stub.server!.listen(STUB_PORT, '127.0.0.1', done));
  process.env.ICATHOS_OFFICE = `http://127.0.0.1:${STUB_PORT}`;
  out = mkdtempSync(join(tmpdir(), 'icathos-live-page-'));
  await build({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
  server = await preview({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out }, preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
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

test('live page: chooses live by itself, says so once, follows the frames, and is never live while the stream is down', { skip, timeout: 120_000 }, async () => {
  const page = await openAppPage(browser!, APP, '/', { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
  await assertAppPage(page, APP);
  const state = () =>
    page.evaluate(() => {
      const shown = window.__icathos!.shown();
      const unit = shown.units.find((u) => u.id === 'w-live-1');
      const tag = document.querySelector<HTMLElement>('.ic-sample-tag')!;
      const note = document.querySelector<HTMLElement>('.icp-origin');
      return {
        feed: document.getElementById('app')!.dataset.feed,
        map: shown.status,
        panels: document.querySelector<HTMLElement>('[data-icathos-panels]')!.dataset.status,
        unit: unit?.state ?? null,
        label: tag.hidden ? null : tag.textContent,
        fixtureNote: note && !note.hidden ? note.textContent : null,
        text: document.body.innerText,
      };
    });
  // function predicates only: the page's CSP forbids evaluating strings
  const untilUnit = () => page.waitForFunction(() => window.__icathos!.shown().units.some((u) => u.id === 'w-live-1'), null, { timeout: 30_000 });
  const untilState = (want: string) =>
    page.waitForFunction((w) => window.__icathos!.shown().units.find((u) => u.id === 'w-live-1')?.state === w, want, { timeout: 30_000 });
  const untilLive = (want: boolean) => page.waitForFunction((w) => (window.__icathos!.shown().status === 'live') === w, want, { timeout: 30_000 });

  await untilUnit();
  let s = await state();
  assert.equal(s.feed, 'live', 'an office answered, so the app chose live');
  assert.equal(s.label, '● Agent Office (live, read-only)', 'the one origin label says live');
  assert.equal(s.fixtureNote, null, 'no fixture label');
  assert.doesNotMatch(s.text, /FIXTURE|sample data/i);
  assert.equal(s.unit, 'starting');
  assert.deepEqual([s.map, s.panels], ['live', 'live']);

  for (const [office, shown] of [
    ['working', 'working'],
    ['needs_input', 'needs-you'],
    ['working', 'working'],
    ['done', 'done'],
  ] as const) {
    stub.push(office);
    await untilState(shown);
    s = await state();
    assert.deepEqual([s.map, s.panels], ['live', 'live']);
  }
  // select it: the card shows no invented message
  await page.evaluate(() => window.__icathos!.select('w-live-1'));
  s = await state();
  assert.doesNotMatch(s.text, /\bpaused\b/i);

  // the stream drops: the map and the panels both say not live, then it reconnects resuming where it was
  const connects = stub.streams.length;
  stub.streams.at(-1)!.end();
  await untilLive(false);
  s = await state();
  assert.notEqual(s.panels, 'live', 'the panels say not live too');
  await untilLive(true);
  assert.equal(stub.streams.length, connects + 1);
  assert.ok(stub.urls.includes(`/api/observer?resume=stub-epoch%3A${stub.seq}`), `resumed at its position (${stub.urls.join(', ')})`);
  s = await state();
  assert.equal(s.unit, 'done', 'the state it had, not a guess');
  assert.deepEqual(errors, []);
  await page.close();
});
