// Deterministic headless screenshots, DOM checks and a short recording of the Approvals tray preview.
//
//   npx vite build --config icathos/panels/tray/vite.config.ts
//   node --import tsx icathos/tests/panels/tray-shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4801), opens it in headless Chrome
// through playwright-core, checks what the tray says, takes each shot, records a short video, and
// stops the server. Every screenshot and recorded stretch goes through the recorder guard
// (capture-guard.ts): it refuses unless the target is this run's preview page in a headless browser,
// and a self-test first proves it refuses anything else. Exits non-zero when a check fails.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, guardedRecorder, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const SHOTS = [
  { name: 'tray-1920x1080', width: 1920, height: 1080, query: 'fixture=approvals' },
  { name: 'tray-1366x768', width: 1366, height: 768, query: 'fixture=approvals' },
  { name: 'tray-1440x900', width: 1440, height: 900, query: 'fixture=approvals' },
  { name: 'tray-1366x768-owner-only', width: 1366, height: 768, query: 'fixture=approvals&select=fx-approval-t3' },
  { name: 'tray-1366x768-no-summary', width: 1366, height: 768, query: 'fixture=approvals&select=fx-approval-t5' },
  { name: 'tray-1366x768-not-in-feed', width: 1366, height: 768, query: '' },
  { name: 'tray-1366x768-resyncing', width: 1366, height: 768, query: 'fixture=approvals&status=resyncing' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// A plain string, so the bundler's helper names never reach the page.
const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (e) => (e && !e.closest('[hidden]') ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const btn = (a) => { const b = q('[data-action="' + a + '"]'); return { disabled: b.disabled, title: b.title, why: b.getAttribute('aria-describedby') ? document.getElementById(b.getAttribute('aria-describedby')).textContent : null }; };
  return {
    h1: t(q('.ict-h1')),
    conn: q('.ict-conn').textContent,
    items: [...document.querySelectorAll('.ict-item')].map((b) => t(b) + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '')),
    card: t(q('.ict-card')),
    kind: t(q('.ict-kind')),
    title: t(q('#ict-card-title')),
    summary: t(q('.ict-card .ict-summary')),
    chips: [...document.querySelectorAll('.ict-chip')].map((c) => c.dataset.role + ': ' + c.textContent),
    ownerOnly: t(q('.ict-owner-only')),
    media: t(q('.ict-media')),
    empty: t(q('.ict-empty')),
    approve: btn('approve'), changes: btn('changes'), hold: btn('hold'),
    why: t(q('.ict-card .ict-why')),
    back: { disabled: q('.ict-back').disabled, title: q('.ict-back').title },
    foot: t(q('.ict-foot')),
    text: q('.ict-tray').innerText,
  };
})()`;

interface Btn { disabled: boolean; title: string; why: string | null }
interface Read {
  h1: string; conn: string; items: string[]; card: string | null; kind: string | null; title: string | null; summary: string | null; chips: string[];
  ownerOnly: string | null; media: string | null; empty: string | null; approve: Btn; changes: Btn; hold: Btn; why: string | null;
  back: { disabled: boolean; title: string }; foot: string; text: string;
}

const read = (page: Page) => page.evaluate(READ) as Promise<Read>;

async function open(page: Page, port: number, query = ''): Promise<void> {
  await page.goto(`http://127.0.0.1:${port}/${query ? `?${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosTray?.ready === true, null, { timeout: 30_000 });
}

export async function run(out: string, port: number): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../panels/tray/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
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
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await open(page, port, s.query);
      await guardedScreenshot(page, target, { path: resolve(out, `${s.name}.png`) });
      const r = await read(page);
      results[s.name] = { ...r, text: undefined, errors };
      check(errors.length === 0, `${s.name}: console errors ${errors.join('; ')}`);
      check(!/paus/i.test(r.text) && !/milestone/i.test(r.text), `${s.name}: "paused" or "milestone" on the tray`);
      // Whatever is hidden takes no space on screen (CSS display rules must not override `hidden`).
      const shownHidden = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ict-tray [hidden]')].filter((el) => el.getBoundingClientRect().height > 0).map((el) => el.className));
      check(shownHidden.length === 0, `${s.name}: hidden elements still on screen: ${JSON.stringify(shownHidden)}`);
      for (const a of [r.approve, r.changes, r.hold]) check(a.disabled && /not in the feed yet/.test(a.title) && /Stage 4/.test(a.title), `${s.name}: a tray button is not disabled with its reason`);
      await page.close();
    }

    // The fixture tray.
    const f = results['tray-1366x768'] as Read;
    check(f.h1 === 'Approvals · 3 waiting', `h1 ${f.h1}`);
    check(JSON.stringify(f.items) === JSON.stringify([
      'Merge Waiting Review the scene skeleton PR Reviewer H · PR #1 · example/fixture [on]',
      'Packages Owner only · waiting Package approval Codex Chief · needs your OK',
      'Merge Waiting Unit card art pass Designer · no PR yet',
    ]), `items ${JSON.stringify(f.items)}`);
    check(f.kind === 'Merge · Reviewer H · PR #1 · example/fixture' && f.title === 'Review the scene skeleton PR', `card head: ${f.kind} / ${f.title}`);
    check(/^Sample text: adds the scene skeleton/.test(f.summary ?? ''), `plain summary: ${f.summary}`);
    check(JSON.stringify(f.chips) === JSON.stringify(['checks: Checks passed', 'verdict: Approved by Reviewer H (Codex)', 'risk: Low risk']), `chips ${JSON.stringify(f.chips)}`);
    check(f.media === 'Before · screenshot Screenshots and recordings are not in the feed yet. After · screenshot or recording Screenshots and recordings are not in the feed yet.', `media: ${f.media}`);
    check(f.why === "Approvals are not in the feed yet, and merging comes in Stage 4, so these buttons don't merge or send anything.", `the reason under the buttons: ${f.why}`);
    check(f.back.disabled && /no map to go back to/i.test(f.back.title), 'Back to map disabled with its reason');
    check(/^FIXTURE: sample approvals, not from the feed/.test(f.foot), `fixture label in the footer: ${f.foot}`);
    check(f.ownerOnly === null, 'a non-owner item shows no owner-only note');
    const o = results['tray-1366x768-owner-only'] as Read;
    check(o.title === 'Package approval' && /^Owner only: payments, spending, packages and governance always come to Sky\.$/.test(o.ownerOnly ?? '') && o.media === null, `owner-only card: ${o.title} / ${o.ownerOnly}`);
    check(JSON.stringify(o.chips) === JSON.stringify(['checks: Checks unknown', 'verdict: In review by 2 reviewers', 'risk: Needs owner OK']), `owner-only chips ${JSON.stringify(o.chips)}`);
    const n = results['tray-1366x768-no-summary'] as Read;
    check(n.summary === 'No plain-language summary was written for this item.' && JSON.stringify(n.chips) === JSON.stringify(['checks: Checks unknown', 'verdict: Not reviewed yet', 'risk: Risk unknown']), `unknowns said plainly: ${n.summary} ${JSON.stringify(n.chips)}`);
    // The honest default: approvals are not in the feed yet.
    const e = results['tray-1366x768-not-in-feed'] as Read;
    check(e.h1 === 'Approvals · not in the feed yet' && e.items.length === 0 && e.card === null && /^Approvals are not in the feed yet/.test(e.empty ?? ''), `not-in-feed state: ${e.h1} / ${e.empty}`);
    check(!/\d+ waiting/.test(e.text), 'no derived count when approvals are not in the feed');
    check(e.foot.indexOf('FIXTURE') === -1, 'no fixture label without fixture data');
    const r = results['tray-1366x768-resyncing'] as Read;
    check(r.conn === 'Resyncing · not live', `resyncing badge: ${r.conn}`);

    // Interaction: keyboard selection, disabled buttons can't be clicked, focus kept.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'fixture=approvals');
      await page.focus('.ict-item[data-item="fx-approval-t3"]');
      await page.keyboard.press('Enter');
      const sel = await page.evaluate('window.__icathosTray.selected()');
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
      check(sel === 'fx-approval-t3' && ring !== 'none', `keyboard selects an item with a focus ring (${sel}, ${ring})`);
      const errors: string[] = [];
      page.on('pageerror', (er) => errors.push(String(er)));
      for (const a of ['approve', 'changes', 'hold']) await page.click(`[data-action="${a}"]`, { force: true });
      const after = await read(page);
      check(errors.length === 0 && after.items.length === 3 && after.h1 === 'Approvals · 3 waiting', 'forced clicks on the disabled buttons change nothing');
      const tabbable = await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.ict-actions button')].some((b) => !b.disabled));
      check(!tabbable, 'none of the three buttons can be reached or clicked');
      // (A forced click lands on the page and moves focus; put it back on the item before the update.)
      await page.focus('.ict-item[data-item="fx-approval-t3"]');
      await page.evaluate('window.__icathosTray.setStatus("gap")');
      check((await read(page)).conn === 'Resyncing · not live', 'an unknown status is "Resyncing · not live"');
      const focused = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.item);
      check(focused === 'fx-approval-t3', `focus kept across an update (${focused})`);
      await page.close();
    }

    // A short recording (page frames only, through the guard): items are selected in turn, then the
    // fixture is switched off to show the honest "not in the feed yet" state, and back on.
    {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await open(page, port, 'fixture=approvals');
      const rec = guardedRecorder(page, target, 10);
      await rec.hold(1000);
      for (const id of ['fx-approval-t3', 'fx-approval-t5', 'fx-approval-t4']) {
        await page.click(`.ict-item[data-item="${id}"]`);
        await rec.hold(1300);
      }
      await page.evaluate('window.__icathosTray.showFixture(false)');
      await rec.hold(1600);
      await page.evaluate('window.__icathosTray.showFixture(true)');
      await rec.hold(1000);
      await page.evaluate('window.__icathosTray.setStatus("resyncing")');
      await rec.hold(1200);
      await page.evaluate('window.__icathosTray.setStatus("live")');
      await rec.hold(800);
      results.recordingFrames = await rec.save(browser, resolve(out, 'tray-recording.webm'));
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
  if (!out) throw new Error('usage: node --import tsx icathos/tests/panels/tray-shots.ts <out-dir> [port]');
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4801));
  if (failures.length) {
    console.error('FAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('all tray checks passed; shots in', resolve(out));
}
