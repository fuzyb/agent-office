// Deterministic headless screenshots of the built renderer (icathos/dist/renderer): the one app page, the map
// with the Panels desk's HUD over it.
//
//   npx vite build --config icathos/scene/vite.config.ts
//   node --import tsx icathos/tests/scene/shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4791), opens it in headless Chrome through
// playwright-core with the clock on manual and software WebGL (SwiftShader, so a run looks the same on any
// machine), in New York time and US English, takes each shot at fixed fixture times, records what the map
// shows (every unit's state and place, every station's state), and stops the server. Set ICATHOS_CHROME to
// the browser to use.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { assertAppPage, launchForCapture, openAppPage } from './capture-guard.js';

export interface Shot {
  name: string;
  width: number;
  height: number;
  /** Query string for the page (clock=manual and feed=fixture are added: these shots are of the fixture). */
  query?: string;
  /** Manual-clock milliseconds to run before the shot. */
  at: number;
  /** A unit to select (as a click would) after advancing. */
  select?: string;
  /** A unit to select with a real mouse click on the map (checks that the panels got it). */
  click?: string;
  /** Inject an out-of-order event (a gap) through the real store at this many ms, before running on to `at`. */
  gapAt?: number;
  /** A panels control to press with a real mouse click after advancing (a CSS selector), e.g. the Approvals button. */
  press?: string;
}

export const SHOTS: Shot[] = [
  // Builder 2 at its desk and selected; Codex Chief needs you; Designer done; R1 reported paused (no state shown)
  { name: 'map-1920x1080', width: 1920, height: 1080, at: 6000, select: 'fx-builder' },
  { name: 'map-1440x900', width: 1440, height: 900, at: 6000, select: 'fx-builder' },
  { name: 'map-1366x768', width: 1366, height: 768, at: 6000, select: 'fx-builder' },
  // a real click on Claude Chief's body on the canvas: the map selects it and the panels hear it
  { name: 'clicked-1920x1080', width: 1920, height: 1080, at: 6000, click: 'fx-chief' },
  // the fixture's paused worker selected: no bubble on the map; its card reads Paused, with its note and its last message
  // (Stage 3, from the feed only: panels/stage.ts)
  { name: 'paused-selected-1920x1080', width: 1920, height: 1080, at: 6000, select: 'fx-paused' },
  { name: 'paused-selected-1366x768', width: 1366, height: 768, at: 6000, select: 'fx-paused' },
  // Builder 2 walking in from the gate to its desk
  { name: 'walking-1366x768', width: 1366, height: 768, at: 2600 },
  // later: Reviewer H needs you, Codex Chief back at work, the Designer gone, Reviewer K walking in
  { name: 'later-1366x768', width: 1366, height: 768, at: 22_500, select: 'fx-reviewer' },
  // Stage 3 (with the fixture track): a unit that has just spoken, a talk beam, a pause asked for mid-turn, then paused
  { name: 'spoke-1366x768', width: 1366, height: 768, at: 7_400 },
  { name: 'talk-beam-1920x1080', width: 1920, height: 1080, at: 9_600 },
  { name: 'talk-beam-1366x768', width: 1366, height: 768, at: 17_300 },
  { name: 'pausing-1366x768', width: 1366, height: 768, at: 11_400 },
  { name: 'paused-1920x1080', width: 1920, height: 1080, at: 18_800 },
  // day and night on the owner's clock (pinned with ?hour= for the shots), and the obelisk once work has landed
  { name: 'night-1920x1080', width: 1920, height: 1080, at: 6000, select: 'fx-builder', query: 'hour=2' },
  { name: 'night-1366x768', width: 1366, height: 768, at: 6000, select: 'fx-builder', query: 'hour=2' },
  { name: 'dawn-1366x768', width: 1366, height: 768, at: 6000, query: 'hour=6.5' },
  { name: 'dusk-1920x1080', width: 1920, height: 1080, at: 6000, query: 'hour=18.5' },
  { name: 'work-landed-1920x1080', width: 1920, height: 1080, at: 28_000, select: 'fx-builder' },
  // the assembled app's ways into the Stage 4 screens: the top bar's Approvals button opens the tray (the feed's
  // approvals stream), a usage bar opens the Ledger, the Sites tab opens Sites; and the team channel showing the
  // track stream's messages, the same ones the map draws as beams
  { name: 'app-approvals-1920x1080', width: 1920, height: 1080, at: 6000, press: '.icp-approvals' },
  { name: 'app-approvals-1366x768', width: 1366, height: 768, at: 6000, press: '.icp-approvals' },
  { name: 'app-ledger-1920x1080', width: 1920, height: 1080, at: 6000, press: '.icp-usage[data-provider="claude"]' },
  { name: 'app-ledger-1366x768', width: 1366, height: 768, at: 6000, press: '.icp-usage[data-provider="claude"]' },
  { name: 'app-sites-1920x1080', width: 1920, height: 1080, at: 6000, press: '.icp-sites-tab' },
  { name: 'app-sites-1366x768', width: 1366, height: 768, at: 6000, press: '.icp-sites-tab' },
  { name: 'app-team-channel-1920x1080', width: 1920, height: 1080, at: 17_500, select: 'fx-builder' },
  { name: 'app-team-channel-1366x768', width: 1366, height: 768, at: 17_500, select: 'fx-builder' },
  // stand-ups at the war table (the fixture track reports one running from 19 s to 25 s): walking there, gathered,
  // gathered at night, with reduced motion, walking back; and with no track stream, "not in the feed yet"
  { name: 'standup-walking-1366x768', width: 1366, height: 768, at: 20_600 },
  { name: 'standup-1920x1080', width: 1920, height: 1080, at: 24_500 },
  { name: 'standup-1366x768', width: 1366, height: 768, at: 24_500, select: 'fx-chief' },
  { name: 'standup-night-1920x1080', width: 1920, height: 1080, at: 24_500, query: 'hour=23' },
  { name: 'standup-1366x768-reduced-motion', width: 1366, height: 768, at: 19_300, query: 'motion=reduced' },
  { name: 'standup-ended-1366x768', width: 1366, height: 768, at: 26_200 },
  { name: 'standup-not-in-feed-1366x768', width: 1366, height: 768, at: 22_000, query: 'track=none' },
  // reduced motion at the same moment: everyone already where they are going, no pulse
  { name: 'later-1366x768-reduced-motion', width: 1366, height: 768, at: 22_500, select: 'fx-reviewer', query: 'motion=reduced' },
  // a gap in the feed (seq 3 seen while at 1): the map is not live through the late reply (the fixture is only at seq 1
  // when it first answers) and comes back once a fresh snapshot covers seq 3 (the fixture reaches it at 8 s)
  { name: 'resyncing-1366x768', width: 1366, height: 768, gapAt: 6000, at: 6300, select: 'fx-builder' },
  { name: 'resynced-1366x768', width: 1366, height: 768, gapAt: 6000, at: 9500, select: 'fx-builder' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

export async function takeShots(out: string, port: number, shots: Shot[]): Promise<Record<string, unknown>> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../scene/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const results: Record<string, unknown> = {};
  const app = `http://127.0.0.1:${port}`;
  const browser = await launchForCapture(chromium, CHROME); // headless, fixed flags (capture-guard.ts)
  try {
    for (const s of shots) {
      // the app page only: opened on its own loopback origin, capture APIs disabled inside it
      const page = await openAppPage(browser, app, `/?clock=manual&feed=fixture${s.query ? `&${s.query}` : ''}`, { viewport: { width: s.width, height: s.height }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
      if (s.gapAt !== undefined) {
        await page.evaluate((ms) => window.__icathos!.advance(ms), s.gapAt);
        await page.evaluate(() => window.__icathos!.injectGap());
        await page.evaluate((ms) => window.__icathos!.advance(ms), s.at - s.gapAt);
      } else await page.evaluate((ms) => window.__icathos!.advance(ms), s.at);
      if (s.select) await page.evaluate((id) => window.__icathos!.select(id), s.select);
      let clicked: unknown;
      if (s.click) {
        const at = await page.evaluate((id) => window.__icathos!.unitPoint(id), s.click);
        if (!at) throw new Error(`${s.name}: ${s.click} is not on the map`);
        const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? null, at);
        await page.mouse.click(at.x, at.y);
        await page.evaluate(() => window.__icathos!.advance(50));
        clicked = { at, hit, mapSelected: await page.evaluate(() => window.__icathos!.shown().selected), panelsSelected: await page.evaluate(() => window.__icathos!.panelsSelected?.() ?? null) };
      }
      let pressed: unknown;
      if (s.press) {
        await page.click(s.press);
        await page.evaluate(() => window.__icathos!.advance(50));
        pressed = await page.evaluate(() => window.__icathos!.panelsScreen?.() ?? null);
      }
      await assertAppPage(page, app); // refuse to capture anything but the app page
      await page.screenshot({ path: resolve(out, `${s.name}.png`) });
      const panels = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('[data-icathos-panels]');
        return root ? { status: root.dataset.status ?? null, selected: window.__icathos!.panelsSelected?.() ?? null } : null;
      });
      const daylight = await page.evaluate(() => window.__icathos!.daylight());
      results[s.name] = { at: s.at, stats: await page.evaluate(() => window.__icathos!.stats()), shown: await page.evaluate(() => window.__icathos!.shown()), daylight, panels, clicked, pressed, errors };
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.httpServer.close(() => done()));
  }
  writeFileSync(resolve(out, 'results.json'), JSON.stringify(results, null, 2));
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node --import tsx icathos/tests/scene/shots.ts <out-dir> [port]');
  const port = Number(process.argv[3] ?? 4791);
  const r = await takeShots(resolve(out), port, SHOTS);
  for (const [name, v] of Object.entries(r)) console.log(name, JSON.stringify((v as { errors: string[] }).errors));
}
