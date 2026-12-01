// Deterministic headless screenshots, DOM checks and a short recording of the panels preview.
//
//   npx vite build --config icathos/panels/vite.config.ts
//   node --import tsx icathos/tests/panels/shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4796), opens it in headless Chrome
// through playwright-core with the clock on manual (fixture time), checks what the panels say and
// that the keyboard reaches them, takes each shot, records a short video, and stops the server.
// Every screenshot and recorded stretch goes through the recorder guard (capture-guard.ts): it
// refuses unless the target is this run's preview page in a headless browser, and a self-test first
// proves that it refuses anything else. Set ICATHOS_CHROME to the browser to use. Exits non-zero
// when a check fails.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

interface Shot {
  name: string;
  width: number;
  height: number;
  query?: string;
}

const SHOTS: Shot[] = [
  { name: 'panels-hud-1920x1080', width: 1920, height: 1080 },
  { name: 'panels-hud-1366x768', width: 1366, height: 768 },
  { name: 'panels-hud-1440x900', width: 1440, height: 900 },
  { name: 'panels-hud-1366x768-connecting', width: 1366, height: 768, query: 'status=connecting' },
  { name: 'panels-hud-1366x768-resyncing', width: 1366, height: 768, query: 'status=resyncing' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ARGS = ['--force-color-profile=srgb', '--font-render-hinting=none'];

async function open(page: Page, port: number, query?: string): Promise<void> {
  await page.goto(`http://127.0.0.1:${port}/?clock=manual${query ? `&${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosPanels?.ready === true, null, { timeout: 30_000 });
}

interface UsageRead {
  text: string;
  label: string;
  title: string;
  session: string;
  weekly: string;
  today: string | null;
  meterNow: string | null;
}
interface TopBarRead {
  wordmark: string;
  districts: string[];
  districtNames: { title: string; label: string }[];
  claude: UsageRead;
  codex: UsageRead;
  approvals: string;
  approvalsCount: string;
  approvalsDisabled: boolean;
  update: { disabled: boolean; why: string };
  board: { text: string; disabled: boolean; why: string };
  origin: string | null;
  conn: string;
  pointerEvents: string;
}

// A plain string, so the bundler's helper names (tsx's __name) never reach the page.
const READ_TOP_BAR = `(() => {
  const q = (s) => document.querySelector(s);
  const usage = (p) => {
    const el = q('.icp-usage[data-provider="' + p + '"]');
    return {
      text: el.innerText.replace(/\\s+/g, ' ').trim(),
      label: el.getAttribute('aria-label'),
      title: el.title,
      session: el.dataset.session,
      weekly: el.dataset.weekly,
      today: el.dataset.today ?? null,
      meterNow: el.querySelector('.icp-bar-session').getAttribute('aria-valuenow'),
    };
  };
  return {
    wordmark: q('.icp-wordmark').textContent,
    districts: [...document.querySelectorAll('.icp-district')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '')),
    districtNames: [...document.querySelectorAll('.icp-district')].map((b) => ({ title: b.title, label: b.getAttribute('aria-label') })),
    claude: usage('claude'),
    codex: usage('codex'),
    approvals: q('.icp-approvals').getAttribute('aria-label'),
    approvalsCount: q('.icp-count').textContent,
    approvalsDisabled: q('.icp-approvals').disabled,
    update: { disabled: q('.icp-update').disabled, why: q('.icp-update').title },
    board: { text: q('.icp-board-tab').textContent, disabled: q('.icp-board-tab').disabled, why: q('.icp-board-tab').title },
    origin: q('.icp-origin').hidden ? null : q('.icp-origin').textContent,
    conn: q('.icp-conn').textContent,
    pointerEvents: getComputedStyle(q('.icp-overlay')).pointerEvents,
  };
})()`;

/** What the top bar says, read from the DOM. */
async function readTopBar(page: Page): Promise<TopBarRead> {
  return page.evaluate(READ_TOP_BAR) as Promise<TopBarRead>;
}

function check(failures: string[], ok: boolean, what: string): void {
  if (!ok) failures.push(what);
}

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../panels/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ARGS });
  const failures: string[] = [];
  const results: Record<string, unknown> = {};
  // The recorder guard: every capture must be of this run's preview page, in this headless browser.
  const target: CaptureTarget = { origin: `http://127.0.0.1:${port}`, marker: '[data-icathos-panels]' };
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
        check(failures, !existsSync(file), `the guard wrote a file for ${name}`);
      };
      const blank = await browser.newPage();
      await attempt('blank-page', blank);
      await blank.setContent('<div data-icathos-panels>not the preview</div>');
      await attempt('other-origin-with-marker', blank);
      await blank.close();
      const noMarker = await browser.newPage();
      await open(noMarker, port);
      await noMarker.evaluate("document.querySelector('[data-icathos-panels]').remove()");
      await attempt('preview-without-the-app', noMarker);
      await noMarker.close();
      const headful = await browser.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0 Safari/537.36' });
      const disguised = await headful.newPage();
      await open(disguised, port);
      await attempt('not-a-headless-browser', disguised);
      await headful.close();
      results.guardSelfTest = refusals;
      check(failures, Object.values(refusals).every((r) => r === 'refused'), `the recorder guard refuses every non-app target: ${JSON.stringify(refusals)}`);
    }

    for (const s of SHOTS) {
      const page = await browser.newPage({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 1 });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await open(page, port, s.query);
      await guardedScreenshot(page, target, { path: resolve(out, `${s.name}.png`) });
      const bar = await readTopBar(page);
      // The top bar must fit on one row at these sizes (no wrap under the wordmark).
      const height = await page.evaluate(() => document.querySelector('.icp-topbar')!.getBoundingClientRect().height);
      // No usage row spills out of its block.
      const spill = await page.evaluate(() => [...document.querySelectorAll('.icp-usage-row')].filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => (r as HTMLElement).innerText));
      results[s.name] = { bar, topbarHeight: height, errors };
      check(failures, errors.length === 0, `${s.name}: console errors ${errors.join('; ')}`);
      check(failures, height < 80, `${s.name}: the top bar wrapped (${height}px)`);
      check(failures, spill.length === 0, `${s.name}: usage text overflows its block: ${JSON.stringify(spill)}`);
      await page.close();
    }

    // What the live fixture says.
    const live = (results['panels-hud-1366x768'] as { bar: TopBarRead }).bar;
    check(failures, live.wordmark === 'ICATHOS', 'wordmark');
    check(failures, JSON.stringify(live.districts) === JSON.stringify(['Icathos [on]', 'Galexii']), `districts ${JSON.stringify(live.districts)}`);
    // Review finding 2: district names are the ids in title case; their real names and milestones are not in the feed yet, and the tabs say so.
    check(
      failures,
      JSON.stringify(live.districtNames) ===
        JSON.stringify([
          { title: 'district "icathos": its name and milestone are not in the feed yet, so this is its id', label: 'Icathos: district "icathos": its name and milestone are not in the feed yet, so this is its id' },
          { title: 'district "galexii": its name and milestone are not in the feed yet, so this is its id', label: 'Galexii: district "galexii": its name and milestone are not in the feed yet, so this is its id' },
        ]),
      `district tabs say their names aren't in the feed: ${JSON.stringify(live.districtNames)}`,
    );
    check(failures, live.claude.text === 'Claude · session 34% · resets 3:10 PM weekly 16% today 5%', `claude: ${live.claude.text}`);
    check(failures, live.claude.meterNow === '34', 'claude meter 34');
    check(failures, live.codex.text === 'Codex · session unknown weekly unknown today unknown', `codex: ${live.codex.text}`);
    check(failures, live.codex.meterNow === null && live.codex.session === 'unknown' && live.codex.today === 'unknown', 'codex meter has no value');
    // Review finding 3: the usage is the provider's, shared by all its workers.
    check(failures, live.claude.label === 'Claude usage, provider usage, shared by all Claude workers, display only' && live.claude.title.startsWith('Claude usage: provider usage, shared by all Claude workers (display only).'), `claude usage says it's shared: ${live.claude.label} / ${live.claude.title.split('\n')[0]}`);
    check(failures, live.codex.label === 'Codex usage, provider usage, shared by all Codex workers, display only', `codex usage says it's shared: ${live.codex.label}`);
    // Review finding 1: approvals aren't in the feed, so no derived count; the button is natively disabled with its reason.
    check(failures, live.approvalsCount === 'not in the feed yet' && live.approvals === 'Approvals: not in the feed yet' && live.approvalsDisabled === true, `approvals ${live.approvals} / ${live.approvalsCount} / disabled ${live.approvalsDisabled}`);
    // The Chief's list: Update & restart natively disabled with its reason.
    check(failures, live.update.disabled === true && /no update command/.test(live.update.why ?? ''), 'update natively disabled with its reason');
    check(failures, live.board.text === 'Task board' && live.board.disabled && /Task board screen comes in the next panels PR/.test(live.board.why), `Task board tab disabled with its reason (${JSON.stringify(live.board)})`);
    check(failures, live.origin === 'FIXTURE: sample data, not live workers', `origin badge ${live.origin}`);
    check(failures, live.pointerEvents === 'none', 'the overlay lets clicks through to the canvas');
    const connecting = (results['panels-hud-1366x768-connecting'] as { bar: TopBarRead }).bar;
    check(failures, connecting.conn === 'Connecting… · not live' && connecting.claude.text.includes('…') && connecting.origin === null, `connecting shows no figures and says not live (${connecting.conn})`);
    check(failures, live.conn === '', 'live shows no connection badge');
    // Resyncing: the last synced figures stay, dimmed, and the bar says plainly it is not live.
    const resync = (results['panels-hud-1366x768-resyncing'] as { bar: TopBarRead }).bar;
    check(failures, resync.conn === 'Resyncing · not live', `resyncing badge (${resync.conn})`);
    check(failures, resync.claude.text === live.claude.text, 'resyncing keeps the last synced figures');

    // Fail closed: a status the panels don't know (a later API's, or a bug's) is never shown as live.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      await page.evaluate("window.__icathosPanels.setStatus('gap')");
      const odd = await readTopBar(page);
      const dimmed = await page.evaluate(() => document.querySelector('.icp-topbar')!.getAttribute('data-status'));
      results.unknownStatus = { conn: odd.conn, dimmed };
      check(failures, odd.conn === 'Resyncing · not live' && dimmed === 'resyncing', `an unknown status shows "Resyncing · not live" (${odd.conn}, ${dimmed})`);
      await page.close();
    }

    // "today" never shows a false 0%: a server "today 0%" whose last weekly reading is from before midnight reads unknown.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      await page.evaluate(() => {
        const u = window.__icathosPanels!.snapshot().usage.find((x) => x.provider === 'claude')!;
        // Last reading 23:55 the night before (New York): a server "today" of 0 with nothing measured since midnight.
        window.__icathosPanels!.setUsage({ ...u, weekly: { ...u.weekly, observedAt: '2026-12-01T04:55:00.000Z' }, today: { ...u.today, usedPctOfWeekly: 0, throughObservedAt: null } });
      });
      const bar = await readTopBar(page);
      results.todayBeforeMidnight = bar.claude;
      check(failures, bar.claude.today === 'unknown' && / today unknown$/.test(bar.claude.text), `today before midnight (${bar.claude.text})`);
      // describeToday's stale rule: 15 minutes on, the latest reading in today's number is older than staleAfterMs (10 min).
      await page.goto(page.url());
      await page.waitForFunction(() => window.__icathosPanels?.ready === true);
      await page.evaluate(() => window.__icathosPanels!.advance(15 * 60_000));
      const later = await readTopBar(page);
      results.todayStale = later.claude;
      check(failures, later.claude.today === 'stale' && / today 5%$/.test(later.claude.text), `today stale after 15 min (${later.claude.today}: ${later.claude.text})`);
      await page.close();
    }

    // Stage 2 has no paused state (Sky, 7320139175): the word never appears on the panels, even though a fixture worker reports it.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      const text = await page.evaluate(() => (document.querySelector('.icp-overlay') as HTMLElement).innerText);
      check(failures, !/paus/i.test(text), `"paused" shown on the panels: ${text}`);
      await page.close();
    }

    // Keyboard: Tab reaches the districts and both usage groups, with a visible focus ring. The
    // disabled commands (Task board, Approvals, Update & restart) are skipped: they can't be focused
    // or clicked, and their reasons are in their tooltips and described-by notes.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      const order: string[] = [];
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('Tab');
        order.push(await page.evaluate(() => {
          const a = document.activeElement as HTMLElement;
          if (!a || a === document.body) return 'body';
          const ring = getComputedStyle(a).outlineStyle !== 'none';
          return `${a.dataset.district ?? a.dataset.provider ?? a.className}${ring ? '' : ' (no ring)'}`;
        }));
      }
      results.keyboard = order;
      check(failures, JSON.stringify(order.slice(0, 4)) === JSON.stringify(['icathos', 'galexii', 'claude', 'codex']), `tab order ${JSON.stringify(order)}`);
      check(failures, !order.some((o) => /icp-approvals|icp-update|icp-board-tab/.test(o)), `a disabled command took focus: ${JSON.stringify(order)}`);
      // Back to the Codex usage group for the focus picture and the focus-survives-updates check.
      await page.focus('.icp-usage[data-provider="codex"]');
      await guardedScreenshot(page, target, { path: resolve(out, 'panels-hud-1366x768-keyboard-focus.png'), clip: { x: 0, y: 0, width: 1366, height: 120 } });
      // Data changes don't steal focus.
      await page.evaluate(() => {
        const u = window.__icathosPanels!.snapshot().usage.find((x) => x.provider === 'claude')!;
        window.__icathosPanels!.setUsage({ ...u, session: { ...u.session, usedPct: 41 } });
      });
      const still = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.provider);
      check(failures, still === 'codex', `focus kept across an update (${still})`);
      // A disabled command can't be clicked: forced clicks on Approvals and Update do nothing and raise nothing.
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.click('.icp-approvals', { force: true });
      await page.click('.icp-update', { force: true });
      check(failures, errors.length === 0, `clicking disabled top-bar commands raised errors: ${errors.join('; ')}`);
      await page.close();
    }

    // Reduced motion: no transitions on the bars.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
      await open(page, port);
      const dur = await page.evaluate(() => getComputedStyle(document.querySelector('.icp-bar-fill')!).transitionDuration);
      results.reducedMotionTransition = dur;
      check(failures, dur === '0s', `reduced motion transition ${dur}`);
      await page.close();
    }

    // A short recording (page frames only, through the guard): usage readings arrive (fixture driver),
    // the bars follow, one crosses the 80% warning line, then the clock runs on until the reading goes
    // stale and later resets.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(1000);
      for (const pct of [48, 63, 82]) {
        await page.evaluate((p) => {
          const u = window.__icathosPanels!.snapshot().usage.find((x) => x.provider === 'claude')!;
          window.__icathosPanels!.setUsage({ ...u, session: { ...u.session, usedPct: p } });
        }, pct);
        await rec.hold(1200);
      }
      for (const b of ['galexii', 'icathos']) {
        await page.focus(`.icp-district[data-district="${b}"]`);
        await page.keyboard.press('Enter');
        await rec.hold(600);
      }
      await page.evaluate(() => window.__icathosPanels!.setStatus('resyncing')); // the store lost its place: not live
      await rec.hold(1500);
      await page.evaluate(() => window.__icathosPanels!.setStatus('live'));
      await rec.hold(800);
      await page.evaluate(() => window.__icathosPanels!.advance(15 * 60_000)); // 15 min on: readings go stale
      await rec.hold(1500);
      await page.evaluate(() => window.__icathosPanels!.advance(3 * 3600_000)); // past 3:10 PM: the session window resets
      await rec.hold(1500);
      results.recordingFrames = await rec.save(browser, resolve(out, 'panels-hud-recording.webm'));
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
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4796));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all panel checks passed; shots in', resolve(out));
}
