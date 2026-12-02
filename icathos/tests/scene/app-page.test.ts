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
