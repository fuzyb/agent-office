// The assembled one app page (the map with the Panels desk's HUD over it), built and run in headless Chrome:
//   - a worker the feed reports paused (the fixture's paused one), selected with no track stream: the map shows
//     no paused text or cue (its desk no state, no bubble), and only its unit card says Paused, with its note
//     and its last message (Stage 3 lifts the Stage 2 rule for paused, on the card only: panels/stage.ts);
//   - app.dispose() leaves nothing connected: no update, selection, refresh or animation frame reaches the old
//     page, a second dispose is safe, and the container mounts again; and the old page's retained selection,
//     set after the new mount, changes nothing on the new map or card and publishes no host event.
// It builds the renderer into a temporary folder, serves it with `vite preview` on a loopback port, opens it
// through the capture guard (headless, the app page only; nothing is captured here), and stops everything after.
// Chrome: ICATHOS_CHROME, else the usual install; without one the tests are skipped, saying so.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, preview, type PreviewServer } from 'vite';
import { createFixtureBackend } from '../../server/fixtures.js';
import { assertAppPage, launchForCapture, openAppPage } from './capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const skip = CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)';
const PORT = Number(process.env.ICATHOS_APP_TEST_PORT ?? 4831);
const APP = `http://127.0.0.1:${PORT}`;
const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');

let out = '';
let server: PreviewServer | null = null;
let browser: Browser | null = null;

before(async () => {
  if (skip) return;
  out = mkdtempSync(join(tmpdir(), 'icathos-app-page-'));
  await build({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
  server = await preview({ configFile: CONFIG, logLevel: 'silent', build: { outDir: out }, preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
  browser = await launchForCapture(chromium, CHROME!);
});

after(async () => {
  await browser?.close();
  if (server) await new Promise<void>((done) => server!.httpServer.close(() => done()));
  if (out) rmSync(out, { recursive: true, force: true });
});

async function open(query: string, width: number, height: number): Promise<{ page: Page; errors: string[] }> {
  const page = await openAppPage(browser!, APP, `/${query}`, { viewport: { width, height }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
  await assertAppPage(page, APP);
  return { page, errors };
}

const PAUSED = createFixtureBackend()
  .snapshot()
  .workers.filter((w) => w.state === 'paused');

for (const [width, height] of [
  [1920, 1080],
  [1366, 768],
] as const) {
  test(`assembled page ${width}x${height}, no track stream: the paused worker, selected, reads Paused on its card only; the map shows no paused text or cue`, { skip, timeout: 120_000 }, async () => {
    assert.ok(PAUSED.length > 0, 'the fixture has a paused worker');
    const { page, errors } = await open('?clock=manual&feed=fixture&track=none', width, height);
    await page.evaluate(() => window.__icathos!.advance(6000));
    for (const w of PAUSED) {
      await page.evaluate((id) => window.__icathos!.select(id), w.id);
      const seen = await page.evaluate((id) => {
        const shown = window.__icathos!.shown();
        const unit = shown.units.find((u) => u.id === id)!;
        const bubble = document.querySelector<HTMLElement>('.ic-bubble')!;
        const card = document.querySelector<HTMLElement>('[data-icathos-panels] .icp-unit')!;
        const note = card.querySelector<HTMLElement>('.icp-state-note')!;
        // every word and attribute value on the page OUTSIDE the unit card: text, aria labels, titles, data attributes
        const attrs: string[] = [];
        const text: string[] = [];
        for (const el of document.body.querySelectorAll('*')) {
          if (card.contains(el)) continue;
          for (const a of el.attributes) attrs.push(a.value);
          for (const n of el.childNodes) if (n.nodeType === 3) text.push(n.textContent ?? '');
        }
        return {
          mapSelected: shown.selected,
          panelsSelected: window.__icathos!.panelsSelected?.() ?? null,
          feedState: unit.state,
          station: shown.stations.find((s) => s.id === unit.sceneDesk)?.state ?? null,
          bubbleHidden: bubble.hidden,
          bubbleText: bubble.textContent,
          cardText: card.innerText,
          cardState: card.dataset.state ?? null,
          pill: card.querySelector('.icp-pill')!.textContent,
          note: note.hidden ? null : note.textContent,
          last: card.querySelector('.icp-last-text')!.textContent,
          text: text.join('\n'),
          attrs: attrs.join('\n'),
        };
      }, w.id);
      assert.equal(seen.mapSelected, w.id, 'selected on the map');
      assert.equal(seen.panelsSelected, w.id, 'and the panels (the unit card) got it');
      assert.ok(seen.cardText.includes(w.name), 'the card is showing it');
      assert.equal(seen.feedState, 'paused', 'the feed does report paused');
      // The card: Stage 3's paused look, from the feed.
      assert.deepEqual([seen.cardState, seen.pill], ['paused', 'Paused'], 'its card reads Paused');
      assert.equal(seen.note, 'Paused by the owner: it takes no new turn until it is resumed.');
      if (w.lastMessage) assert.equal(seen.last, w.lastMessage, 'its last message is on its card');
      // The map: unchanged (its pause look comes from the track stream, which this page has none of).
      assert.equal(seen.station, null, 'its desk shows no state');
      assert.equal(seen.bubbleHidden, true, 'no speech bubble on the map');
      assert.equal(seen.bubbleText, '');
      if (w.lastMessage) {
        assert.ok(!seen.text.includes(w.lastMessage), `its message "${w.lastMessage}" is nowhere else in the page text`);
        assert.ok(!seen.attrs.includes(w.lastMessage), 'nor in any attribute outside the card');
      }
      // the fixture's worker id is "fx-paused": an identifier in data attributes, not a state shown, so it is
      // taken out before looking for the word
      const withoutId = (s: string) => s.split(w.id).join('');
      assert.doesNotMatch(withoutId(seen.text), /\bpaused\b/i, 'no "paused" anywhere else in the page text');
      assert.doesNotMatch(withoutId(seen.attrs), /\bpaused\b/i, 'nor in any attribute outside the card (labels, titles, data)');
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('assembled page: the top bar opens the Approvals tray, the Ledger and Sites, each from its source; Back and Escape close them', { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture', 1366, 768);
  await page.evaluate(() => window.__icathos!.advance(6000));
  // a plain string: no named functions inside page.evaluate (tsx would wrap them in a helper the page doesn't have)
  const READ = `(() => {
    const q = (s) => document.querySelector(s);
    const shown = (s) => { const el = q(s); return el !== null && !el.hidden; };
    return {
      screen: window.__icathos.panelsScreen ? window.__icathos.panelsScreen() : null,
      approvals: { disabled: q('.icp-approvals').disabled, badge: q('.icp-approvals .icp-count').textContent, label: q('.icp-approvals').getAttribute('aria-label') },
      usageRole: q('.icp-usage[data-provider="claude"]').getAttribute('role'),
      sitesTab: q('.icp-sites-tab') ? q('.icp-sites-tab').textContent : null,
      tray: shown('.ict-tray') ? q('.ict-h1').textContent : null,
      ledger: shown('.icl-ledger') ? q('.icl-h1').textContent : null,
      sites: shown('.ics-sites') ? q('.ics-h1').textContent : null,
      deploy: q('.ics-sites .ics-btn-gold') ? q('.ics-sites .ics-btn-gold').disabled : null,
      focus: document.activeElement ? document.activeElement.className : null,
      mapHidden: getComputedStyle(q('.icp-topbar')).visibility,
    };
  })()`;
  type Read = {
    screen: string | null;
    approvals: { disabled: boolean; badge: string; label: string };
    usageRole: string;
    sitesTab: string | null;
    tray: string | null;
    ledger: string | null;
    sites: string | null;
    deploy: boolean | null;
    focus: string | null;
    mapHidden: string;
  };
  const read = () => page.evaluate(READ) as Promise<Read>;
  // the ways in: Approvals with the stream's count (the contract's fixture: 4 waiting, 1 held), the usage bars, a Sites tab
  const start = await read();
  assert.equal(start.approvals.disabled, false, 'the Approvals button opens the tray');
  assert.equal(start.approvals.badge, '4', 'its badge is the approvals stream\'s count of waiting items');
  assert.equal(start.approvals.label, 'Approvals: 4 waiting · 1 held. Opens the Approvals tray.');
  assert.equal(start.usageRole, 'button', 'a usage bar is the Ledger\'s way in');
  assert.equal(start.sitesTab, 'Sites');
  assert.equal(start.screen, null);
  // the tray, from the feed's approvals stream
  await page.click('.icp-approvals');
  const tray = await read();
  assert.equal(tray.screen, 'approvals');
  assert.equal(tray.tray, 'Approvals · 4 waiting · 1 held', 'the tray shows the same stream');
  assert.equal(tray.mapHidden, 'hidden', 'the HUD under it is hidden while it is open');
  assert.equal(tray.focus, 'ict-back', 'focus moves into the tray');
  await page.click('.ict-back');
  const back = await read();
  assert.deepEqual([back.screen, back.tray, back.focus], [null, null, 'icp-approvals'], 'Back to map closes it and focus returns to the Approvals button');
  // the Ledger, from a usage bar (the Backend's handler over the fixture ledger)
  await page.click('.icp-usage[data-provider="claude"]');
  const ledger = await read();
  assert.deepEqual([ledger.screen, ledger.ledger], ['ledger', 'Ledger · Today']);
  await page.keyboard.press('Escape');
  assert.equal((await read()).screen, null, 'Escape closes it');
  // and by keyboard: Enter on a focused usage bar
  await page.focus('.icp-usage[data-provider="codex"]');
  await page.keyboard.press('Enter');
  assert.equal((await read()).screen, 'ledger');
  await page.keyboard.press('Escape');
  // Sites: Deploy is enabled only through the guarded channel; the wiring test also checks no-channel stays off.
  await page.click('.icp-sites-tab');
  const sites = await read();
  assert.deepEqual([sites.screen, sites.sites, sites.deploy, await (async () => {
    const { createAppHandler } = await import('../../shell/app-protocol.js');
    const { APP_ORIGIN } = await import('../../shell/security.js');
    const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
    const office = 'http://127.0.0.1:4613';
    const proof = 'placeholder-proof-not-a-real-key_0123456789';
    const handler = createAppHandler({
      office, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
      fetchOffice: async () => { assert.fail('no read route for a deploy'); },
      postOffice: async (url, headers, body) => {
        posted.push({ url, headers, body });
        return new Response(JSON.stringify({ ok: false, code: 'owner-only', message: 'Owner session required.' }));
      },
      desktopProof: async () => proof,
      readFile: async () => { assert.fail('no file route for a deploy'); },
    });
    await page.route('**/api/icathos/command', async (route) => {
      const req = route.request();
      const response = await handler(new Request(APP_ORIGIN + new URL(req.url()).pathname, { method: req.method(), headers: req.headers(), body: req.postData() }));
      await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
    });
    await page.click('[data-action="deploy"]');
    assert.equal(await page.isDisabled('.ics-sheet [data-sheet="confirm"]'), true, 'the channel still requires typed confirmation');
    assert.equal(posted.length, 0, 'opening the sheet sends nothing');
    await page.fill('.ics-sheet [data-field="confirm"]', 'galexii f1c2a3b');
    await page.fill('.ics-sheet [data-field="migrate-confirm"]', 'migrate galexii database');
    await page.fill('.ics-sheet [data-field="password"]', 'placeholder-not-a-password');
    assert.equal(posted.length, 0, 'typing alone sends nothing');
    await page.click('.ics-sheet [data-sheet="confirm"]');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.ics-result')?.dataset.code === 'owner-only');
    assert.equal(await page.textContent('.ics-result-text'), 'Owner session required.', 'the owner refusal reaches the panel');
    return posted;
  })()], ['sites', 'Sites · 1 site', false, [{
    url: 'http://127.0.0.1:4613/api/icathos/command',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: 'http://127.0.0.1:4613', 'x-icathos-desktop-proof': 'placeholder-proof-not-a-real-key_0123456789' },
    body: JSON.stringify({ type: 'site.deploy', siteId: 'galexii', scope: 'all', commit: 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4', confirm: 'galexii f1c2a3b', migrations: { confirm: 'migrate galexii database', password: 'placeholder-not-a-password' } }),
  }]], 'Deploy is enabled through the existing guarded shell forward, which leaves owner authorization to the office');
  await page.click('.ics-back');
  assert.equal((await read()).screen, null);
  assert.deepEqual(errors, []);
  await page.close();
});

test('assembled page: the team channel shows the track stream\'s messages, the ones the map draws as beams; paused is the mockup\'s grey', { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await open('?clock=manual&feed=fixture', 1366, 768);
  await page.evaluate(() => window.__icathos!.advance(17_500));
  const seen = await page.evaluate(() => ({
    channel: document.querySelector<HTMLElement>('.icp-channel')!.innerText,
    beams: window.__icathos!.shown().beams.length,
  }));
  assert.match(seen.channel, /Reviewer H → Builder 2: Two findings/, 'the first team message');
  assert.match(seen.channel, /Codex Chief → Claude Chief: Packages/, 'the latest team message');
  assert.doesNotMatch(seen.channel, /not in the feed yet/);
  // the map's paused chip and the card's paused ring are one colour: the mockup's #7f86a3
  await page.evaluate(() => window.__icathos!.select('fx-paused'));
  const paused = await page.evaluate(() => {
    const chip = document.querySelector<HTMLElement>('.ic-chip');
    return {
      chip: chip ? getComputedStyle(chip).borderTopColor : null,
      ring: getComputedStyle(document.querySelector('.icp-unit .icp-pill')!).color,
      state: document.querySelector<HTMLElement>('.icp-unit')!.dataset.state,
    };
  });
  assert.equal(paused.state, 'paused');
  assert.equal(paused.ring, 'rgb(127, 134, 163)', 'the card');
  assert.equal(paused.chip, 'rgb(127, 134, 163)', 'the map');
  assert.deepEqual(errors, []);
  await page.close();
});

test('assembled page: dispose disconnects everything, twice is safe, and the page mounts again', { skip, timeout: 120_000 }, async () => {
  // the real clock, so the page runs its own animation-frame loop
  const { page, errors } = await open('?feed=fixture', 1366, 768);
  await page.waitForTimeout(500);
  const afterDispose = await page.evaluate(async () => {
    const app = window.__icathosApp!.current;
    (window as unknown as { __oldApp: typeof app }).__oldApp = app; // retained for the stale-selection probe below
    const counts = { update: 0, select: 0, refresh: 0, motion: 0, frames: 0 };
    const p = app.panels as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const [method, key] of [
      ['update', 'update'],
      ['select', 'select'],
      ['refresh', 'refresh'],
      ['setReducedMotion', 'motion'],
    ] as const) {
      const original = p[method];
      p[method] = (...a: unknown[]) => {
        counts[key]++;
        return original.apply(p, a);
      };
    }
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      counts.frames++;
      return raf(cb);
    };
    await new Promise((r) => setTimeout(r, 200));
    const running = counts.frames; // the loop was running before
    for (const k of Object.keys(counts) as (keyof typeof counts)[]) counts[k] = 0;

    app.dispose();
    // everything the reviewer's probe did to the retained old page, and more
    const container = document.getElementById('app')!;
    app.scene.feed.tick(30_000);
    app.scene.feed.injectGap();
    app.scene.feed.tick(40_000);
    app.scene.selection.set('fx-chief', 'map');
    container.dispatchEvent(new CustomEvent('icathos:select-request', { detail: { unitId: 'fx-builder' }, bubbles: true }));
    app.scene.frame();
    await new Promise((r) => setTimeout(r, 500));
    let secondDispose = 'ok';
    try {
      app.dispose();
    } catch (e) {
      secondDispose = String(e);
    }
    return {
      running,
      counts,
      secondDispose,
      disposed: app.disposed && app.scene.disposed,
      scenes: document.querySelectorAll('.ic-scene').length,
      panels: document.querySelectorAll('[data-icathos-panels]').length,
      canvases: document.querySelectorAll('canvas').length,
      hooks: typeof window.__icathos,
    };
  });
  assert.ok(afterDispose.running > 0, 'the frame loop was running before dispose');
  assert.deepEqual(afterDispose.counts, { update: 0, select: 0, refresh: 0, motion: 0, frames: 0 }, 'nothing reaches the old panels, and no frame is scheduled');
  assert.equal(afterDispose.secondDispose, 'ok', 'a second dispose is safe');
  assert.equal(afterDispose.disposed, true);
  assert.deepEqual([afterDispose.scenes, afterDispose.panels, afterDispose.canvases, afterDispose.hooks], [0, 0, 0, 'undefined'], 'its elements and test hooks are gone');

  // mount again in the same container
  await page.evaluate(() => window.__icathosApp!.mount());
  await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
  await page.waitForFunction(() => window.__icathos!.shown().status === 'live', null, { timeout: 30_000 });
  await page.evaluate(() => window.__icathos!.select('fx-chief'));
  const remounted = await page.evaluate(() => ({
    scenes: document.querySelectorAll('.ic-scene').length,
    panels: document.querySelectorAll('[data-icathos-panels]').length,
    canvases: document.querySelectorAll('canvas').length,
    panelsSelected: window.__icathos!.panelsSelected?.() ?? null,
    card: document.querySelector<HTMLElement>('[data-icathos-panels]')!.innerText,
    status: document.querySelector<HTMLElement>('[data-icathos-panels]')!.dataset.status,
  }));
  assert.deepEqual([remounted.scenes, remounted.panels, remounted.canvases], [1, 1, 1], 'one page again');
  assert.equal(remounted.panelsSelected, 'fx-chief');
  assert.ok(remounted.card.includes('Claude Chief'), 'the new card shows the selection');
  assert.equal(remounted.status, 'live');

  // the retained OLD page's selection (disposed twice above) must not reach the new page through the shared host
  // (no named functions inside page.evaluate: tsx would wrap them in a helper the page doesn't have)
  type Old = { scene: { selection: { set(id: string | null, s: string): void } }; dispose(): void };
  const read = () =>
    page.evaluate(() => ({
      map: window.__icathos!.shown().selected,
      card: window.__icathos!.panelsSelected?.() ?? null,
      cardName: document.querySelector<HTMLElement>('[data-icathos-panels] .icp-unit-name')?.textContent ?? null,
    }));
  await page.evaluate(() => {
    const w = window as unknown as { __hostEvents: number };
    w.__hostEvents = 0;
    document.getElementById('app')!.addEventListener('icathos:selection', () => w.__hostEvents++);
  });
  const before = await read();
  await page.evaluate(() => {
    const old = (window as unknown as { __oldApp: Old }).__oldApp;
    old.scene.selection.set('fx-builder', 'map');
    old.scene.selection.set(null, 'left');
    window.__icathos!.advance(0); // let anything that would follow happen
  });
  const after = await read();
  const tail = await page.evaluate(() => {
    const w = window as unknown as { __oldApp: Old; __hostEvents: number };
    let thirdDispose = 'ok';
    try {
      w.__oldApp.dispose();
    } catch (e) {
      thirdDispose = String(e);
    }
    return { hostEvents: w.__hostEvents, thirdDispose };
  });
  const stale = { before, after, ...tail, still: await read() };
  assert.deepEqual(stale.before, { map: 'fx-chief', card: 'fx-chief', cardName: 'Claude Chief' });
  assert.deepEqual(stale.after, stale.before, 'the new map and the new card are unchanged');
  assert.equal(stale.hostEvents, 0, 'the old selection published no host event');
  assert.equal(stale.thirdDispose, 'ok', 'repeated dispose stays safe');
  assert.deepEqual(stale.still, stale.before);
  assert.deepEqual(errors, []);
  await page.close();
});
