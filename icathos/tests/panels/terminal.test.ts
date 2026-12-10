// Terminals and hiring PR-F: the Terminal view (UI only; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197).
//   - Open terminal on the unit card: off with why for a non-owner, outside the desktop app, with no office, with the
//     labelled fixture and with no source.
//   - grid.ts draws with textContent only, from a fixed palette: a frame holding `<img onerror>` stays text.
//   - `closed` reasons are said; typing is off for a paused idle agent (D5); Stop turn types Esc or Ctrl-C (D2).
//   - Live only (§3.4, the fuzyb/agent-office#93 rule): a fixture feed gets no terminal channel and sends nothing.
//   - The modal has a top-right ✕; ✕ and Escape (Shift+Escape from the grid, where Escape is the terminal's) put
//     focus straight back on Open terminal, and closing aborts the stream.
// The mounted test runs the real panels in headless Chrome (served by Vite from this checkout); typing goes through
// the desktop shell's real handler (icathos/shell/app-protocol.ts) to a stand-in office. No office, launcher or network
// is contacted: the office's answers and screen are the test's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import type { Run } from '../../api/terminal.js';
import { ANSI, colorOf, runStyle } from '../../panels/terminal/grid.js';
import { PASTE_TOO_LONG } from '../../panels/terminal/keys.js';
import { TYPING_TOO_FAST } from '../../panels/terminal/stream.js';
import {
  closedText, endText, inDesktopApp, NO_TERMINAL_CHANNEL, PAUSED_IDLE, ringText, TERMINAL_CHECKING, TERMINAL_DESKTOP_ONLY, TERMINAL_NO_OFFICE, TERMINAL_NO_SOURCE, TERMINAL_NOT_OWNER,
  terminalButtonReason, terminalReason, typingBlock, WAITING_SCREEN,
} from '../../panels/terminal/terminal.js';
import { NOT_OWNER_HIRING, NO_OFFICE_HIRING, type HiringRead } from '../../panels/worker-client.js';
import { HIRE_FIXTURE } from '../../panels/hiring/view.js';
import type { FetchLike } from '../../panels/talk-client.js';
import { createAppHandler } from '../../shell/app-protocol.js';
import { APP_ORIGIN } from '../../shell/security.js';
import { launchForCapture, openAppPage } from '../scene/capture-guard.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STATE = { status: 'working', kind: 'agent', paused: false, name: 'Builder 2', modes: { applicationCursor: false, bracketedPaste: true } } as const;

test('Open terminal: off with why for no source, the fixture, outside the desktop app, a non-owner, no office; on for the owner', () => {
  assert.equal(terminalButtonReason(undefined), TERMINAL_NO_SOURCE);
  assert.equal(terminalButtonReason({ live: false, reason: () => null }), NO_TERMINAL_CHANNEL);
  assert.equal(NO_TERMINAL_CHANNEL, HIRE_FIXTURE, 'the fixture says the same words everywhere');
  assert.equal(terminalButtonReason({ live: true, reason: () => 'why' }), 'why');
  assert.equal(terminalButtonReason({ live: true, reason: () => null }), null);
  const read: HiringRead = { kind: 'read', answer: { floors: [], workers: { active: 0, limit: null }, claudeSignIn: 'ready', roles: [] } };
  assert.equal(terminalReason(false, read), TERMINAL_DESKTOP_ONLY);
  assert.equal(terminalReason(true, { kind: 'waiting' }), TERMINAL_CHECKING);
  assert.equal(terminalReason(true, { kind: 'unavailable', reason: NOT_OWNER_HIRING }), TERMINAL_NOT_OWNER);
  assert.equal(terminalReason(true, { kind: 'unavailable', reason: NO_OFFICE_HIRING }), TERMINAL_NO_OFFICE);
  assert.equal(terminalReason(true, { kind: 'unavailable', reason: 'The office didn\'t answer what hiring offers (HTTP 500).' }), TERMINAL_NO_OFFICE);
  assert.equal(terminalReason(true, read), null);
  assert.equal(inDesktopApp({ protocol: 'icathos:' }), true);
  for (const protocol of ['http:', 'https:', 'file:']) assert.equal(inDesktopApp({ protocol }), false, protocol);
  assert.equal(inDesktopApp(undefined), false);
});

test('every `closed` reason is said in words, and so are refusals and a lost stream', () => {
  const said = {
    gone: closedText('gone', 'Ada'), notOwner: closedText('not-owner', 'Ada'), desktop: closedText('desktop-only', 'Ada'),
    expired: closedText('expired', 'Ada'), replaced: closedText('replaced', 'Ada'), offline: closedText('offline', 'Ada'),
  };
  assert.deepEqual(said, {
    gone: 'Ada left the office, so its terminal closed.',
    notOwner: "Only the office's owner can watch a terminal, so this one closed.",
    desktop: "Terminals stay open only in the Icathos desktop app on the office's own machine, so this one closed.",
    expired: "The terminal's time ran out and reconnecting didn't work. Close it and open it again.",
    replaced: "Ada's terminal was opened again elsewhere, so this view closed.",
    offline: "Ada isn't running, so there is no screen to show.",
  });
  assert.equal(endText({ kind: 'refused', message: 'Only the owner can do this.' }, 'Ada'), 'Not opened: Only the owner can do this.');
  assert.equal(endText({ kind: 'lost', message: 'gone quiet' }, 'Ada'), 'gone quiet');
});

test('typing: off before the screen, once ended, while not running, and while paused and idle (D5); on mid-turn or waiting', () => {
  assert.equal(typingBlock(null, null), WAITING_SCREEN);
  assert.equal(typingBlock({ ...STATE }, 'closed: gone'), 'closed: gone');
  assert.equal(typingBlock({ ...STATE }, null), null);
  assert.equal(typingBlock({ ...STATE, status: 'offline' }, null), "Builder 2 isn't running, so typing is off.");
  assert.equal(typingBlock({ ...STATE, status: 'exited' }, null), "Builder 2 isn't running, so typing is off.");
  for (const status of ['idle', 'done', 'starting'] as const) assert.equal(typingBlock({ ...STATE, status, paused: true }, null), PAUSED_IDLE('Builder 2'), status);
  for (const status of ['working', 'needs_input'] as const) assert.equal(typingBlock({ ...STATE, status, paused: true }, null), null, status);
  assert.equal(typingBlock({ ...STATE, status: 'idle', paused: false }, null), null);
  assert.equal(ringText('Ada', true), 'Typing goes to Ada · Esc goes to it too · Shift+Esc or ✕ closes');
  assert.equal(ringText('Ada', false), 'Click the screen to type to Ada');
  assert.equal(ringText('Ada', true, true), 'Typing to Ada is off · Esc or ✕ closes');
});

test('the palette: colours are numbers looked up or computed, always #rrggbb; inverse swaps; nothing else gets through', () => {
  assert.equal(colorOf(-1), null);
  assert.equal(colorOf(1), ANSI[1]);
  assert.equal(colorOf(15), ANSI[15]);
  assert.equal(colorOf(16), '#000000');
  assert.equal(colorOf(196), '#ff0000');
  assert.equal(colorOf(231), '#ffffff');
  assert.equal(colorOf(232), '#080808');
  assert.equal(colorOf(255), '#eeeeee');
  assert.equal(colorOf(0x1000000 | 0x12ab34), '#12ab34');
  for (const odd of [256, 1.5, Number.NaN, 0x2000000, -2]) assert.equal(colorOf(odd), null, String(odd));
  for (let c = 0; c < 256; c++) assert.match(colorOf(c)!, /^#[0-9a-f]{6}$/);
  const inverse: Run = ['x', 2, -1, 2];
  assert.deepEqual(runStyle(inverse), { color: '#0a0d1a', background: ANSI[2], bold: false, dim: false });
  assert.deepEqual(runStyle(['x', -1, -1, 1 | 4]), { color: null, background: null, bold: true, dim: true });
});

test('the view draws with textContent only and keeps nothing: no markup, storage, logs or links in the terminal modules', () => {
  for (const f of ['grid.ts', 'keys.ts', 'stream.ts', 'terminal.ts']) {
    const src = readFileSync(join(root, 'panels', 'terminal', f), 'utf8');
    const code = src.replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|localStorage|sessionStorage|indexedDB|console\.|eval\(|new Function|href|setAttribute\('style'|cssText/, f);
  }
  const grid = readFileSync(join(root, 'panels', 'terminal', 'grid.ts'), 'utf8');
  assert.match(grid, /s\.textContent = r\[0\];/);
});

test('panels.ts and app.ts give the terminal channel only to a live source (the fuzyb/agent-office#93 rule)', () => {
  const panels = readFileSync(join(root, 'panels', 'panels.ts'), 'utf8');
  assert.match(panels, /channel: opts\.terminal\.live === true \? terminalChannel\(fetch\) : undefined/);
  const app = readFileSync(join(root, 'scene', 'app.ts'), 'utf8');
  assert.match(app, /if \(feed\.mode !== 'live'\) return \{ live: false, reason: \(\) => HIRE_FIXTURE \};/);
  assert.match(app, /terminal: terminalSource\(scene\.feed, hiring\),/);
});

// ── Mounted ────────────────────────────────────────────────────────────────────────────────────────────────────

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const OFFICE = 'http://127.0.0.1:4616';
const PROOF = 'placeholder-proof-not-a-real-key_0123456789';
/** The screen the stand-in office draws: a styled prompt, and a line that looks like markup. */
const FRAME = {
  cols: 60, rows: 4, full: true, cursor: [8, 2],
  lines: {
    0: [['Builder 2 ', 3, -1, 1], ['ready', 0x1000000 | 0x7fd18b, -1, 0]],
    1: [['<img src=x onerror="window.__pwned=1">', -1, -1, 0], ['<a href="https://example.com">link</a>', 6, -1, 0]],
    2: [['$ ls -la', -1, -1, 0]],
    3: [['NORMAL', 0, 4, 2]],
  },
};

test('mounted: Open terminal, the grid, typing, paste caps, Stop turn, D5, closed reasons, ✕ and Esc; the fixture sends nothing', { skip: CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)', timeout: 120_000 }, async (t) => {
  const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
  let held: (() => void) | null = null;
  let holdNext = false;
  const handler = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async () => { throw new Error('the stream is the page\'s stand-in here'); },
    postOffice: async (url, headers, body) => {
      posted.push({ url, headers, body });
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((r) => (held = r));
      }
      return new Response(null, { status: 204 });
    },
    desktopProof: async () => PROOF,
    readFile: async () => { throw new Error('no files here'); },
  });
  const server = await createServer({ root: resolve(import.meta.dirname, '../../..'), configFile: false, appType: 'custom', logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  server.middlewares.use((req, res, next) => {
    if (req.url !== '/') return next();
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><div id="app" data-icathos-app style="position:relative;width:1366px;height:768px"></div>');
  });
  await server.listen();
  const origin = server.resolvedUrls!.local[0];
  const browser = await launchForCapture(chromium, CHROME!);
  t.after(() => browser.close());
  const page = await openAppPage(browser, origin, '/', { viewport: { width: 1366, height: 768 } });
  await page.exposeFunction('forwardInput', async (url: string, init: Parameters<FetchLike>[1]) => {
    const response = await handler(new Request(APP_ORIGIN + url, init));
    return { status: response.status, body: await response.text() };
  });
  await page.exposeFunction('holdNextInput', () => {
    holdNext = true;
  });
  await page.exposeFunction('releaseInput', () => held?.());
  await page.exposeFunction('postedCount', () => posted.length);

  const seen = await page.evaluate(`(async () => {
    await import('/icathos/panels/index.ts');
    const { mountPanels } = await import('/icathos/panels/panels.ts');
    const { terminalSource } = await import('/icathos/scene/app.ts');
    const { FIXTURE_SNAPSHOT } = await import('/icathos/panels/fixture-snapshot.ts');
    const host = document.getElementById('app');
    const streams = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (init && init.method === 'POST') {
        const { signal, ...plain } = init; // the signal stays in the page; the forward gets the request itself
        const a = await window.forwardInput(url, plain);
        return new Response(a.status === 204 ? null : a.body, { status: a.status });
      }
      // The stand-in office's terminal stream, pushed by the test, ended by an abort.
      const s = { url, init, ctl: null, aborted: false };
      streams.push(s);
      const enc = new TextEncoder();
      const body = new ReadableStream({ start(c) { s.ctl = c; } });
      init.signal.addEventListener('abort', () => { s.aborted = true; try { s.ctl.error(new DOMException('aborted', 'AbortError')); } catch {} });
      s.push = (event, data) => s.ctl.enqueue(enc.encode('event: ' + event + '\\ndata: ' + JSON.stringify(data) + '\\n\\n'));
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const wait = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const key = (el, k, mods = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
    const paste = (el, text) => { const dt = new DataTransfer(); dt.setData('text/plain', text); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); };
    const hiringOf = (read) => { const fns = new Set(); return { state: () => read.value, subscribe: (fn) => (fns.add(fn), () => fns.delete(fn)), set(v) { read.value = v; for (const f of fns) f(); } }; };
    const out = {};
    try {
      // 1. The fixture feed: a fixture source, never live. Open terminal is off; nothing is fetched.
      const fx = terminalSource({ mode: 'fixture' }, hiringOf({ value: { kind: 'waiting' } }), true);
      const fixture = mountPanels(host, { tickMs: 0, terminal: fx });
      fixture.update(FIXTURE_SNAPSHOT, 'live');
      fixture.select('fx-builder');
      const fbtn = fixture.root.querySelector('[data-action="terminal"]');
      fbtn.click();
      fixture.showScreen('terminal');
      out.fixture = { live: fx.live, disabled: fbtn.disabled, why: fbtn.title, note: fixture.root.querySelector('.icp-why').textContent.includes(fbtn.title), screen: fixture.screen, fetched: streams.length };
      fixture.destroy();
      // No source at all.
      const bare = mountPanels(host, { tickMs: 0 });
      bare.update(FIXTURE_SNAPSHOT, 'live');
      bare.select('fx-builder');
      out.noSource = bare.root.querySelector('[data-action="terminal"]').title;
      bare.destroy();

      // 2. The live feed's source: the reasons follow the desktop check and the owner-only hiring read.
      const browserTab = mountPanels(host, { tickMs: 0, terminal: terminalSource({ mode: 'live' }, hiringOf({ value: { kind: 'read', answer: {} } }), false) });
      browserTab.update(FIXTURE_SNAPSHOT, 'live');
      browserTab.select('fx-builder');
      out.notDesktop = browserTab.root.querySelector('[data-action="terminal"]').title;
      browserTab.destroy();
      const read = { value: { kind: 'waiting' } };
      const hiring = hiringOf(read);
      const panels = mountPanels(host, { tickMs: 0, terminal: terminalSource({ mode: 'live' }, hiring, true) });
      panels.update(FIXTURE_SNAPSHOT, 'live');
      panels.select('fx-builder');
      const btn = panels.root.querySelector('[data-action="terminal"]');
      out.reasons = [btn.title];
      hiring.set({ kind: 'unavailable', reason: ${JSON.stringify(NOT_OWNER_HIRING)} });
      out.reasons.push(btn.title);
      hiring.set({ kind: 'unavailable', reason: ${JSON.stringify(NO_OFFICE_HIRING)} });
      out.reasons.push(btn.title);
      hiring.set({ kind: 'read', answer: {} });
      out.ready = { disabled: btn.disabled, label: btn.getAttribute('aria-label') };

      // 3. Open it: the view over the map, focus on the grid, one stream at the literal URL.
      btn.click();
      const view = panels.root.querySelector('[data-icathos-terminal]');
      const term = view.querySelector('.icx-term');
      const q = (s) => view.querySelector(s);
      await wait(() => streams.length === 1);
      const s1 = streams[0];
      out.opened = { screen: panels.screen, hidden: view.hidden, focus: document.activeElement === term, url: s1.url, headers: s1.init.headers, pill: q('.icx-pill').textContent, ring: q('.icx-ring').textContent };
      s1.push('state', ${JSON.stringify(STATE)});
      s1.push('frame', ${JSON.stringify(FRAME)});
      await wait(() => q('.icx-row'));
      const rows = [...view.querySelectorAll('.icx-row')];
      const close = q('.icx-close');
      const box = q('.icx-box').getBoundingClientRect();
      const cr = close.getBoundingClientRect();
      out.drawn = {
        title: q('.icx-title').textContent, pill: q('.icx-pill').textContent, rows: rows.length,
        text: rows.map((r) => r.textContent), elements: [...q('.icx-screen').querySelectorAll('*')].map((e) => e.tagName).filter((n) => n !== 'DIV' && n !== 'SPAN'),
        pwned: window.__pwned === undefined ? 'no' : 'yes', imgs: view.querySelectorAll('img, a, script').length,
        bold: rows[0].firstChild.style.fontWeight, color: rows[0].children[1].style.color, inverse: [rows[3].firstChild.style.color, rows[3].firstChild.style.backgroundColor],
        close: { text: close.textContent, label: close.getAttribute('aria-label'), topRight: cr.right <= box.right && cr.right > box.right - 40 && cr.top >= box.top && cr.top < box.top + 40 },
      };

      // 4. Typing: keys batched into one POST, through the shell's forward.
      key(term, 'l'); key(term, 's'); key(term, 'Enter');
      await pause(120);
      out.typedPosts = await window.postedCount();
      // A browser shortcut stays the page's: nothing typed, not prevented.
      const zoom = new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true, cancelable: true });
      term.dispatchEvent(zoom);
      out.shortcutPrevented = zoom.defaultPrevented;

      // 5. Paste: a small one bracketed (the mode is on), its markers stripped; an oversize one refused in words.
      paste(term, 'echo hi\\x1b[201~\\nwhoami\\n');
      await pause(80);
      paste(term, 'x'.repeat(5000));
      out.pasteRefused = q('.icx-status').textContent;
      await pause(80);

      // 6. Stop turn types Esc to an agent.
      q('.icx-stop').click();
      await pause(80);
      out.stop = { status: q('.icx-status').textContent, focus: document.activeElement === term };

      // 7. Typing too fast: with a POST held at the office, past 16 KiB queued the rest is dropped and said.
      await window.holdNextInput();
      key(term, 'a');
      await pause(60);
      for (let i = 0; i < 5; i++) paste(term, 'y'.repeat(4000));
      out.tooFast = q('.icx-status').textContent;
      await window.releaseInput();
      await pause(200);

      // 8. Paused and idle (D5): the note, Stop turn off, keys refused here with why, nothing sent.
      s1.push('state', ${JSON.stringify({ ...STATE, status: 'idle', paused: true })});
      await wait(() => !q('.icx-hold').hidden);
      const before = await window.postedCount();
      key(term, 'x');
      paste(term, 'hello');
      await pause(80);
      out.paused = { note: q('.icx-hold').textContent, stopOff: q('.icx-stop').disabled, status: q('.icx-status').textContent, sent: (await window.postedCount()) - before };

      // 9. Mid-turn while paused: typing again; plain Escape in the grid is the terminal's (the view stays open).
      s1.push('state', ${JSON.stringify({ ...STATE, status: 'working', paused: true })});
      await pause(30);
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      term.dispatchEvent(esc);
      await pause(80);
      out.escInGrid = { prevented: esc.defaultPrevented, screen: panels.screen };

      // 10. Shift+Escape from the grid closes: focus straight back on Open terminal, the stream aborted.
      key(term, 'Escape', { shiftKey: true });
      out.shiftEsc = { screen: panels.screen, focus: document.activeElement === btn, aborted: s1.aborted, rows: view.querySelectorAll('.icx-row').length };

      // 11. Reopen; a closed reason is said. Typing is off now, so plain Escape in the grid is the modal's again: it
      //     closes the view, focus goes straight back on Open terminal, and nothing is typed.
      btn.click();
      await wait(() => streams.length === 2);
      const s2 = streams[1];
      s2.push('state', ${JSON.stringify(STATE)});
      s2.push('closed', { code: 'replaced' });
      await wait(() => view.hasAttribute('data-ended'));
      out.closed = { status: q('.icx-status').textContent, pill: q('.icx-pill').textContent, stopOff: q('.icx-stop').disabled, ring: q('.icx-ring').textContent };
      term.focus();
      const sentBeforeEsc = await window.postedCount();
      const closedEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      term.dispatchEvent(closedEsc);
      out.escAfterClosed = { screen: panels.screen, focus: document.activeElement === btn, aborted: s2.aborted, typed: (await window.postedCount()) - sentBeforeEsc };

      // 11b. The same for a paused idle agent (D5): typing is off, so plain Escape closes rather than being swallowed.
      btn.click();
      await wait(() => streams.length === 3);
      streams[2].push('state', ${JSON.stringify({ ...STATE, status: 'idle', paused: true })});
      await wait(() => !q('.icx-hold').hidden);
      key(term, 'Escape');
      await pause(60);
      out.escPausedIdle = { screen: panels.screen, focus: document.activeElement === btn, aborted: streams[2].aborted, typed: (await window.postedCount()) - sentBeforeEsc };

      // 11c. ✕ closes and returns focus.
      btn.click();
      await wait(() => streams.length === 4);
      q('.icx-close').click();
      out.closeX = { screen: panels.screen, focus: document.activeElement === btn, aborted: streams[3].aborted };

      // 12. Escape from the header (not the grid) closes too.
      btn.click();
      await wait(() => streams.length === 5);
      q('.icx-close').focus();
      key(q('.icx-close'), 'Escape');
      out.escHeader = { screen: panels.screen, focus: document.activeElement === btn, aborted: streams[4].aborted };
      panels.showScreen('terminal');
      out.noEmptyView = panels.screen;
      panels.destroy();
      return out;
    } finally {
      globalThis.fetch = original;
    }
  })()`) as Record<string, unknown>;

  assert.deepEqual(seen, {
    fixture: { live: false, disabled: true, why: HIRE_FIXTURE, note: true, screen: null, fetched: 0 },
    noSource: TERMINAL_NO_SOURCE,
    notDesktop: TERMINAL_DESKTOP_ONLY,
    reasons: [TERMINAL_CHECKING, TERMINAL_NOT_OWNER, TERMINAL_NO_OFFICE],
    ready: { disabled: false, label: "Open Builder 2's terminal" },
    opened: { screen: 'terminal', hidden: false, focus: true, url: '/api/icathos/terminal?worker=fx-builder', headers: { accept: 'text/event-stream', 'x-icathos': '1' }, pill: 'Connecting', ring: 'Typing to Builder 2 is off · Esc or ✕ closes' },
    drawn: {
      title: 'Builder 2', pill: 'Working', rows: 4,
      text: ['Builder 2 ready', '<img src=x onerror="window.__pwned=1"><a href="https://example.com">link</a>', '$ ls -la', 'NORMAL'],
      elements: [], pwned: 'no', imgs: 0,
      bold: '700', color: 'rgb(127, 209, 139)', inverse: ['rgb(111, 156, 242)', 'rgb(27, 31, 51)'],
      close: { text: '✕', label: 'Close', topRight: true },
    },
    typedPosts: 1,
    shortcutPrevented: false,
    pasteRefused: PASTE_TOO_LONG,
    stop: { status: 'Stop turn: Esc typed to Builder 2.', focus: true },
    tooFast: TYPING_TOO_FAST,
    paused: { note: PAUSED_IDLE('Builder 2'), stopOff: true, status: PAUSED_IDLE('Builder 2'), sent: 0 },
    escInGrid: { prevented: true, screen: 'terminal' },
    shiftEsc: { screen: null, focus: true, aborted: true, rows: 0 },
    closed: { status: "Builder 2's terminal was opened again elsewhere, so this view closed.", pill: 'Closed', stopOff: true, ring: 'Typing to Builder 2 is off · Esc or ✕ closes' },
    escAfterClosed: { screen: null, focus: true, aborted: true, typed: 0 },
    escPausedIdle: { screen: null, focus: true, aborted: true, typed: 0 },
    closeX: { screen: null, focus: true, aborted: true },
    escHeader: { screen: null, focus: true, aborted: true },
    noEmptyView: null,
  });

  // Everything typed went through the shell's terminal-input forward with this run's desktop proof, in order.
  const bodies = posted.map((p) => JSON.parse(p.body) as { workerId: string; data: string });
  for (const p of posted) {
    assert.equal(p.url, OFFICE + '/api/icathos/terminal/input');
    assert.deepEqual(p.headers, { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE, 'x-icathos-desktop-proof': PROOF });
  }
  assert.ok(bodies.every((b) => b.workerId === 'fx-builder' && Object.keys(b).length === 2));
  const data = bodies.map((b) => b.data);
  assert.deepEqual(data.slice(0, 3), ['ls\r', '\x1b[200~echo hi\rwhoami\r\x1b[201~', '\x1b']);
  assert.equal(data[3], 'a', 'the held POST');
  const pastes = data.slice(4, -1);
  assert.equal(pastes.length, 4, 'four 4000-character pastes fit in the 16 KiB queue; the fifth was dropped');
  assert.ok(pastes.every((d) => d === `\x1b[200~${'y'.repeat(4000)}\x1b[201~`));
  assert.equal(data.at(-1), '\x1b', 'plain Escape in the grid typed Esc (mid-turn while paused is allowed)');
  assert.ok(!data.some((d) => d.includes('x'.repeat(100)) || d.includes('hello') || d === 'x'), 'nothing from the oversize paste or the paused idle agent');
});

test('the shell forwards the exact stream request the view makes, with the desktop proof', async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const handler = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async (url, headers) => {
      seen.push({ url, headers });
      return new Response('event: closed\ndata: {"code":"gone"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    },
    postOffice: async () => new Response(null, { status: 204 }),
    desktopProof: async () => PROOF,
    readFile: async () => { throw new Error('no files here'); },
  });
  const res = await handler(new Request(`${APP_ORIGIN}/api/icathos/terminal?worker=fx-builder`, { method: 'GET', headers: { accept: 'text/event-stream', 'x-icathos': '1' } }));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /event: closed/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${OFFICE}/api/icathos/terminal?worker=fx-builder`);
  assert.equal(seen[0].headers['x-icathos-desktop-proof'], PROOF);
  assert.equal(seen[0].headers['x-icathos'], '1');
});
