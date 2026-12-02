// Deterministic headless screenshots, DOM checks and a recording of the live Approvals tray preview (S4-M7).
//
//   npx vite build --config icathos/panels/tray/vite.config.ts
//   node --import tsx icathos/tests/panels/tray-shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4801), opens it in headless Chrome through
// playwright-core, drives the tray (cards, the confirmation sheet, each kind of answer, the Record view), checks what
// it says, takes each shot, records a video, and stops the server. Every screenshot and recorded stretch goes
// through the recorder guard (capture-guard.ts): it refuses unless the target is this run's preview page in a
// headless browser, and a self-test first proves it refuses anything else. Exits non-zero when a check fails.
// The preview shows FIXTURE approvals and SIMULATED office answers only: nothing reaches an office.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const PR101 = 'pr:example/fixture:101';
const PR102 = 'pr:example/fixture:102';
const PR103 = 'pr:example/fixture:103';

/** Steps the tray: select, open a sheet, type, confirm, and wait for the answer. */
const sel = (id: string) => async (p: Page) => p.evaluate(`window.__icathosTray.select(${JSON.stringify(id)})`);
async function answer(p: Page): Promise<void> {
  await p.waitForFunction(() => !document.querySelector('.ict-result')?.hasAttribute('hidden'), null, { timeout: 10_000 });
}
async function merge(p: Page, typed: string, owner?: string): Promise<void> {
  await p.click('[data-action="approve"]');
  await p.fill('[data-field="confirm"]', typed);
  if (owner !== undefined) await p.fill('[data-field="owner-only"]', owner);
}
async function confirm(p: Page): Promise<void> {
  await p.click('[data-sheet="confirm"]');
  await answer(p);
}
async function hold(p: Page): Promise<void> {
  await p.click('[data-action="hold"]');
  await p.fill('[data-field="reason"]', 'After the art review');
  await confirm(p);
}

interface Shot { name: string; width: number; height: number; query: string; steps?: (p: Page) => Promise<void> }
const SHOTS: Shot[] = [
  { name: 'tray-1920x1080', width: 1920, height: 1080, query: '' },
  { name: 'tray-1366x768', width: 1366, height: 768, query: '' },
  { name: 'tray-1440x900', width: 1440, height: 900, query: '' },
  { name: 'tray-1366x768-owner-only', width: 1366, height: 768, query: `select=${encodeURIComponent(PR102)}` },
  { name: 'tray-1366x768-held', width: 1366, height: 768, query: `select=${encodeURIComponent(PR103)}` },
  { name: 'tray-1366x768-decision', width: 1366, height: 768, query: 'select=fx-decision-1' },
  { name: 'tray-1366x768-sheet', width: 1366, height: 768, query: '', steps: (p) => merge(p, '10') },
  { name: 'tray-1366x768-sheet-owner-only', width: 1366, height: 768, query: '', steps: async (p) => { await sel(PR102)(p); await merge(p, '102'); } },
  { name: 'tray-1366x768-desktop-only', width: 1366, height: 768, query: '', steps: async (p) => { await merge(p, '101'); await confirm(p); } },
  { name: 'tray-1366x768-not-built', width: 1366, height: 768, query: '', steps: hold },
  { name: 'tray-1366x768-main', width: 1366, height: 768, query: 'route=main', steps: hold },
  { name: 'tray-1366x768-guest', width: 1366, height: 768, query: 'account=guest', steps: hold },
  { name: 'tray-1366x768-desktop-app', width: 1366, height: 768, query: 'shell=1', steps: async (p) => { await hold(p); } },
  { name: 'tray-1366x768-desktop-proof', width: 1366, height: 768, query: 'shell=proof', steps: async (p) => { await merge(p, '101'); await confirm(p); } },
  {
    name: 'tray-1366x768-record', width: 1366, height: 768, query: '',
    steps: async (p) => {
      await merge(p, '101');
      await confirm(p);
      await hold(p);
      await sel(PR103)(p);
      await p.click('[data-action="changes"]');
      await p.fill('[data-field="text"]', 'Keep the torches warm, cool only the conduits.');
      await confirm(p);
      await p.click('[data-view="record"]');
    },
  },
  { name: 'tray-1366x768-not-in-feed', width: 1366, height: 768, query: 'feed=off' },
  { name: 'tray-1366x768-nothing', width: 1366, height: 768, query: 'feed=empty' },
  { name: 'tray-1366x768-resyncing', width: 1366, height: 768, query: 'status=resyncing' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// A plain string, so the bundler's helper names never reach the page.
const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (e) => (e && !e.closest('[hidden]') ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const btn = (a) => { const b = q('[data-action="' + a + '"]'); return { label: b.textContent, disabled: b.disabled, title: b.title, command: b.dataset.command }; };
  return {
    h1: t(q('.ict-h1')),
    conn: q('.ict-conn').textContent,
    views: [...document.querySelectorAll('.ict-view')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '')),
    items: [...document.querySelectorAll('.ict-item')].map((b) => t(b) + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '')),
    kind: t(q('.ict-kind')),
    title: t(q('#ict-card-title')),
    chips: [...document.querySelectorAll('.ict-card .ict-chip')].map((c) => c.dataset.role + ': ' + c.textContent),
    held: t(q('.ict-held')),
    risks: [...document.querySelectorAll('.ict-risks li')].map(t),
    ownerOnly: t(q('.ict-card > .ict-owner-only')),
    head: t(q('.ict-detail')),
    approve: btn('approve'), changes: btn('changes'), hold: btn('hold'),
    why: t(q('.ict-card .ict-why')),
    result: t(q('.ict-result')),
    resultCode: q('.ict-result') && !q('.ict-result').hidden ? q('.ict-result').dataset.code : null,
    sheet: q('.ict-sheet').hidden ? null : { title: t(q('.ict-sheet-title')), lines: t(q('.ict-sheet-lines')), ok: { label: q('[data-sheet="confirm"]').textContent, disabled: q('[data-sheet="confirm"]').disabled }, owner: t(q('.ict-sheet .ict-owner-only')), fields: [...document.querySelectorAll('.ict-sheet [data-field]')].map((f) => f.dataset.field) },
    record: [...document.querySelectorAll('.ict-record-table tbody tr')].map((r) => [...r.children].map((c) => c.textContent).join(' | ')),
    recordShown: !q('.ict-record').hidden,
    empty: t(q('.ict-empty:not(.ict-nothing)')),
    nothing: t(q('.ict-nothing')),
    back: { disabled: q('.ict-back').disabled, title: q('.ict-back').title },
    foot: t(q('.ict-foot')),
    text: q('.ict-tray').innerText,
    html: q('.ict-tray').outerHTML,
  };
})()`;

interface Btn { label: string; disabled: boolean; title: string; command: string }
interface Read {
  h1: string; conn: string; views: string[]; items: string[]; kind: string | null; title: string | null; chips: string[]; held: string | null; risks: string[];
  ownerOnly: string | null; head: string | null; approve: Btn; changes: Btn; hold: Btn; why: string | null; result: string | null; resultCode: string | null;
  sheet: { title: string; lines: string; ok: { label: string; disabled: boolean }; owner: string | null; fields: string[] } | null;
  record: string[]; recordShown: boolean; empty: string | null; nothing: string | null; back: { disabled: boolean; title: string }; foot: string; text: string; html: string;
}

const read = (page: Page) => page.evaluate(READ) as Promise<Read>;

async function open(page: Page, port: number, query = ''): Promise<void> {
  await page.goto(`http://127.0.0.1:${port}/${query ? `?${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosTray?.ready === true, null, { timeout: 30_000 });
}

const SECRETS = [/gh[pousr]_[A-Za-z0-9]{16,}/, /github_pat_/i, /sk-ant/i, /desktop-proof\.key|x-icathos-desktop-proof/i, /[?&](token|key|password|secret)=/i, /\b[0-9a-f]{32}\b(?![0-9a-f])/i, /password\s*[:=]/i, /Bearer\s+\S{8,}/, /[A-Za-z]:\\/];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../panels/tray/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const failures: string[] = [];
  let checks = 0;
  const check = (ok: boolean, what: string) => {
    checks++;
    if (!ok) failures.push(what);
  };
  const results: Record<string, unknown> = {};
  const target: CaptureTarget = { origin: `http://127.0.0.1:${port}`, marker: '[data-icathos-tray]' };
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
      await blank.setContent('<div data-icathos-tray>not the preview</div>');
      await attempt('other-origin-with-marker', blank);
      await blank.close();
      const noMarker = await browser.newPage();
      await open(noMarker, port);
      await noMarker.evaluate("document.querySelector('[data-icathos-tray]').remove()");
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
      if (s.steps) await s.steps(page);
      await guardedScreenshot(page, target, { path: resolve(out, `${s.name}.png`) });
      const r = await read(page);
      results[s.name] = { ...r, text: undefined, html: undefined, errors };
      check(errors.length === 0, `${s.name}: console errors ${errors.join('; ')}`);
      // The preview's office is simulated: no request ever leaves the preview server (and none goes to a command route).
      check(requests.every((u) => u.startsWith(target.origin) && !u.includes('/api/')), `${s.name}: a request left the preview: ${requests.filter((u) => !u.startsWith(target.origin) || u.includes('/api/')).join(', ')}`);
      for (const re of SECRETS) check(!re.test(r.text) && !re.test(r.html), `${s.name}: secret-shaped text on the tray (${String(re)})`);
      const shownHidden = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ict-tray [hidden]')].filter((el) => el.getBoundingClientRect().height > 0).map((el) => el.className));
      check(shownHidden.length === 0, `${s.name}: hidden elements still on screen: ${JSON.stringify(shownHidden)}`);
      check(!(await page.evaluate(() => document.querySelector('.ict-tray')!.scrollWidth > window.innerWidth)), `${s.name}: the tray scrolls sideways`);
      // Nothing reads as done: the office never says ok: true in this build.
      check(!/: Done\b|Merged\b(?! yet)|\bwas merged\b/.test(r.text.replace(/Nothing was merged/g, '')), `${s.name}: something reads as done or merged`);
      check(r.back.disabled && /no map to go back to/i.test(r.back.title), `${s.name}: Back to map is not disabled with its reason`);
      if (!/feed=off/.test(s.query)) check(/^FIXTURE/.test(r.foot), `${s.name}: the fixture label is missing: ${r.foot}`);
      check(/the office's answers are simulated in this preview/.test(r.foot), `${s.name}: the simulated answers aren't labelled: ${r.foot}`);
      await page.close();
    }

    // The cards, from the FIXTURE Approval records.
    const d = results['tray-1366x768'] as Read;
    check(d.h1 === 'Approvals · 4 waiting · 1 held', `h1 ${d.h1}`);
    check(d.items.length === 5 && /^Merge Waiting Units walk to their stations example\/fixture · PR 101 \[on\]$/.test(d.items[0]) && /Held/.test(d.items[4]), `items ${JSON.stringify(d.items)}`);
    check(same(d.chips, ['checks: Checks passed', 'verdict: Approved by Reviewer H (Codex)', 'risk: No risk found', 'order: Merge order 1']), `chips ${JSON.stringify(d.chips)}`);
    check(d.head === 'Head 1f3e5a7 · squash only', `head ${d.head}`);
    check(!d.approve.disabled && !d.changes.disabled && !d.hold.disabled && d.hold.label === 'Hold', `buttons on: ${JSON.stringify([d.approve, d.changes, d.hold])}`);
    check(same(d.views, ['Waiting [on]', 'Record']), `views ${JSON.stringify(d.views)}`);

    const o = results['tray-1366x768-owner-only'] as Read;
    check(/^Owner only: a second confirmation is needed Touches a GOVERNANCE path: src\/server\/hooks\/office-workers\.ts$/.test(o.ownerOnly ?? ''), `owner-only ${o.ownerOnly}`);
    check(same(o.risks, ['Security-sensitive: a worker-facing route']) && o.chips[1] === 'verdict: 2 reviews: Reviewer C (Claude) + Reviewer D (Claude)', `owner-only risks/verdict ${JSON.stringify([o.risks, o.chips])}`);

    const held = results['tray-1366x768-held'] as Read;
    check(held.held === 'Held by Sky · Dec 1, 12:15 PM: “Wait for the art review”', `held line ${held.held}`);
    check(held.approve.disabled && held.approve.title === 'It is on hold. Release the hold first.' && held.hold.label === 'Release hold' && held.hold.command === 'approval.release', `held buttons ${JSON.stringify([held.approve, held.hold])}`);

    const dec = results['tray-1366x768-decision'] as Read;
    check([dec.approve, dec.changes, dec.hold].every((b) => b.disabled && /read only in Stage 4/.test(b.title)), `decision read only ${JSON.stringify(dec.approve)}`);
    check(dec.head === 'No pull request: this card only asks.', `decision head ${dec.head}`);

    // The confirmation sheet: the PR number typed exactly; the owner-only line when needed.
    const sh = results['tray-1366x768-sheet'] as Read;
    check(sh.sheet !== null && sh.sheet.title === 'Approve and merge PR 101' && sh.sheet.ok.disabled && same(sh.sheet.fields, ['confirm']), `sheet with "10": ${JSON.stringify(sh.sheet)}`);
    check(/Exact head 1f3e5a7c9b2d4f6e8a0c1b3d5f7e9a2c4b6d8f0e/.test(sh.sheet?.lines ?? '') && /Method Squash/.test(sh.sheet?.lines ?? ''), `sheet lines ${sh.sheet?.lines}`);
    const so = results['tray-1366x768-sheet-owner-only'] as Read;
    check(so.sheet !== null && so.sheet.ok.disabled && same(so.sheet.fields, ['confirm', 'owner-only']) && /owner-only change Touches a GOVERNANCE path/.test(so.sheet.owner ?? ''), `owner-only sheet with only "102": ${JSON.stringify(so.sheet)}`);

    // Each answer, in the office's words; never done.
    const dk = results['tray-1366x768-desktop-only'] as Read;
    check(dk.resultCode === 'desktop-only' && /^Approve and merge: Desktop app only This is done from the Icathos desktop app on the office's own machine only/.test(dk.result ?? '') && /Nothing was merged, held or sent\.$/.test(dk.result ?? ''), `desktop-only: ${dk.result}`);
    const nb = results['tray-1366x768-not-built'] as Read;
    check(nb.resultCode === 'not-available' && nb.result === "Hold: Not built yet Approvals aren't in the office's feed yet (S4-M5). Nothing was held.", `not built: ${nb.result}`);
    const mn = results['tray-1366x768-main'] as Read;
    check(mn.resultCode === 'http-400' && /^Hold: The office doesn't take this yet The office refused the request \(HTTP 400: Not an allowed command/.test(mn.result ?? ''), `main: ${mn.result}`);
    const gu = results['tray-1366x768-guest'] as Read;
    check(gu.resultCode === 'not-owner' && /^Hold: Owner only Only the owner can do this/.test(gu.result ?? ''), `guest: ${gu.result}`);
    const app = results['tray-1366x768-desktop-app'] as Read;
    check([app.approve, app.changes].every((b) => !b.disabled && !/desktop/i.test(b.title)) && !/desktop proof/.test(app.why ?? '') && app.resultCode === 'not-available' && /^Hold: Not built yet /.test(app.result ?? ''), `desktop app: available, and Hold answered in the office's words ${JSON.stringify(app.approve)} ${app.result}`);
    const pf = results['tray-1366x768-desktop-proof'] as Read;
    check(pf.resultCode === 'not-available' && pf.result === "Approve and merge: Not built yet Checked and confirmed, but the owner's merge isn't built yet (S4-M3). Nothing was merged.", `desktop proof: ${pf.result}`);

    // The Record view.
    const rec = results['tray-1366x768-record'] as Read;
    check(rec.recordShown && rec.views[1] === 'Record · 3 [on]', `record view ${JSON.stringify(rec.views)}`);
    check(rec.record.length === 3 && /^Dec 2, 10:03 AM \| Ask for changes \| Citadel lighting pass \| Not built yet \| Approvals aren't in the office's feed yet/.test(rec.record[0]) && / \| Hold \| Units walk to their stations \| Not built yet \| /.test(rec.record[1]) && / \| Approve and merge \| Units walk to their stations \| Desktop app only \| /.test(rec.record[2]), `record rows ${JSON.stringify(rec.record)}`);

    const nf = results['tray-1366x768-not-in-feed'] as Read;
    check(nf.h1 === 'Approvals · not in the feed yet' && nf.items.length === 0 && /^Approvals are not in the feed yet/.test(nf.empty ?? ''), `not in feed: ${nf.h1} / ${nf.empty}`);
    check([nf.approve, nf.changes, nf.hold].every((b) => b.disabled), 'not in feed: nothing to press');
    const no = results['tray-1366x768-nothing'] as Read;
    check(no.h1 === 'Approvals · nothing waiting' && /^Nothing is waiting for you/.test(no.nothing ?? ''), `nothing waiting: ${no.h1} / ${no.nothing}`);
    const rs = results['tray-1366x768-resyncing'] as Read;
    check(rs.conn === 'Resyncing · not live', `resyncing badge ${rs.conn}`);

    // Keyboard: the sheet opens from the keyboard, takes focus, closes on Escape back to its button, and submits on Enter.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      await page.focus('[data-action="approve"]');
      await page.keyboard.press('Enter');
      check(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.field) === 'confirm', 'the sheet focuses the confirmation field');
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
      check(ring !== 'none', `a focus ring on the confirmation field (${ring})`);
      await page.keyboard.press('Escape');
      check(await page.evaluate(() => document.querySelector('.ict-sheet')!.hasAttribute('hidden')), 'Escape closes the sheet');
      check(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.action) === 'approve', 'focus returns to Approve and merge');
      await page.keyboard.press('Enter');
      await page.keyboard.type('101');
      await page.keyboard.press('Enter');
      await answer(page);
      check((await read(page)).resultCode === 'desktop-only', 'Enter submits once the number matches');
      await page.close();
    }
    // The desktop app: the buttons are live (the shell forwards the route), and Approve and merge opens its confirmation sheet.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'shell=1');
      await page.click('[data-action="approve"]');
      const r = await read(page);
      check(r.sheet !== null && r.result === null, 'desktop app: Approve and merge opens the confirmation sheet');
      await page.close();
    }

    // A recording (page frames only, through the guard): the cards, the sheet, an answer, Hold, the Record view.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port);
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(1200);
      await sel(PR102)(page);
      await rec.hold(1200);
      await sel(PR101)(page);
      await page.click('[data-action="approve"]');
      await rec.hold(700);
      await page.type('[data-field="confirm"]', '101', { delay: 120 });
      await rec.hold(900);
      await page.click('[data-sheet="confirm"]');
      await answer(page);
      await rec.hold(1500);
      await page.click('[data-action="hold"]');
      await page.type('[data-field="reason"]', 'After the art review', { delay: 30 });
      await page.click('[data-sheet="confirm"]');
      await answer(page);
      await rec.hold(1300);
      await page.click('[data-view="record"]');
      await rec.hold(1500);
      results.recordingFrames = await rec.save(browser, resolve(out, 'tray-recording.webm'));
      check((results.recordingFrames as number) >= 70, `recording frames ${results.recordingFrames}`);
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
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/tray-shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4801));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all tray checks passed; shots in', resolve(out));
}
