// Stage 3 on the assembled page, built and run in headless Chrome through the capture guard (headless, the app page
// only; nothing is captured here). Every cue comes from a feed event, never by itself:
//   - a speech bubble over a unit the moment the feed delivers its message (a v1 worker.message event);
//   - a talk beam between two units for a team-channel message (the track stream);
//   - "Pausing after this turn", then "⏸ Paused", only while a track stream carries Pause;
//   - a resync (snapshot) replays nothing; with no track stream (?track=none) there are no beams and no pause look.
// Chrome: ICATHOS_CHROME, else the usual install; without one the tests are skipped, saying so.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, preview, type PreviewServer } from 'vite';
import { assertAppPage, launchForCapture, openAppPage } from './capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const skip = CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)';
const PORT = Number(process.env.ICATHOS_TALK_TEST_PORT ?? 4847);
const APP = `http://127.0.0.1:${PORT}`;
const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');

let out = '';
let server: PreviewServer | null = null;
let browser: Browser | null = null;

before(async () => {
  if (skip) return;
  out = mkdtempSync(join(tmpdir(), 'icathos-talk-page-'));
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
    const chips = [...document.querySelectorAll<HTMLElement>('.ic-chip')].filter((c) => !c.hidden).map((c) => c.textContent);
    const bubbles = [...document.querySelectorAll<HTMLElement>('.ic-bubble--spoke')].filter((b) => !b.hidden).map((b) => b.textContent);
    return { beams: s.beams, speaking: s.speaking, pause: s.pause, chips, bubbles, status: s.status };
  });
};

test('Stage 3 on the map: bubbles, beams and the pause look, each only when the feed sends it', { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture');
  let s = await at(page, 6_000);
  assert.equal(s.pause.shown, true, 'a track stream is present');
  assert.deepEqual(s.beams, [], 'no team message yet: no beam');
  assert.deepEqual(s.chips, ['⏸ Paused'], 'the worker the feed reports paused shows the paused chip');
  assert.deepEqual(s.pause.paused, ['fx-paused']);

  s = await at(page, 7_200);
  assert.deepEqual(s.speaking, ['fx-reviewer'], 'Reviewer H just spoke (the fixture sent its message at 7 s)');
  assert.deepEqual(s.bubbles, ['Two findings: please look']);

  s = await at(page, 9_200);
  assert.deepEqual(s.beams, [{ from: 'fx-reviewer', to: 'fx-builder' }], 'a team message from Reviewer H to Builder 2: one beam');

  s = await at(page, 11_200);
  assert.deepEqual(s.pause.pausing, ['fx-reviewer-k']);
  assert.ok(s.chips.includes('Pausing after this turn'), 'the pause asked for mid-turn shows as pausing');

  s = await at(page, 13_700);
  assert.deepEqual(s.beams, [], 'a beam lasts 4.5 s');
  assert.deepEqual(s.speaking, [], 'a bubble lasts 6 s');

  s = await at(page, 17_200);
  assert.deepEqual(
    s.beams.map((b) => `${b.from}>${b.to}`).sort(),
    ['fx-builder>fx-reviewer', 'fx-codex-chief>fx-chief'],
    'the two team messages at 15.5 s and 17 s, each its own beam',
  );

  s = await at(page, 18_600);
  assert.deepEqual(s.pause.pausing, [], 'the pause took effect: the request cleared');
  assert.deepEqual(s.pause.paused.sort(), ['fx-paused', 'fx-reviewer-k'], 'and the feed reports Reviewer K paused');
  assert.equal(s.chips.filter((c) => c === '⏸ Paused').length, 2);

  // a resync (a snapshot) replays nothing: no new beam or bubble
  await at(page, 23_000);
  await page.evaluate(() => window.__icathos!.injectGap());
  s = await at(page, 25_000);
  assert.equal(s.status, 'live', 'resynced');
  assert.deepEqual([s.beams, s.speaking], [[], []], 'nothing replayed from the snapshot');
  assert.deepEqual(errors, []);
  await page.close();
});

test('with no track stream (?track=none), Stage 2 stands: no beams, no pause look', { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture&track=none');
  let s = await at(page, 9_200);
  assert.equal(s.pause.shown, false);
  assert.deepEqual([s.beams, s.chips], [[], []]);
  s = await at(page, 18_600);
  assert.deepEqual([s.pause.paused, s.pause.pausing, s.chips], [[], [], []]);
  assert.deepEqual(errors, []);
  await page.close();
});
