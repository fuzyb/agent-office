// Stand-ups at the war table, on the assembled page, built and run in headless Chrome through the capture guard
// (headless, the app page only; nothing is captured here). Units gather only when the track stream reports a running
// stand-up (the fixture's, as the office's meeting room would report one), and go back to their desks when it ends:
//   - before it: nobody at the table, the table dark, no caption;
//   - when it is reported running: its seats walk to their places (head first), the table lights up, the caption says
//     what it is, and the desks they left go dark while they're away;
//   - when it is reported done: they walk back to the same desks, and the desks light up again;
//   - with reduced motion they're there (and back) at once;
//   - with no track stream (?track=none, as a live office today) nobody ever gathers, and the table says stand-ups
//     aren't in the feed yet.
// Chrome: ICATHOS_CHROME, else the usual install; without one the tests are skipped, saying so.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, preview, type PreviewServer } from 'vite';
import { TABLE_SEATS } from '../../scene/layout.js';
import { NOT_IN_FEED } from '../../scene/standups.js';
import { assertAppPage, launchForCapture, openAppPage } from './capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const skip = CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)';
const PORT = Number(process.env.ICATHOS_STANDUP_TEST_PORT ?? 4849);
const APP = `http://127.0.0.1:${PORT}`;
const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');
const SEATED = ['fx-chief', 'fx-builder', 'fx-codex-chief'];

let out = '';
let server: PreviewServer | null = null;
let browser: Browser | null = null;

before(async () => {
  if (skip) return;
  out = mkdtempSync(join(tmpdir(), 'icathos-standup-page-'));
  await build({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
  server = await preview({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out }, preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
  browser = await launchForCapture(chromium, CHROME!);
});

after(async () => {
  await browser?.close();
  if (server) await new Promise<void>((done) => server!.httpServer.close(() => done()));
  if (out) rmSync(out, { recursive: true, force: true });
});

async function open(query: string): Promise<{ page: Page; errors: string[] }> {
  const page = await openAppPage(browser!, APP, `/${query}`, { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
  await assertAppPage(page, APP);
  return { page, errors };
}

/** Run the manual clock on to `ms` after start, and read what the map shows. */
const at = async (page: Page, ms: number) => {
  await page.evaluate((target) => {
    const now = (window as unknown as { __t?: number }).__t ?? 0;
    window.__icathos!.advance(target - now);
    (window as unknown as { __t?: number }).__t = target;
  }, ms);
  return page.evaluate(() => {
    const s = window.__icathos!.shown();
    const cap = document.querySelector<HTMLElement>('.ic-table-caption');
    return {
      standup: s.standup,
      units: s.units,
      stations: s.stations,
      captionShown: cap ? !cap.hidden : false,
      captionText: cap?.textContent ?? '',
    };
  });
};

type Shown = Awaited<ReturnType<typeof at>>;
const where = (s: Shown, id: string) => s.units.find((u) => u.id === id)!;
const near = (a: { x: number; z: number }, b: readonly [number, number] | { x: number; z: number }, tol = 0.05) => {
  const [bx, bz] = Array.isArray(b) ? b : [(b as { x: number }).x, (b as { z: number }).z];
  return Math.hypot(a.x - bx, a.z - bz) < tol;
};

test('a stand-up the track stream reports: they walk to the war table, head first, and back to their own desks when it ends', { skip, timeout: 150_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture');
  const before = await at(page, 18_500);
  assert.equal(before.standup.inFeed, true, 'the fixture track reports stand-ups');
  assert.deepEqual([before.standup.id, before.standup.placed, before.standup.atTable, before.standup.tableLit], [null, [], [], false], 'no stand-up yet: nobody gathers');
  assert.equal(before.captionShown, false);
  const desks = new Map(SEATED.map((id) => [id, { desk: where(before, id).sceneDesk, x: where(before, id).x, z: where(before, id).z }]));
  const deskOf = (id: string) => desks.get(id)!.desk;
  const litBefore = before.stations.filter((st) => SEATED.some((id) => deskOf(id) === st.id) && st.state !== null).map((st) => st.id);

  let s = await at(page, 19_100);
  assert.equal(s.standup.id, 'fx-su-1', 'it is reported running at 19 s');
  assert.deepEqual(s.standup.placed, SEATED, 'its seats, head first');
  assert.equal(s.standup.tableLit, true);
  assert.equal(s.captionText, 'War table: Morning stand-up: Stage 3 plan · round 1 of 1');
  assert.deepEqual(s.standup.atTable, [], 'nobody is there yet: they walk');

  s = await at(page, 24_500);
  assert.deepEqual(s.standup.atTable, SEATED, 'all three have arrived');
  SEATED.forEach((id, n) => assert.ok(near(where(s, id), TABLE_SEATS[n]), `${id} stands at place ${n}`));
  // their desks keep them (sceneDesk unchanged) but go dark while they're away
  for (const id of SEATED) assert.equal(where(s, id).sceneDesk, deskOf(id));
  for (const st of s.stations) if (SEATED.some((id) => deskOf(id) === st.id)) assert.equal(st.state, null, `${st.id} is dark while its unit is at the table`);
  assert.ok(litBefore.length > 0, 'at least one of their desks was lit before');

  s = await at(page, 25_100);
  assert.deepEqual([s.standup.id, s.standup.placed, s.standup.tableLit, s.captionShown], [null, [], false, false], 'reported done at 25 s: the table empties');

  s = await at(page, 33_000);
  assert.deepEqual(s.standup.atTable, []);
  for (const id of SEATED) assert.ok(near(where(s, id), desks.get(id)!), `${id} is back at its own desk`);
  const litAfter = s.stations.filter((st) => litBefore.includes(st.id) && st.state !== null).map((st) => st.id);
  assert.deepEqual(litAfter, litBefore, 'their desks light up again');
  assert.deepEqual(errors, []);
  await page.close();
});

test('with reduced motion they are at the table, and back, at once', { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture&motion=reduced');
  let s = await at(page, 19_100);
  assert.deepEqual(s.standup.atTable, SEATED, 'there at once');
  SEATED.forEach((id, n) => assert.ok(near(where(s, id), TABLE_SEATS[n]), `${id} at place ${n}`));
  s = await at(page, 25_100);
  assert.deepEqual(s.standup.atTable, [], 'back at once');
  assert.deepEqual(errors, []);
  await page.close();
});

test('with no track stream (as a live office today) nobody ever gathers, and the table says stand-ups are not in the feed yet', { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture&track=none');
  for (const ms of [6_000, 19_100, 22_000, 25_100, 30_000]) {
    const s = await at(page, ms);
    assert.deepEqual([s.standup.inFeed, s.standup.id, s.standup.placed, s.standup.atTable, s.standup.tableLit], [false, null, [], [], false], `at ${ms} ms`);
    assert.equal(s.captionText, NOT_IN_FEED);
    assert.equal(s.captionShown, true);
  }
  assert.deepEqual(errors, []);
  await page.close();
});
