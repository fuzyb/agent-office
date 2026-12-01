// Deterministic headless screenshots, DOM checks and a short recording of the Task board preview.
//
//   npx vite build --config icathos/board/vite.config.ts
//   node --import tsx icathos/tests/panels/board-shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4799), opens it in headless Chrome
// through playwright-core (page captures only: never the desktop or other windows), checks what the
// board says and that the keyboard reaches it, takes each shot, records a short video, and stops the
// server. Every screenshot and recorded stretch goes through the recorder guard (capture-guard.ts):
// it refuses unless the target is this run's preview page in a headless browser, and a self-test
// first proves that it refuses anything else. Set ICATHOS_CHROME to the browser to use. Exits
// non-zero when a check fails.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const SHOTS = [
  { name: 'board-1920x1080', width: 1920, height: 1080, query: '' },
  { name: 'board-1366x768', width: 1366, height: 768, query: '' },
  { name: 'board-1440x900', width: 1440, height: 900, query: '' },
  { name: 'board-1366x768-galexii', width: 1366, height: 768, query: 'tab=galexii' },
  { name: 'board-1366x768-all', width: 1366, height: 768, query: 'tab=all' },
  { name: 'board-1366x768-resyncing', width: 1366, height: 768, query: 'status=resyncing' },
  { name: 'board-1366x768-connecting', width: 1366, height: 768, query: 'status=connecting' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// A plain string, so the bundler's helper names never reach the page.
const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (e) => (e ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const back = q('.icb-back');
  return {
    title: t(q('.icb-h1')),
    tabs: [...document.querySelectorAll('.icb-tab')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '')),
    scope: t(q('.icb-scope')),
    conn: q('.icb-conn').textContent,
    status: q('.icb-board').dataset.status,
    back: { disabled: back.disabled, title: back.title },
    columns: [...document.querySelectorAll('.icb-col')].map((c) => ({
      name: c.querySelector('.icb-col-name').textContent,
      count: c.querySelector('.icb-count').textContent,
      cards: [...c.querySelectorAll('.icb-card')].map((k) => t(k)),
    })),
    foot: t(q('.icb-foot')),
    text: q('.icb-board').innerText,
    hscroll: q('.icb-columns').scrollWidth > q('.icb-columns').clientWidth + 1,
  };
})()`;

interface Read {
  title: string;
  tabs: string[];
  scope: string;
  conn: string;
  status: string;
  back: { disabled: boolean; title: string };
  columns: { name: string; count: string; cards: string[] }[];
  foot: string;
  text: string;
  hscroll: boolean;
}

const read = (page: Page) => page.evaluate(READ) as Promise<Read>;

async function open(page: Page, port: number, query = ''): Promise<void> {
  await page.goto(`http://127.0.0.1:${port}/${query ? `?${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosBoard?.ready === true, null, { timeout: 30_000 });
}

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../board/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (!ok) failures.push(what);
  };
  const results: Record<string, unknown> = {};
  // The recorder guard: every capture must be of this run's preview page, in this headless browser.
  const target: CaptureTarget = { origin: `http://127.0.0.1:${port}`, marker: '[data-icathos-board]' };
  try {
    // The guard's self-test: it must refuse anything that isn't the app page, and write nothing.
    {
      const refusals: Record<string, string> = {};
      const attempt = async (name: string, page: Page) => {
        const file = resolve(out, `refused-${name}.png`);
        try {
          await guardedScreenshot(page, target, { path: file });
          refusals[name] = 'NOT REFUSED';
        } catch (e) {
          refusals[name] = e instanceof CaptureRefused ? 'refused' : `wrong error: ${String(e)}`;
        }
        check(!existsSync(file), `the guard wrote a file for ${name}`);
      };
      const blank = await browser.newPage();
      await attempt('blank-page', blank);
      await blank.setContent('<div data-icathos-board>not the preview</div>');
      await attempt('other-origin-with-marker', blank);
      await blank.close();
      const noMarker = await browser.newPage();
      await open(noMarker, port);
      await noMarker.evaluate("document.querySelector('[data-icathos-board]').remove()");
      await attempt('preview-without-the-app', noMarker);
      await noMarker.close();
      const headful = await browser.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0 Safari/537.36' });
      const disguised = await headful.newPage();
      await open(disguised, port);
      await attempt('not-a-headless-browser', disguised);
      await headful.close();
      results.guardSelfTest = refusals;
      check(Object.values(refusals).every((r) => r === 'refused'), `the recorder guard refuses every non-app target: ${JSON.stringify(refusals)}`);
    }

    for (const s of SHOTS) {
      const page = await browser.newPage({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 1 });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await open(page, port, s.query);
      await guardedScreenshot(page, target, { path: resolve(out, `${s.name}.png`) });
      const r = await read(page);
      results[s.name] = { ...r, text: undefined, errors };
      check(errors.length === 0, `${s.name}: console errors ${errors.join('; ')}`);
      if (s.query !== 'status=connecting') check(!r.hscroll || s.width < 1366, `${s.name}: the five columns need a horizontal scroll`);
      check(!/paus/i.test(r.text), `${s.name}: "paused" on the board`);
      check(!/milestone/i.test(r.text), `${s.name}: "milestone" on the board`);
      await page.close();
    }

    // The fixture board (Icathos).
    const b = results['board-1366x768'] as Read;
    check(b.title === 'Task board', 'title');
    check(JSON.stringify(b.tabs) === JSON.stringify(['Icathos [on]', 'Galexii', 'All']), `tabs ${JSON.stringify(b.tabs)}`);
    check(b.scope === 'Icathos · tasks done / total 0 / 5', `scope ${b.scope}`);
    check(JSON.stringify(b.columns.map((c) => [c.name, c.count])) === JSON.stringify([['To do', '0'], ['In progress', '3'], ['In review', '2'], ['Ready to merge', '0'], ['Done', '0']]), `columns ${JSON.stringify(b.columns.map((c) => [c.name, c.count]))}`);
    const builder = b.columns[1].cards.find((c) => c.startsWith('World scene'));
    check(builder === 'World scene: citadel tiles and ruins Builder 2 3 of 5 steps done · Lighting 60% No PR yet Checks running Show on map', `Builder 2's card: ${builder}`);
    const reviewer = b.columns[2].cards.find((c) => c.startsWith('Review the scene'));
    check(reviewer === 'Review the scene skeleton PR Reviewer H 1 of 3 steps done · Reading diff 33% PR #1 · example/fixture Checks passed Show on map', `Reviewer H's card: ${reviewer}`);
    const pkg = b.columns[1].cards.find((c) => c.startsWith('Package approval'));
    check(/Needs your OK on a package/.test(pkg ?? ''), `the blocker shows on its card: ${pkg}`);
    check(b.columns[3].cards.length === 0 && b.columns[4].cards.length === 0, 'Ready to merge and Done are empty in the fixture (said as "No tasks")');
    check(b.back.disabled && /no map to go back to/i.test(b.back.title), `Back to map disabled with its reason (${JSON.stringify(b.back)})`);
    check(/FIXTURE: sample data, not live workers/.test(b.foot) && /Moving cards and reprioritising are not in the feed yet/.test(b.foot), `foot: ${b.foot}`);
    check(b.conn === '' && b.status === 'live', 'live shows no badge');
    const g = results['board-1366x768-galexii'] as Read;
    check(JSON.stringify(g.columns[0].cards) === JSON.stringify(['Galexii glass cards, option B No owner No progress reported No PR yet Checks unknown']), `Galexii card: ${JSON.stringify(g.columns[0].cards)}`);
    const r = results['board-1366x768-resyncing'] as Read;
    check(r.conn === 'Resyncing · not live' && r.status === 'resyncing', `resyncing badge (${r.conn})`);
    const c = results['board-1366x768-connecting'] as Read;
    check(c.conn === 'Connecting… · not live' && c.columns.length === 0 && c.foot.indexOf('FIXTURE') === -1, 'connecting shows no cards and no fixture label yet');

    // Interaction: keyboard tabs, Show on map, focus kept across an update, a late reply, an unknown status.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      await page.keyboard.press('Tab'); // Icathos tab
      await page.keyboard.press('Tab'); // Galexii tab
      await page.keyboard.press('Enter');
      const afterKey = await read(page);
      check(afterKey.tabs[1] === 'Galexii [on]' && /Galexii/.test(afterKey.scope), `keyboard switches tabs (${JSON.stringify(afterKey.tabs)})`);
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
      check(ring !== 'none', 'a visible focus ring on the tabs');
      await page.click('.icb-tab[data-tab="icathos"]');
      await page.focus('.icb-show[data-show="fx-t2"]');
      await page.keyboard.press('Enter');
      const asked = (await page.evaluate('window.__icathosBoard.highlighted()')) as string[];
      const said = await page.evaluate(() => document.querySelector('.icb-said')!.textContent);
      check(JSON.stringify(asked) === JSON.stringify(['fx-builder']) && said === 'Highlighted Builder 2 on the map.', `Show on map asks for the owner unit (${JSON.stringify(asked)}, ${said})`);
      // A data change (the reviewer's task moves to Done) keeps focus on the same card's button.
      await page.evaluate(() => {
        const t = window.__icathosBoard!.snapshot().tasks.find((x) => x.id === 'fx-t4')!;
        window.__icathosBoard!.upsertTask({ ...t, column: 'done' });
      });
      const focused = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.show);
      const moved = await read(page);
      check(focused === 'fx-t2', `focus kept across an update (${focused})`);
      check(moved.columns[4].count === '1' && moved.scope === 'Icathos · tasks done / total 1 / 5', `a task moved by the feed lands in Done (${moved.scope})`);
      // Back to map is disabled: a forced click does nothing, raises nothing.
      await page.click('.icb-back', { force: true });
      // A late reply (older seq, same epoch) is not live; catching up is.
      await page.evaluate('window.__icathosBoard.deliverAt(20)');
      await page.evaluate('window.__icathosBoard.deliverAt(15)');
      const late = await read(page);
      await page.evaluate('window.__icathosBoard.deliverAt(21)');
      const caught = await read(page);
      check(late.conn === 'Resyncing · not live' && caught.conn === '', `a late reply isn't live (${late.conn} / ${caught.conn})`);
      await page.evaluate("window.__icathosBoard.setStatus('gap')");
      check((await read(page)).conn === 'Resyncing · not live', 'an unknown status is "Resyncing · not live"');
      await page.close();
    }

    // Reduced motion: no transitions on the bars.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
      await open(page, port);
      const dur = await page.evaluate(() => getComputedStyle(document.querySelector('.icb-bar-fill')!).transitionDuration);
      check(dur === '0s', `reduced motion transition ${dur}`);
      await page.close();
    }

    // A short recording (page frames only): tabs are switched, the feed moves a task to Done and its
    // bar follows, Show on map is pressed, then the store goes "Resyncing · not live" and back.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(1000);
      for (const tab of ['galexii', 'all', 'icathos']) {
        await page.click(`.icb-tab[data-tab="${tab}"]`);
        await rec.hold(900);
      }
      await page.evaluate(() => {
        const t = window.__icathosBoard!.snapshot().tasks.find((x) => x.id === 'fx-t5')!;
        window.__icathosBoard!.upsertTask({ ...t, column: 'done' });
      });
      await rec.hold(1300);
      await page.evaluate(() => {
        const t = window.__icathosBoard!.snapshot().tasks.find((x) => x.id === 'fx-t2')!;
        window.__icathosBoard!.upsertTask({ ...t, progress: { done: 4, planned: 5, label: 'Self-check' } });
      });
      await rec.hold(1300);
      await page.click('.icb-show[data-show="fx-t2"]');
      await rec.hold(1000);
      await page.evaluate("window.__icathosBoard.setStatus('resyncing')");
      await rec.hold(1300);
      await page.evaluate("window.__icathosBoard.setStatus('live')");
      await rec.hold(900);
      results.recordingFrames = await rec.save(browser, resolve(out, 'board-recording.webm'));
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
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/board-shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4799));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all board checks passed; shots in', resolve(out));
}
