// The Task board on the one app page (the Scene desk's map with the panels over it), in headless Chrome:
//
//   node --import tsx icathos/tests/panels/app-board-shots.ts <out-dir> [port]
//
// It builds the app page (scene/vite.config.ts, unchanged) into icathos/dist/app-board-check, serves it
// with `vite preview` on a loopback port, and checks, on the map's own fixture feed:
//   - the top bar's Task board tab opens the board over the map, and the board shows the map's snapshot;
//   - a click on a card closes the board and selects the card's owner unit ON THE MAP, through the map's
//     existing selection request (`icathos:select-request`); the map answers with `icathos:selection`
//     (source "request"), and the unit card follows;
//   - Escape closes it; Back to map closes it.
// Screenshots and the recording go through the recorder guard (capture-guard.ts): this run's loopback
// page only, headless, with the panels' marker present. A self-test first shows the guard refusing
// a blank page and another origin. Exits non-zero when a check fails. Set ICATHOS_CHROME to the browser.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { build, preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ARGS = ['--force-color-profile=srgb', '--font-render-hinting=none'];
const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');
const BUILD = resolve(import.meta.dirname, '../../dist/app-board-check');

// String scripts, so no bundler helper names reach the page.
const LISTEN = `(() => {
  window.__boardCheck = { selections: [] };
  document.addEventListener('icathos:selection', (e) => window.__boardCheck.selections.push(e.detail));
})()`;
const READ = `(() => {
  const b = document.querySelector('[data-icathos-board]');
  const tab = document.querySelector('.icp-board-tab');
  const a = document.activeElement;
  return {
    open: !b.hidden,
    expanded: tab.getAttribute('aria-expanded'),
    hudHidden: getComputedStyle(document.querySelector('.icp-topbar')).visibility === 'hidden',
    columns: [...b.querySelectorAll('.icb-col')].map((c) => c.querySelector('.icb-col-name').textContent + ' ' + c.querySelectorAll('.icb-card').length),
    origin: b.querySelector('.icb-origin').textContent,
    mapSelected: window.__icathos.shown().selected,
    panelsSelected: window.__icathos.panelsSelected ? window.__icathos.panelsSelected() : null,
    unitName: document.querySelector('.icp-unit-name') ? document.querySelector('.icp-unit-name').textContent : null,
    selections: window.__boardCheck.selections.slice(),
    focus: a ? (a.dataset.tab || a.className || a.tagName) : null,
  };
})()`;

interface Read {
  open: boolean;
  expanded: string;
  hudHidden: boolean;
  columns: string[];
  origin: string;
  mapSelected: string | null;
  panelsSelected: string | null;
  unitName: string | null;
  selections: { unitId: string | null; source: string }[];
  focus: string | null;
}

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  await build({ configFile: CONFIG, logLevel: 'silent', build: { outDir: BUILD, emptyOutDir: true } });
  const server = await preview({ configFile: CONFIG, logLevel: 'silent', build: { outDir: BUILD }, preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ARGS });
  const failures: string[] = [];
  const results: Record<string, unknown> = {};
  const check = (ok: boolean, what: string) => {
    if (!ok) failures.push(what);
  };
  const app = `http://127.0.0.1:${port}`;
  const target: CaptureTarget = { origin: app, marker: '[data-icathos-panels]' };
  const open = async (page: Page, query: string) => {
    await page.goto(`${app}/${query}`);
    await page.waitForFunction('window.__icathos && window.__icathos.ready === true', null, { timeout: 60_000 });
    await page.evaluate(LISTEN);
  };
  const read = (page: Page) => page.evaluate(READ) as Promise<Read>;
  const ctx = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' };

  try {
    // The guard's self-test: a blank page and another origin with the marker are refused, and no file is written.
    {
      const refusals: Record<string, string> = {};
      const page = await browser.newPage();
      for (const [name, prep] of [['blank-page', async () => {}], ['other-origin-with-marker', async () => page.setContent('<div data-icathos-panels>not the app</div>')]] as const) {
        await prep();
        const file = resolve(out, `refused-${name}.png`);
        try {
          await guardedScreenshot(page, target, { path: file });
          refusals[name] = 'NOT REFUSED';
        } catch (e) {
          refusals[name] = e instanceof CaptureRefused ? 'refused' : `wrong error: ${String(e)}`;
        }
        check(!existsSync(file), `the guard wrote a file for ${name}`);
      }
      await page.close();
      results.guardSelfTest = refusals;
      check(Object.values(refusals).every((r) => r === 'refused'), `the guard refuses non-app targets: ${JSON.stringify(refusals)}`);
    }

    // The checks, on the manual clock (6 s in: everyone at their desks, as in the Scene desk's shots).
    {
      const page = await browser.newPage(ctx);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await open(page, '?clock=manual');
      await page.evaluate('window.__icathos.advance(6000)');
      await page.evaluate('window.__icathos.select(null)');
      await page.evaluate('window.__icathos.advance(50)');
      await guardedScreenshot(page, target, { path: resolve(out, 'app-map-1440x900.png') });

      await page.click('.icp-board-tab');
      const opened = await read(page);
      results.opened = opened;
      check(opened.open && opened.expanded === 'true' && opened.hudHidden, `the tab opens the board over the map (${JSON.stringify(opened)})`);
      check(opened.columns.reduce((n, c) => n + Number(c.split(' ').pop()), 0) > 0, `the board shows the map's snapshot: ${JSON.stringify(opened.columns)}`);
      check(/FIXTURE/.test(opened.origin), `the fixture label is on the board (${opened.origin})`);
      await guardedScreenshot(page, target, { path: resolve(out, 'app-board-1440x900.png') });

      // A real mouse click on Reviewer H's card (its lower part, not the title).
      const box = (await page.evaluate("(() => { const r = document.querySelector('.icb-card[data-task=\"fx-t4\"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 8 }; })()")) as { x: number; y: number };
      await page.mouse.click(box.x, box.y);
      await page.evaluate('window.__icathos.advance(50)');
      const picked = await read(page);
      results.picked = picked;
      check(!picked.open && picked.expanded === 'false' && !picked.hudHidden, `a card click closes the board (${JSON.stringify(picked)})`);
      check(picked.mapSelected === 'fx-reviewer', `the map selected the card's owner (${picked.mapSelected})`);
      check(JSON.stringify(picked.selections) === JSON.stringify([{ unitId: 'fx-reviewer', source: 'request' }]), `through the map's own selection request: ${JSON.stringify(picked.selections)}`);
      check(picked.panelsSelected === 'fx-reviewer' && picked.unitName === 'Reviewer H', `and the unit card follows (${picked.panelsSelected}, ${picked.unitName})`);
      check(picked.focus === 'icp-board-tab', `focus back on the Task board tab (${picked.focus})`);
      await guardedScreenshot(page, target, { path: resolve(out, 'app-card-selected-unit-1440x900.png') });

      // Escape and Back to map close it; neither changes the selection.
      await page.keyboard.press('Enter');
      const k = await read(page);
      await page.keyboard.press('Escape');
      const esc = await read(page);
      await page.click('.icp-board-tab');
      await page.click('.icb-back');
      const back = await read(page);
      results.closing = { enter: k.open, escape: esc.open, back: back.open, selected: back.mapSelected };
      check(k.open && !esc.open && !back.open && back.mapSelected === 'fx-reviewer' && back.selections.length === 1, `Enter opens, Escape and Back to map close, the selection stays (${JSON.stringify(results.closing)})`);
      check(errors.length === 0, `console errors: ${errors.join('; ')}`);
      await page.close();
    }

    // A short recording (page frames only, through the guard), on the real clock: the map, the Task board
    // tab, a card click back to the map with its unit selected, then another.
    {
      const page = await browser.newPage(ctx);
      await open(page, '');
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(4500); // units walk to their desks
      await page.click('.icp-board-tab');
      await rec.hold(1600);
      await page.hover('.icb-card[data-task="fx-t2"]');
      await rec.hold(500);
      await page.click('.icb-card[data-task="fx-t2"] .icb-hit');
      await rec.hold(1800);
      await page.click('.icp-board-tab');
      await rec.hold(900);
      await page.hover('.icb-card[data-task="fx-t4"]');
      await rec.hold(500);
      await page.click('.icb-card[data-task="fx-t4"] .icb-hit');
      await rec.hold(1800);
      results.recordingFrames = await rec.save(browser, resolve(out, 'app-board-recording.webm'));
      const end = await read(page);
      check(end.mapSelected === 'fx-reviewer', `the recording ends with the clicked card's owner selected on the map (${end.mapSelected})`);
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.httpServer.close(() => done()));
  }
  writeFileSync(resolve(out, 'results.json'), JSON.stringify({ failures, ...results }, null, 2));
  return { failures };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/app-board-shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4813));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all app-page board checks passed; shots in', resolve(out));
}
