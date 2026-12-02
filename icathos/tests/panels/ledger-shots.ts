// Deterministic headless screenshots, DOM checks and a short recording of the Ledger panel preview.
//
//   npx vite build --config icathos/panels/ledger/vite.config.ts
//   node --import tsx icathos/tests/panels/ledger-shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4813), opens it in headless Chrome through
// playwright-core, checks what the panel says, takes each shot, records a short video, and stops the server.
// Every screenshot and recorded stretch goes through the recorder guard (capture-guard.ts): it refuses unless the
// target is this run's preview page in a headless browser, and a self-test first proves it refuses anything else.
// Exits non-zero when a check fails. The preview shows FIXTURE data only: nothing is read from this PC or the office.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const SHOTS = [
  { name: 'ledger-1920x1080-today', width: 1920, height: 1080, query: '' },
  { name: 'ledger-1366x768-today', width: 1366, height: 768, query: '' },
  { name: 'ledger-1440x900-session', width: 1440, height: 900, query: 'period=session' },
  { name: 'ledger-1366x768-weekly', width: 1366, height: 768, query: 'period=weekly' },
  { name: 'ledger-1920x1080-weekly', width: 1920, height: 1080, query: 'period=weekly' },
  { name: 'ledger-1366x768-late', width: 1366, height: 768, query: 'records=late' },
  { name: 'ledger-1366x768-feed-off', width: 1366, height: 768, query: 'feed=off' },
  { name: 'ledger-1366x768-unavailable', width: 1366, height: 768, query: 'state=unavailable' },
  { name: 'ledger-1366x768-loading', width: 1366, height: 768, query: 'state=loading' },
  { name: 'ledger-1024x768-today', width: 1024, height: 768, query: '' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// A plain string, so the bundler's helper names never reach the page.
const READ = `(() => {
  const q = (s, r = document) => r.querySelector(s);
  const t = (e) => (e && !e.closest('[hidden]') ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const cell = (e) => (e ? e.textContent.trim() : null);
  return {
    h1: t(q('.icl-h1')),
    asOf: q('.icl-asof').textContent,
    tabs: [...document.querySelectorAll('.icl-tab')].map((b) => b.textContent + (b.getAttribute('aria-selected') === 'true' ? ' [on]' : '')),
    message: t(q('.icl-message')),
    cards: [...document.querySelectorAll('.icl-card')].map((c) => ({
      provider: c.dataset.provider,
      name: t(q('.icl-provider', c)),
      window: t(q('.icl-window', c)),
      plan: [t(q('.icl-plan-label', c)), t(q('.icl-plan-value', c)), t(q('.icl-plan-note', c))],
      tiles: [...c.querySelectorAll('.icl-tile')].map((x) => cell(q('.icl-tile-label', x)) + ': ' + cell(q('.icl-tile-value', x))),
      notes: [...c.querySelectorAll('.icl-note')].map(t),
      rows: [...c.querySelectorAll('.icl-row')].map((r) => [r.dataset.kind + (r.dataset.nested ? '>' : ''), cell(q('.icl-task-name', r)), cell(q('.icl-task-sub', r)), ...[...r.querySelectorAll('td')].map(cell)].join(' | ')),
      rowsUnknown: t(q('[data-role="rows-unknown"]', c)),
      empty: t(q('.icl-empty-rows', c)),
    })),
    back: { disabled: q('.icl-back').disabled, title: q('.icl-back').title },
    foot: t(q('.icl-foot')),
    text: q('.icl-ledger').innerText,
    html: q('.icl-ledger').outerHTML,
  };
})()`;

interface Card { provider: string; name: string; window: string; plan: (string | null)[]; tiles: string[]; notes: string[]; rows: string[]; rowsUnknown: string | null; empty: string | null }
interface Read { h1: string; asOf: string; tabs: string[]; message: string | null; cards: Card[]; back: { disabled: boolean; title: string }; foot: string; text: string; html: string }

const read = (page: Page) => page.evaluate(READ) as Promise<Read>;

async function open(page: Page, port: number, query = ''): Promise<void> {
  await page.goto(`http://127.0.0.1:${port}/${query ? `?${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosLedger?.ready === true, null, { timeout: 30_000 });
  // The view arrives a microtask after mounting, as the office's answer would.
  await page.waitForFunction(() => document.querySelector('.icl-asof')?.textContent !== '' || document.querySelector('.icl-message:not([hidden])') !== null, null, { timeout: 30_000 });
}

/** Secret-shaped text that must never be on the panel. */
const SECRETS = [/gh[pousr]_[A-Za-z0-9]{16,}/, /github_pat_/i, /sk-ant/i, /[?&](token|key|password|secret)=/i, /\b[0-9a-f]{32}\b/i, /password\s*[:=]/i, /Bearer\s+\S{8,}/, /[A-Za-z]:\\/];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../panels/ledger/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const failures: string[] = [];
  let checks = 0;
  const check = (ok: boolean, what: string) => {
    checks++;
    if (!ok) failures.push(what);
  };
  const results: Record<string, unknown> = {};
  const target: CaptureTarget = { origin: `http://127.0.0.1:${port}`, marker: '[data-icathos-ledger]' };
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
      await blank.setContent('<div data-icathos-ledger>not the preview</div>');
      await attempt('other-origin-with-marker', blank);
      await blank.close();
      const noMarker = await browser.newPage();
      await open(noMarker, port);
      await noMarker.evaluate("document.querySelector('[data-icathos-ledger]').remove()");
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
      await guardedScreenshot(page, target, { path: resolve(out, `${s.name}.png`), fullPage: false });
      const r = await read(page);
      results[s.name] = { ...r, text: undefined, html: undefined, errors };
      check(errors.length === 0, `${s.name}: console errors ${errors.join('; ')}`);
      // The preview reads nothing live: every request stays on the preview server.
      check(requests.every((u) => u.startsWith(target.origin)), `${s.name}: a request left the preview: ${requests.filter((u) => !u.startsWith(target.origin)).join(', ')}`);
      for (const re of SECRETS) check(!re.test(r.text) && !re.test(r.html), `${s.name}: secret-shaped text on the panel (${String(re)})`);
      const shownHidden = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.icl-ledger [hidden]')].filter((el) => el.getBoundingClientRect().height > 0).map((el) => el.className));
      check(shownHidden.length === 0, `${s.name}: hidden elements still on screen: ${JSON.stringify(shownHidden)}`);
      const sideways = await page.evaluate(() => document.querySelector('.icl-ledger')!.scrollWidth > window.innerWidth);
      check(!sideways, `${s.name}: the panel scrolls sideways`);
      // Unknown is never shown as zero money, and no cost is ever "$0.00" for Codex.
      check(!/\$0\.00/.test(r.text), `${s.name}: "$0.00" on the panel`);
      check(r.back.disabled && /no map to go back to/i.test(r.back.title), `${s.name}: Back to map is not disabled with its reason`);
      check(/^FIXTURE: sample data/.test(r.foot) || /state=/.test(s.query), `${s.name}: the fixture label is missing: ${r.foot}`);
      await page.close();
    }

    // Today: the exact figures from the FIXTURE records (icathos/server/ledger-fixtures.ts), by provider, then by task.
    const today = results['ledger-1366x768-today'] as Read;
    check(today.h1 === 'Ledger · Today', `h1 ${today.h1}`);
    check(today.asOf === 'As of 10:00 AM', `as of ${today.asOf}`);
    check(same(today.tabs, ['Today [on]', 'Session', 'Weekly']), `tabs ${JSON.stringify(today.tabs)}`);
    check(same(today.cards.map((c) => c.provider), ['claude', 'codex']), 'Claude, then Codex');
    const [c, x] = today.cards;
    check(c.window === 'Since midnight · Wed, Dec 2', `claude window ${c.window}`);
    check(same(c.plan, ["Today's share of the weekly limit", '6%', 'Last reading 2 min ago']), `claude plan ${JSON.stringify(c.plan)}`);
    check(same(c.tiles, ['Turns: 5', 'Tokens in: ≥ 69,300', 'Tokens out: ≥ 2,050', 'Est. cost: ≥ $0.90 est.']), `claude tiles ${JSON.stringify(c.tiles)}`);
    check(c.notes.length === 1 && /1 turn had no token count/.test(c.notes[0]), `claude notes ${JSON.stringify(c.notes)}`);
    check(same(c.rows, [
      'task | Plan Icathos stage 2 desks | Claude Chief | 1 | 9,500 | 400 | $0.12 est.',
      'task | World scene: citadel tiles and ruins | Builder 2 | 2 | 55,500 | 1,500 | $0.73 est.',
      'without | Turns without a task | The office knows these served no task. | 1 | 4,300 | 150 | $0.05 est.',
      "unknown | Task unknown | The office couldn't tell which task. | 1 | — | — | —",
    ]), `claude rows ${JSON.stringify(c.rows)}`);
    check(x.plan[1] === '—' && /need a second/.test(x.plan[2] ?? ''), `codex plan unknown with its reason: ${JSON.stringify(x.plan)}`);
    check(same(x.tiles, ['Turns: 1', 'Tokens in: 14,500', 'Tokens out: 700', 'Cost: not reported']), `codex tiles ${JSON.stringify(x.tiles)}`);
    check(same(x.rows, ['task | Review the scene skeleton PR | Reviewer H | 1 | 14,500 | 700 | not reported']), `codex rows ${JSON.stringify(x.rows)}`);

    // Session: Claude's window from its reset time; Codex has none, so its window is unknown and it has no rows.
    const session = results['ledger-1440x900-session'] as Read;
    const [cs, xs] = session.cards;
    check(session.h1 === 'Ledger · Session' && same(session.tabs, ['Today', 'Session [on]', 'Weekly']), `session h1/tabs ${session.h1} ${JSON.stringify(session.tabs)}`);
    check(cs.window === 'From 7:00 AM · resets 12:00 PM', `claude session window ${cs.window}`);
    check(cs.plan[1] === '34%', `claude session plan ${JSON.stringify(cs.plan)}`);
    check(same(cs.tiles, ['Turns: 4', 'Tokens in: ≥ 47,000', 'Tokens out: ≥ 1,450', 'Est. cost: ≥ $0.59 est.']), `claude session tiles ${JSON.stringify(cs.tiles)}`);
    check(cs.rows[1] === 'task | World scene: citadel tiles and ruins | Builder 2 | 1 | 33,200 | 900 | $0.42 est.', `claude session fx-t2 ${cs.rows[1]}`);
    check(xs.window === 'Unknown window' && xs.rowsUnknown === '— No reset time has been reported for the 5-hour window.' && xs.tiles.length === 0 && xs.rows.length === 0, `codex session unknown: ${JSON.stringify(xs)}`);
    check(xs.plan[1] === '12%', `codex session % still shown: ${JSON.stringify(xs.plan)}`);

    // Weekly: by district, then task.
    const weekly = results['ledger-1366x768-weekly'] as Read;
    const [cw, xw] = weekly.cards;
    check(cw.window === 'From Sun, Nov 29, 12:00 AM · resets Sun, Dec 6, 12:00 AM', `claude weekly window ${cw.window}`);
    check(cw.plan[1] === '22%' && xw.plan[1] === '40%', `weekly plans ${cw.plan[1]} ${xw.plan[1]}`);
    check(cw.rows[0] === 'district | Icathos |  | 6 | ≥ 86,100 | ≥ 2,750 | ≥ $1.40 est.' && cw.rows.slice(1).every((r) => /^(task|without|unknown)> \|/.test(r)), `claude weekly rows ${JSON.stringify(cw.rows)}`);
    check(same(xw.rows, [
      'district | Galexii |  | 1 | 7,800 | 500 | not reported',
      'task> | Galexii glass cards, option B | Reviewer H | 1 | 7,800 | 500 | not reported',
      'district | Icathos |  | 1 | 14,500 | 700 | not reported',
      'task> | Review the scene skeleton PR | Reviewer H | 1 | 14,500 | 700 | not reported',
    ]), `codex weekly rows ${JSON.stringify(xw.rows)}`);

    // Records that start late, no records in the feed, unavailable, loading: each said plainly.
    const late = results['ledger-1366x768-late'] as Read;
    check(late.cards.every((k) => k.notes.some((n) => /records start after this window began/.test(n ?? ''))), `late: partial note ${JSON.stringify(late.cards.map((k) => k.notes))}`);
    const off = results['ledger-1366x768-feed-off'] as Read;
    check(off.cards.every((k) => k.rowsUnknown === '— Per-turn records are not in the feed yet.' && k.tiles.length === 0 && k.rows.length === 0), `feed off: ${JSON.stringify(off.cards.map((k) => k.rowsUnknown))}`);
    check(off.cards[0].plan[1] === '6%', 'feed off: the plan figure is still shown');
    const unavailable = results['ledger-1366x768-unavailable'] as Read;
    check(/^The ledger is not available The office did not answer/.test(unavailable.message ?? '') && unavailable.cards.length === 0, `unavailable: ${unavailable.message}`);
    check(!/\b0%|\b0 turns/.test(unavailable.text), 'unavailable: no number is shown at all');
    const loading = results['ledger-1366x768-loading'] as Read;
    check(/^Asking the office/.test(loading.message ?? '') && loading.cards.length === 0, `loading: ${loading.message}`);

    // Keyboard: the tabs work with the arrow keys and have a focus ring; Back is disabled and does nothing.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      await page.focus('.icl-tab[data-period="today"]');
      await page.keyboard.press('ArrowRight');
      check(await page.evaluate(() => window.__icathosLedger!.period()) === 'session', 'ArrowRight opens Session');
      check(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.period) === 'session', 'focus follows the tab');
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
      check(ring !== 'none', `focus ring on the tab (${ring})`);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      check(await page.evaluate(() => window.__icathosLedger!.period()) === 'today', 'the arrows wrap around');
      check(await page.evaluate(() => [...document.querySelectorAll('.icl-tab')].map((b) => b.getAttribute('tabindex')).join(',')) === '0,-1,-1', 'one tab stop: the selected tab');
      const errors: string[] = [];
      page.on('pageerror', (er) => errors.push(String(er)));
      await page.click('.icl-back', { force: true });
      check(errors.length === 0 && (await read(page)).h1 === 'Ledger · Today', 'a forced click on the disabled Back changes nothing');
      await page.close();
    }

    // A recording (page frames only, through the guard): the three tabs, records that start late, no feed.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(1600);
      await page.click('.icl-tab[data-period="session"]');
      await rec.hold(1600);
      await page.click('.icl-tab[data-period="weekly"]');
      await rec.hold(1600);
      await page.evaluate('window.__icathosLedger.variant("late")');
      await page.click('.icl-tab[data-period="today"]');
      await rec.hold(1400);
      await page.evaluate('window.__icathosLedger.variant("feed-off")');
      await rec.hold(1400);
      await page.evaluate('window.__icathosLedger.variant(null)');
      await rec.hold(1000);
      results.recordingFrames = await rec.save(browser, resolve(out, 'ledger-recording.webm'));
      check((results.recordingFrames as number) >= 80, `recording frames ${results.recordingFrames}`);
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.httpServer.close(() => done()));
  }
  results.checks = checks;
  writeFileSync(resolve(out, 'results.json'), JSON.stringify({ failures, ...results }, null, 2));
  return { failures };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/ledger-shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4813));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all ledger checks passed; shots in', resolve(out));
}
