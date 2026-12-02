// Deterministic headless screenshots, DOM checks and a short recording of the Sites panel preview.
//
//   npx vite build --config icathos/panels/sites/vite.config.ts
//   node --import tsx icathos/tests/panels/sites-shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4811), opens it in headless Chrome
// through playwright-core, checks what the panel says, takes each shot, records a short video, and
// stops the server. Every screenshot and recorded stretch goes through the recorder guard
// (capture-guard.ts): it refuses unless the target is this run's preview page in a headless browser,
// and a self-test first proves it refuses anything else. Exits non-zero when a check fails.
// The preview shows FIXTURE readings only: nothing is read from this PC or the live sites.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const SHOTS = [
  { name: 'sites-1920x1080', width: 1920, height: 1080, query: 'fixture=waiting' },
  { name: 'sites-1366x768', width: 1366, height: 768, query: 'fixture=waiting' },
  { name: 'sites-1440x900', width: 1440, height: 900, query: 'fixture=waiting' },
  { name: 'sites-1440x900-steps', width: 1440, height: 900, query: 'fixture=waiting&steps=open' },
  { name: 'sites-1366x768-down', width: 1366, height: 768, query: 'fixture=down' },
  { name: 'sites-1366x768-unread', width: 1366, height: 768, query: 'fixture=unread' },
  { name: 'sites-1366x768-empty', width: 1366, height: 768, query: '' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// A plain string, so the bundler's helper names never reach the page.
const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (e) => (e && !e.closest('[hidden]') ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const btn = (a) => { const b = q('[data-action="' + a + '"]'); return { disabled: b.disabled, title: b.title }; };
  return {
    h1: t(q('.ics-h1')),
    read: q('.ics-read').textContent,
    items: [...document.querySelectorAll('.ics-item')].map((b) => t(b) + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '')),
    chips: [...document.querySelectorAll('.ics-card .ics-chips .ics-chip')].map((c) => c.dataset.role + ': ' + c.textContent),
    live: [...document.querySelectorAll('.ics-card .ics-sec:nth-child(1) .ics-row')].map(t),
    main: t(q('.ics-main')),
    waiting: [...document.querySelectorAll('.ics-group')].map(t),
    flags: [...document.querySelectorAll('.ics-flags .ics-row')].map(t),
    health: [...document.querySelectorAll('.ics-check')].map(t),
    steps: [...document.querySelectorAll('.ics-steps li')].length,
    deploy: btn('deploy'), web: btn('deploy-web'),
    rollback: q('[data-action="rollback"]') !== null,
    why: t(q('.ics-card .ics-why')),
    empty: t(q('.ics-empty')),
    back: { disabled: q('.ics-back').disabled, title: q('.ics-back').title },
    foot: t(q('.ics-foot')),
    text: q('.ics-sites').innerText,
    html: q('.ics-sites').outerHTML,
  };
})()`;

interface Btn { disabled: boolean; title: string }
interface Read {
  h1: string; read: string; items: string[]; chips: string[]; live: string[]; main: string | null; waiting: string[]; flags: string[]; health: string[];
  steps: number; deploy: Btn; web: Btn; rollback: boolean; why: string | null; empty: string | null; back: Btn; foot: string; text: string; html: string;
}

const read = (page: Page) => page.evaluate(READ) as Promise<Read>;

async function open(page: Page, port: number, query = ''): Promise<void> {
  await page.goto(`http://127.0.0.1:${port}/${query ? `?${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosSites?.ready === true, null, { timeout: 30_000 });
}

/** Secret-shaped text that must never be on the panel. */
const SECRETS = [/gh[pousr]_[A-Za-z0-9]{16,}/, /github_pat_/i, /postgres(ql)?:\/\//i, /[?&](token|key|password|secret)=/i, /\b[0-9a-f]{32}\b/i, /password\s*[:=]/i, /Bearer\s+\S{8,}/, /[A-Za-z]:\\/];

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../panels/sites/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (!ok) failures.push(what);
  };
  const results: Record<string, unknown> = {};
  const target: CaptureTarget = { origin: `http://127.0.0.1:${port}`, marker: '[data-icathos-sites]' };
  try {
    // The recorder guard's self-test: it must refuse anything that isn't the app page, and write nothing.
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
      await blank.setContent('<div data-icathos-sites>not the preview</div>');
      await attempt('other-origin-with-marker', blank);
      await blank.close();
      const noMarker = await browser.newPage();
      await open(noMarker, port);
      await noMarker.evaluate("document.querySelector('[data-icathos-sites]').remove()");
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
      const requests: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      page.on('request', (r) => requests.push(r.url()));
      await open(page, port, s.query);
      await guardedScreenshot(page, target, { path: resolve(out, `${s.name}.png`) });
      const r = await read(page);
      results[s.name] = { ...r, text: undefined, html: undefined, errors };
      check(errors.length === 0, `${s.name}: console errors ${errors.join('; ')}`);
      // The preview reads nothing live: every request stays on the preview server.
      check(requests.every((u) => u.startsWith(target.origin)), `${s.name}: a request left the preview: ${requests.filter((u) => !u.startsWith(target.origin)).join(', ')}`);
      for (const re of SECRETS) check(!re.test(r.text) && !re.test(r.html), `${s.name}: secret-shaped text on the panel (${String(re)})`);
      const shownHidden = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ics-sites [hidden]')].filter((el) => el.getBoundingClientRect().height > 0).map((el) => el.className));
      check(shownHidden.length === 0, `${s.name}: hidden elements still on screen: ${JSON.stringify(shownHidden)}`);
      check(r.rollback === false, `${s.name}: Roll back is shown without a recorded rollback point`);
      if (s.query) for (const b of [r.deploy, r.web]) check(b.disabled && /only reads/.test(b.title) && /S4-D2/.test(b.title), `${s.name}: a deploy button is not disabled with its reason`);
      // Nothing overflows the viewport sideways.
      const sideways = await page.evaluate(() => document.querySelector('.ics-sites')!.scrollWidth > window.innerWidth);
      check(!sideways, `${s.name}: the panel scrolls sideways`);
      await page.close();
    }

    const w = results['sites-1366x768'] as Read;
    check(w.h1 === 'Sites · 1 site', `h1 ${w.h1}`);
    check(w.read === 'Read Dec 1, 12:29 PM', `read time ${w.read}`);
    check(JSON.stringify(w.items) === JSON.stringify(['Galexii fuzyb/ao-hq-001-lead-capture · main All checks up 3 commits waiting · 1 migration [on]']), `items ${JSON.stringify(w.items)}`);
    check(JSON.stringify(w.chips) === JSON.stringify(['health: All checks up', 'waiting: 3 commits waiting · 1 migration']), `chips ${JSON.stringify(w.chips)}`);
    check(JSON.stringify(w.live) === JSON.stringify([
      'API commit 9e8d7c6 Worker ao-hq-001-api · version unknown',
      'Web app commit 9e8d7c6 Worker galexii-web · version unknown',
      'Database migrations through 0044',
      'Last recorded 2026-11-30T21:04:12 from the deploy state file',
    ]), `live ${JSON.stringify(w.live)}`);
    check(/^main is at f1c2a3b on this PC, last fetched Dec 1, 12:16 PM\./.test(w.main ?? ''), `main: ${w.main}`);
    check(w.waiting.length === 2 && /^API 1 commit f1c2a3b Sample: creator payouts/.test(w.waiting[0]) && /^Web app 3 commits/.test(w.waiting[1]), `waiting ${JSON.stringify(w.waiting)}`);
    check(/^Migrations 1 migration waiting 0045_sample_payout_months\. Applying one changes the production database/.test(w.flags[0] ?? '') && w.flags[1] === 'Packages no change', `flags ${JSON.stringify(w.flags)}`);
    check(w.health.length === 4 && w.health[0] === 'API Up · 182 ms ao-hq-001-api.ao-hq-api.workers.dev/health', `health ${JSON.stringify(w.health)}`);
    check(w.steps === 16, `steps ${w.steps}`);
    check(/only reads/.test(w.why ?? ''), `why ${w.why}`);
    check(w.back.disabled && /no map to go back to/i.test(w.back.title), 'Back to map disabled with its reason');
    check(/^FIXTURE: sample site readings/.test(w.foot), `fixture label: ${w.foot}`);

    const d = results['sites-1366x768-down'] as Read;
    check(JSON.stringify(d.chips) === JSON.stringify(['health: 1 check down', 'waiting: Up to date']), `down chips ${JSON.stringify(d.chips)}`);
    check(d.health[1] === 'Database Down · The database answered "down". ao-hq-001-api.ao-hq-api.workers.dev/v1/health/db' && /^Web app on workers\.dev Unknown · No answer in 10 s\./.test(d.health[3]), `down health ${JSON.stringify(d.health)}`);

    const u = results['sites-1366x768-unread'] as Read;
    check(JSON.stringify(u.chips) === JSON.stringify(['health: Health unknown', 'waiting: Waiting: unknown']), `unread chips ${JSON.stringify(u.chips)}`);
    check(u.live.every((l) => / unknown /.test(`${l} `)) && u.flags.every((f) => /unknown/.test(f)), `unread rows say unknown: ${JSON.stringify(u.live)} ${JSON.stringify(u.flags)}`);
    check(!/\b0%|\b0 commits|Up to date|All checks up/.test(u.text), 'unknown is never shown as zero, up to date or up');

    const e = results['sites-1366x768-empty'] as Read;
    check(e.h1 === 'Sites · not read yet' && e.items.length === 0 && /^No site has been read yet/.test(e.empty ?? ''), `empty: ${e.h1} / ${e.empty}`);
    check(e.foot.indexOf('FIXTURE') === -1, 'no fixture label without fixture data');

    // Keyboard: the item and the steps toggle are reachable, with a focus ring; the disabled buttons do nothing.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'fixture=waiting');
      await page.focus('.ics-item[data-item="galexii"]');
      await page.keyboard.press('Enter');
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
      check(ring !== 'none', `focus ring on the site item (${ring})`);
      await page.focus('details.ics-how summary');
      await page.keyboard.press('Enter');
      check(await page.evaluate(() => (document.querySelector('details.ics-how') as HTMLDetailsElement).open), 'the steps open from the keyboard');
      const errors: string[] = [];
      page.on('pageerror', (er) => errors.push(String(er)));
      for (const a of ['deploy', 'deploy-web']) await page.click(`[data-action="${a}"]`, { force: true });
      check(errors.length === 0 && (await read(page)).h1 === 'Sites · 1 site', 'forced clicks on the disabled buttons change nothing');
      await page.close();
    }

    // A short recording (page frames only, through the guard): the three fixture states and the steps.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'fixture=waiting');
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(1400);
      await page.click('details.ics-how summary');
      await rec.hold(1400);
      await page.click('details.ics-how summary');
      await page.evaluate('window.__icathosSites.show("down")');
      await rec.hold(1400);
      await page.evaluate('window.__icathosSites.show("unread")');
      await rec.hold(1400);
      await page.evaluate('window.__icathosSites.show(null)');
      await rec.hold(1000);
      await page.evaluate('window.__icathosSites.show("waiting")');
      await rec.hold(800);
      results.recordingFrames = await rec.save(browser, resolve(out, 'sites-recording.webm'));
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
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/sites-shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4811));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all sites checks passed; shots in', resolve(out));
}
