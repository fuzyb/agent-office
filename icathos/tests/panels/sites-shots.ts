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
    rollback: (() => { const b = q('[data-action="rollback"]'); return !!b && !b.hidden && !b.closest('[hidden]'); })(),
    result: t(q('.ics-result')),
    sheet: t(q('.ics-sheet-box')),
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
  steps: number; deploy: Btn; web: Btn; rollback: boolean; result: string | null; sheet: string | null; why: string | null; empty: string | null; back: Btn; foot: string; text: string; html: string;
}

/** A made-up password typed into the sheet in these shots only; it must be on no page after sending. */
const STUB_PASSWORD = 'stub-only-Pw-7f3';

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
      check(r.rollback === /fixture=down/.test(s.query), `${s.name}: Roll back shows only with a recorded rollback point (${r.rollback})`);
      // With a channel, Deploy may be clicked when main is known; with none, or main unknown, it's off with the reason.
      if (/fixture=(waiting|down)/.test(s.query)) for (const b of [r.deploy, r.web]) check(!b.disabled, `${s.name}: a deploy button is off`);
      if (/fixture=unread/.test(s.query)) for (const b of [r.deploy, r.web]) check(b.disabled && /main is unknown/.test(b.title), `${s.name}: a deploy button is not off with its reason`);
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
    check(/Roll back is only offered, never automatic/.test(w.why ?? ''), `why ${w.why}`);
    check(w.back.disabled && /no map to go back to/i.test(w.back.title), 'Back to map disabled with its reason');
    check(/^FIXTURE: sample site readings/.test(w.foot), `fixture label: ${w.foot}`);
    check(/the office's answers are simulated in this preview/.test(w.foot), `the simulated answers are labelled: ${w.foot}`);

    const d = results['sites-1366x768-down'] as Read;
    check(JSON.stringify(d.chips) === JSON.stringify(['health: 1 check down', 'waiting: Up to date']), `down chips ${JSON.stringify(d.chips)}`);
    check(d.health[1] === 'Database Down · The database answered "down". ao-hq-001-api.ao-hq-api.workers.dev/v1/health/db' && /^Web app on workers\.dev Unknown · No answer in 10 s\./.test(d.health[3]), `down health ${JSON.stringify(d.health)}`);

    const u = results['sites-1366x768-unread'] as Read;
    check(JSON.stringify(u.chips) === JSON.stringify(['health: Health unknown', 'waiting: Waiting: unknown']), `unread chips ${JSON.stringify(u.chips)}`);
    check(u.live.every((l) => / unknown /.test(`${l} `)) && u.flags.every((f) => /unknown/.test(f)), `unread rows say unknown: ${JSON.stringify(u.live)} ${JSON.stringify(u.flags)}`);
    check(!/\b0%|\b0 commits|Up to date|All checks up/.test(u.text), 'unknown is never shown as zero, up to date or up');

    const e = results['sites-1366x768-empty'] as Read;
    check(e.h1 === 'Sites · not read yet' && e.items.length === 0 && /^No site has been read yet/.test(e.empty ?? ''), `empty: ${e.h1} / ${e.empty}`);
    check(!/FIXTURE: sample site readings/.test(e.foot), 'no fixture readings label without fixture data');

    // ── The buttons (S4-D3): the sheets, the answers, and the password ────────────────────────────────────────
    const shoot = async (name: string, query: string, act: (page: Page) => Promise<void>) => {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
      const errors: string[] = [];
      page.on('pageerror', (er) => errors.push(String(er)));
      await open(page, port, query);
      await act(page);
      await guardedScreenshot(page, target, { path: resolve(out, `${name}.png`) });
      const r = await read(page);
      results[name] = { ...r, text: undefined, html: undefined, errors };
      check(errors.length === 0, `${name}: console errors ${errors.join('; ')}`);
      for (const re of SECRETS) check(!re.test(r.text) && !re.test(r.html), `${name}: secret-shaped text on the panel (${String(re)})`);
      check(!r.text.includes(STUB_PASSWORD) && !r.html.includes(STUB_PASSWORD), `${name}: the typed password is still on the page`);
      await page.close();
      return r;
    };
    const answered = (page: Page) => page.waitForFunction(() => !document.querySelector('.ics-result')?.hasAttribute('hidden'), null, { timeout: 10_000 });

    // The Deploy sheet with migrations waiting: the second line and the masked password, the button off until all three.
    const sheet = await shoot('sites-1366x768-sheet-deploy', 'fixture=waiting', async (page) => {
      await page.click('[data-action="deploy"]');
      await page.fill('[data-field="confirm"]', 'galexii f1c2a3b');
      await page.fill('[data-field="migrate-confirm"]', 'migrate galexii database');
      check(await page.isDisabled('[data-sheet="confirm"]'), 'the deploy button waits for the password');
      const pw = await page.evaluate(() => { const i = document.querySelector('[data-field="password"]') as HTMLInputElement; return { type: i.type, auto: i.getAttribute('autocomplete'), max: i.maxLength }; });
      check(pw.type === 'password' && pw.auto === 'off' && pw.max === 200, `the password field is masked, not autofilled, at most 200: ${JSON.stringify(pw)}`);
      await page.fill('[data-field="password"]', STUB_PASSWORD);
      check(!(await page.isDisabled('[data-sheet="confirm"]')), 'with all three the deploy button may be pressed');
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
      check(ring !== 'none', `a focus ring in the sheet (${ring})`);
    });
    check(/^Deploy Galexii Site Galexii \(fuzyb\/ao-hq-001-lead-capture\) What Every part with changes.*Going live main at f1c2a3b.*Migrations 1 migration: 0045_sample_payout_months/.test(sheet.sheet ?? ''), `deploy sheet: ${sheet.sheet}`);
    check(/no button rolls them back/.test(sheet.sheet ?? '') && /used for this one step, kept nowhere/.test(sheet.sheet ?? ''), 'the sheet says what the migrations and the password mean');

    // Sent from a browser: the office refuses it as desktop only, in its words; the password field is gone with the sheet.
    const browserAnswer = await shoot('sites-1366x768-desktop-only', 'fixture=waiting', async (page) => {
      await page.click('[data-action="deploy"]');
      await page.fill('[data-field="confirm"]', 'galexii f1c2a3b');
      await page.fill('[data-field="migrate-confirm"]', 'migrate galexii database');
      await page.fill('[data-field="password"]', STUB_PASSWORD);
      await page.keyboard.press('Enter');
      check(await page.evaluate(() => document.querySelector('[data-field="password"]') === null), 'the password field is gone as soon as it sends');
      await answered(page);
      check(await page.evaluate(() => window.__icathosSites!.sent()) === 1, 'one command reached the (simulated) office');
    });
    check(/^Deploy: Desktop app only This is done from the Icathos desktop app/.test(browserAnswer.result ?? '') && /Nothing was deployed\./.test(browserAnswer.result ?? ''), `desktop-only answer: ${browserAnswer.result}`);

    // The office as on main: a deploy body with migrations is not taken yet (HTTP 400), said as such.
    const onMain = await shoot('sites-1366x768-main', 'fixture=waiting&office=main', async (page) => {
      await page.click('[data-action="deploy"]');
      await page.fill('[data-field="confirm"]', 'galexii f1c2a3b');
      await page.fill('[data-field="migrate-confirm"]', 'migrate galexii database');
      await page.fill('[data-field="password"]', STUB_PASSWORD);
      await page.click('[data-sheet="confirm"]');
      await answered(page);
    });
    check(/^Deploy: The office doesn't take this yet The office refused the request \(HTTP 400/.test(onMain.result ?? ''), `main answer: ${onMain.result}`);

    // Deploy web only, once Deploy is wired: done, in the office's words.
    const wired = await shoot('sites-1366x768-wired', 'fixture=waiting&office=wired', async (page) => {
      await page.click('[data-action="deploy-web"]');
      check(await page.evaluate(() => document.querySelector('[data-field="password"]') === null), 'web only asks no password');
      await page.fill('[data-field="confirm"]', 'GALEXII  F1C2A3B');
      await page.click('[data-sheet="confirm"]');
      await answered(page);
    });
    check(/^Deploy: Deployed Deployed api and web at f1c2a3b/.test(wired.result ?? ''), `wired answer: ${wired.result}`);

    // The Roll back sheet: what the record would restore, the migration that stays, only offered; then the answer.
    const rb = await shoot('sites-1366x768-sheet-rollback', 'fixture=down&office=wired', async (page) => {
      await page.click('[data-action="rollback"]');
    });
    check(/^Roll back Galexii Undoes the deploy of Dec 1, 12:24 PM API back to version 5a6b7c8d \(commit f1c2a3b back to 9e8d7c6\)/.test(rb.sheet ?? ''), `rollback sheet: ${rb.sheet}`);
    check(/database stays at migration 0045/.test(rb.sheet ?? '') && /only offered: nothing rolls back by itself/.test(rb.sheet ?? ''), 'the rollback sheet says what stays and that it is only offered');
    const rbAnswer = await shoot('sites-1366x768-rollback-answer', 'fixture=down&office=wired', async (page) => {
      await page.click('[data-action="rollback"]');
      check(await page.isDisabled('[data-sheet="confirm"]'), 'Roll back waits for the typed site');
      await page.fill('[data-field="confirm"]', 'galexii');
      await page.click('[data-sheet="confirm"]');
      await answered(page);
    });
    check(/^Roll back: Not built yet .*Nothing was rolled back\./.test(rbAnswer.result ?? ''), `rollback answer: ${rbAnswer.result}`);

    // No channel: every button off, with why.
    const none = await shoot('sites-1366x768-no-channel', 'fixture=down&channel=none', async () => {});
    check(none.deploy.disabled && none.web.disabled && /no channel to the office/.test(none.deploy.title) && /no channel to the office/.test(none.why ?? ''), `no channel: ${JSON.stringify(none.deploy)} ${none.why}`);

    // Escape closes a sheet and returns focus to the button that opened it; nothing is sent.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'fixture=waiting');
      await page.click('[data-action="deploy-web"]');
      await page.fill('[data-field="confirm"]', 'galexii f1c2a3b');
      await page.keyboard.press('Escape');
      const after = await page.evaluate(() => ({ sheet: document.querySelector('.ics-sheet-box') === null, focus: (document.activeElement as HTMLElement | null)?.dataset.action, sent: window.__icathosSites!.sent() }));
      check(after.sheet && after.focus === 'deploy-web' && after.sent === 0, `Escape: ${JSON.stringify(after)}`);
      await page.close();
    }

    // Keyboard: the item and the steps toggle are reachable, with a focus ring; the disabled buttons do nothing.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'fixture=waiting&channel=none');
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
      const forced = await read(page);
      check(errors.length === 0 && forced.h1 === 'Sites · 1 site' && forced.sheet === null && (await page.evaluate(() => window.__icathosSites!.sent())) === 0, 'forced clicks on the disabled buttons open nothing and send nothing');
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
