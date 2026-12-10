// Deterministic headless screenshots of the Terminal view (terminals and hiring PR-F):
//
//   node --import tsx icathos/tests/panels/terminal-shots.ts <out-dir> [port] [width×height]
//
// Serves the real panel modules from this checkout with Vite on a loopback port, mounts the panels in headless Chrome
// over a plain page (no map), and shoots, at 1366×768 unless a size is given (1920x1080 or 1920×1080):
//   1. Open terminal off: the labelled fixture, and a browser tab (not the desktop app), each with its reason;
//   2. the open terminal with a sample frame: styled cells, a line that looks like markup drawn as text, the focus ring;
//   3. paused and idle (D5): the Paused note, Stop turn off, a key refused with why;
//   4. "typing too fast": a POST held at the office and more than 16 KiB queued;
//   5. the oversize-paste refusal: "Paste up to 4 KB here; use Talk for longer text";
//   6. `closed` reasons: replaced, then gone, then offline (one shot each).
// The office is a stand-in inside the page (its screen and answers are this script's); nothing else is contacted.
// Every screenshot goes through the recorder guard (capture-guard.ts): this run's loopback page only, headless, with
// the panels' marker present; a self-test first shows it refusing anything else. Exits non-zero when a check fails.
// PNGs are written to <out-dir> only; they are evidence for the PR, never committed.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { launchForCapture, openAppPage } from '../scene/capture-guard.js';
import { CaptureRefused, guardedScreenshot, type CaptureTarget } from './capture-guard.js';

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FIXTURE = 'This is the labelled fixture: nothing is sent.';
const NOT_DESKTOP = "Terminals open only in the Icathos desktop app on the office's own machine, not in a browser.";
const PASTE_TOO_LONG = 'Paste up to 4 KB here; use Talk for longer text';
const TOO_FAST = 'Typing too fast: the office has not caught up, so the last keys were dropped.';
const STATE = { status: 'working', kind: 'agent', paused: false, name: 'Builder 2', modes: { applicationCursor: false, bracketedPaste: true } };

/** A Claude Code-like screen, 96×24, with colours, bold, inverse and a markup-looking line. */
function sampleFrame() {
  const cols = 96;
  const rows = 24;
  const lines: Record<number, [string, number, number, number][]> = {};
  const put = (y: number, ...runs: [string, number, number, number][]) => (lines[y] = runs);
  put(0, ['╭' + '─'.repeat(60) + '╮', 8, -1, 0]);
  put(1, ['│ ', 8, -1, 0], ['✻ ', 0x1000000 | 0xd97757, -1, 0], ['Welcome back!', -1, -1, 1], [' '.repeat(44) + '│', 8, -1, 0]);
  put(2, ['╰' + '─'.repeat(60) + '╯', 8, -1, 0]);
  put(4, ['> ', 8, -1, 0], ['Make the Ledger page load its usage bars from the feed', -1, -1, 0]);
  put(6, ['● ', 0x1000000 | 0x7fd18b, -1, 0], ['Read', -1, -1, 1], ['(icathos/panels/ledger/view.ts)', 8, -1, 0]);
  put(7, ['  ⎿  Read 212 lines', 8, -1, 0]);
  put(9, ['● ', 0x1000000 | 0x7fd18b, -1, 0], ['Bash', -1, -1, 1], ['(npm test -- ledger)', 8, -1, 0]);
  put(10, ['  ⎿  ', 8, -1, 0], ['✔ 14 passing', 2, -1, 0]);
  put(12, ['A line the worker printed: ', 8, -1, 0], ['<img src=x onerror="alert(1)">', 1, -1, 0], [' <a href="https://example.com">link</a>', 6, -1, 0]);
  put(14, ['● ', 0x1000000 | 0xf2c14e, -1, 0], ['Update', -1, -1, 1], ['(icathos/panels/ledger/view.ts)', 8, -1, 0]);
  put(15, ['  ⎿  Updated with ', 8, -1, 0], ['3 additions', 2, -1, 0], [' and ', 8, -1, 0], ['1 removal', 1, -1, 0]);
  put(17, ['✶ ', 0x1000000 | 0xd97757, -1, 0], ['Wiring the usage bars… ', 0x1000000 | 0xd97757, -1, 0], ['(esc to interrupt)', 8, -1, 4]);
  put(19, ['╭' + '─'.repeat(94) + '╮', 8, -1, 0]);
  put(20, ['│ > ', 8, -1, 0], [' '.repeat(90) + '│', 8, -1, 0]);
  put(21, ['╰' + '─'.repeat(94) + '╯', 8, -1, 0]);
  put(22, ['  ⏵⏵ accept edits on', 0x1000000 | 0xc58af0, -1, 0], [' (shift+tab to cycle)', 8, -1, 4]);
  put(23, [' NORMAL ', 0, 4, 1]);
  for (let y = 0; y < rows; y++) lines[y] ??= [];
  return { cols, rows, lines, full: true, cursor: [4, 20] };
}

const SETUP = `(async () => {
  await import('/icathos/panels/index.ts');
  const { mountPanels } = await import('/icathos/panels/panels.ts');
  const { terminalSource } = await import('/icathos/scene/app.ts');
  const { FIXTURE_SNAPSHOT } = await import('/icathos/panels/fixture-snapshot.ts');
  const host = document.getElementById('app');
  const enc = new TextEncoder();
  const S = window.__shots = { sent: [], streams: [], hold: false, held: [], panels: null };
  globalThis.fetch = async (url, init) => {
    if (init && init.method === 'POST') {
      S.sent.push(JSON.parse(init.body));
      if (S.hold) { S.hold = false; await new Promise((r) => S.held.push(r)); }
      return new Response(null, { status: 204 });
    }
    const s = { url, ctl: null };
    S.streams.push(s);
    const body = new ReadableStream({ start(c) { s.ctl = c; } });
    init.signal.addEventListener('abort', () => { try { s.ctl.error(new DOMException('aborted', 'AbortError')); } catch {} });
    s.push = (event, data) => s.ctl.enqueue(enc.encode('event: ' + event + '\\ndata: ' + JSON.stringify(data) + '\\n\\n'));
    return new Response(body, { status: 200 });
  };
  const owner = { state: () => ({ kind: 'read', answer: {} }), subscribe: () => () => {} };
  S.mount = (kind) => {
    if (S.panels) S.panels.destroy();
    const terminal = kind === 'fixture' ? terminalSource({ mode: 'fixture' }, owner, true) : terminalSource({ mode: 'live' }, owner, kind !== 'browser');
    S.panels = mountPanels(host, { tickMs: 0, now: () => Date.parse('2026-12-09T10:00:00Z'), timeZone: 'UTC', terminal });
    S.panels.update(FIXTURE_SNAPSHOT, 'live');
    S.panels.select('fx-builder');
    return S.panels;
  };
  S.last = () => S.streams[S.streams.length - 1];
  S.open = async () => {
    document.querySelector('[data-action="terminal"]').click();
    for (let i = 0; i < 100 && !S.last(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  S.key = (k, mods = {}) => document.querySelector('.icx-term').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
  S.paste = (text) => { const dt = new DataTransfer(); dt.setData('text/plain', text); document.querySelector('.icx-term').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); };
  return true;
})()`;

const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (e) => (e && !e.closest('[hidden]') ? e.textContent.replace(/\\s+/g, ' ').trim() : null);
  const btn = q('[data-action="terminal"]');
  const view = q('[data-icathos-terminal]');
  return {
    button: btn ? { disabled: btn.disabled, title: btn.title } : null,
    open: !!view && !view.hidden,
    title: t(q('.icx-title')), pill: t(q('.icx-pill')), hold: t(q('.icx-hold')), status: t(q('.icx-status')), ring: t(q('.icx-ring')),
    stopOff: q('.icx-stop') ? q('.icx-stop').disabled : null,
    rows: [...document.querySelectorAll('.icx-row')].map((r) => r.textContent),
    markup: view ? view.querySelectorAll('.icx-screen img, .icx-screen a, .icx-screen script').length : 0,
    close: !!q('.icx-close'),
    text: document.body.innerText,
  };
})()`;

interface Read {
  button: { disabled: boolean; title: string } | null;
  open: boolean;
  title: string | null;
  pill: string | null;
  hold: string | null;
  status: string | null;
  ring: string | null;
  stopOff: boolean | null;
  rows: string[];
  markup: number;
  close: boolean;
  text: string;
}

/** Secret-shaped text that must never be on the page. */
const SECRETS = [/gh[pousr]_[A-Za-z0-9]{16,}/, /github_pat_/i, /[?&](token|key|password|secret)=/i, /\b[0-9a-f]{32}\b/i, /Bearer\s+\S{8,}/, /[A-Za-z]:\\/, /\/home\//, /[\w.+-]+@[\w-]+\.[\w.]+/];

export async function run(out: string, port: number, viewport = { width: 1366, height: 768 }): Promise<{ failures: string[] }> {
  mkdirSync(out, { recursive: true });
  const server = await createServer({ root: resolve(import.meta.dirname, '../../..'), configFile: false, appType: 'custom', logLevel: 'error', server: { host: '127.0.0.1', port, strictPort: true } });
  server.middlewares.use((req, res, next) => {
    if (req.url !== '/') return next();
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html><body style="margin:0;background:radial-gradient(1200px 600px at 60% 40%,#1a2140,#0a0c18)"><div id="app" data-icathos-app style="position:relative;width:100vw;height:100vh;overflow:hidden"></div></body></html>');
  });
  await server.listen();
  const origin = `http://127.0.0.1:${port}`;
  const target: CaptureTarget = { origin, marker: '[data-icathos-panels]' };
  const browser = await launchForCapture(chromium, CHROME);
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (!ok) failures.push(what);
  };
  const results: Record<string, unknown> = {};
  try {
    // The recorder guard's self-test: it must refuse anything that isn't this run's app page, and write nothing.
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
      await blank.setContent('<div data-icathos-panels>not the app</div>');
      await attempt('other-origin-with-marker', blank);
      await blank.close();
      const noPanels = await openAppPage(browser, origin, '/');
      await attempt('app-page-without-the-panels', noPanels);
      await noPanels.close();
      results.guardSelfTest = refusals;
      check(Object.values(refusals).every((r) => r === 'refused'), `the recorder guard refuses every non-app target: ${JSON.stringify(refusals)}`);
    }

    const page = await openAppPage(browser, origin, '/', { viewport });
    check((await page.evaluate(SETUP)) === true, 'the page set up');
    const read = () => page.evaluate(READ) as Promise<Read>;
    const shoot = async (name: string, what: (r: Read) => [boolean, string][]) => {
      await page.waitForTimeout(150);
      const r = await read();
      for (const [ok, msg] of what(r)) check(ok, `${name}: ${msg}`);
      for (const s of SECRETS) check(!s.test(r.text), `${name}: nothing secret-shaped on the page (${s})`);
      await guardedScreenshot(page, target, { path: resolve(out, `terminal-${name}.png`) });
      results[name] = { ...r, text: undefined };
    };
    const live = async () => {
      await page.evaluate("(async () => { window.__shots.mount('live'); await window.__shots.open(); window.__shots.last().push('state', " + JSON.stringify(STATE) + "); window.__shots.last().push('frame', " + JSON.stringify(sampleFrame()) + '); })()');
      await page.waitForTimeout(100);
    };

    // 1. Open terminal off, with why: the labelled fixture, then a browser tab.
    await page.evaluate("(() => { window.__shots.mount('fixture'); document.querySelector('[data-action=\"terminal\"]').click(); })()");
    await shoot('1a-open-terminal-off-fixture', (r) => [
      [r.button?.disabled === true && r.button.title === FIXTURE, 'Open terminal is off with the fixture reason'],
      [r.text.includes(FIXTURE), 'the reason is visible on the card'],
      [!r.open, 'no view opened'],
    ]);
    await page.evaluate("(() => { window.__shots.mount('browser'); document.querySelector('[data-action=\"terminal\"]').click(); })()");
    await shoot('1b-open-terminal-off-browser', (r) => [
      [r.button?.disabled === true && r.button.title === NOT_DESKTOP, 'Open terminal is off outside the desktop app'],
      [!r.open, 'no view opened'],
    ]);

    // 2. The open terminal with a sample frame.
    await live();
    await shoot('2-open-sample-frame', (r) => [
      [r.open && r.close, 'the view is open, with its ✕'],
      [r.title === 'Builder 2' && r.pill === 'Working', 'the header names the worker and its status'],
      [r.ring === 'Typing goes to Builder 2 · Esc goes to it too · Shift+Esc or ✕ closes', 'the focus ring says where typing goes'],
      [r.rows.length === 24 && r.rows[12].includes('<img src=x onerror="alert(1)">'), 'the markup-looking line is text'],
      [r.markup === 0, 'no element came from the frame'],
    ]);

    // 3. Paused and idle (D5).
    await page.evaluate("(async () => { window.__shots.last().push('state', " + JSON.stringify({ ...STATE, status: 'idle', paused: true }) + "); await new Promise((r) => setTimeout(r, 50)); window.__shots.key('x'); })()");
    await shoot('3-paused-idle', (r) => [
      [r.hold !== null && r.hold.startsWith('Builder 2 is paused and not mid-turn, so typing is off'), 'the Paused note says typing is off and why'],
      [r.stopOff === true, 'Stop turn is off'],
      [r.status === r.hold, 'the refused key says why'],
      [r.ring === 'Typing to Builder 2 is off · Esc or ✕ closes', 'the ring says typing is off and Esc closes'],
    ]);

    // 4. Typing too fast.
    await live();
    await page.evaluate(`(async () => {
      const S = window.__shots;
      S.hold = true;
      S.key('a');
      await new Promise((r) => setTimeout(r, 60));
      for (let i = 0; i < 5; i++) S.paste('y'.repeat(4000));
    })()`);
    await shoot('4-typing-too-fast', (r) => [[r.status === TOO_FAST, 'typing too fast is said']]);
    await page.evaluate('(() => { for (const r of window.__shots.held.splice(0)) r(); })()');

    // 5. The oversize paste.
    await live();
    await page.evaluate("(() => window.__shots.paste('x'.repeat(5000)))()");
    await shoot('5-paste-too-long', (r) => [[r.status === PASTE_TOO_LONG, 'the paste is refused in the design\'s words']]);

    // 6. Closed reasons.
    const reasons: [string, string][] = [
      ['replaced', "Builder 2's terminal was opened again elsewhere, so this view closed."],
      ['gone', 'Builder 2 left the office, so its terminal closed.'],
      ['offline', "Builder 2 isn't running, so there is no screen to show."],
    ];
    for (const [code, text] of reasons) {
      await live();
      await page.evaluate(`(() => window.__shots.last().push('closed', { code: ${JSON.stringify(code)} }))()`);
      await shoot(`6-closed-${code}`, (r) => [
        [r.status === text, `the ${code} reason is said`],
        [r.pill === 'Closed' && r.stopOff === true, 'closed: Stop turn is off'],
        [r.ring === 'Typing to Builder 2 is off · Esc or ✕ closes', 'the ring says typing is off and Esc closes'],
      ]);
    }

    const sent = (await page.evaluate('window.__shots.sent')) as { workerId: string; data: string }[];
    results.sent = sent.map((s) => ({ workerId: s.workerId, length: s.data.length }));
    check(sent.length >= 2 && sent.every((s) => s.workerId === 'fx-builder'), 'only the typing-too-fast POSTs were sent, for the open worker');
    check(!sent.some((s) => s.data === 'x' || s.data.includes('x'.repeat(100))), 'nothing from the paused agent or the oversize paste was sent');
    await page.close();
  } finally {
    await browser.close();
    await server.close();
  }
  writeFileSync(resolve(out, 'terminal-results.json'), JSON.stringify({ failures, results }, null, 2));
  return { failures };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('terminal-shots.ts')) {
  const out = process.argv[2];
  if (!out) {
    console.error('usage: node --import tsx icathos/tests/panels/terminal-shots.ts <out-dir> [port] [width×height]');
    process.exit(2);
  }
  const size = process.argv[4]?.match(/^(\d{3,4})[x×](\d{3,4})$/);
  if (process.argv[4] && !size) {
    console.error(`not a size: ${process.argv[4]} (use e.g. 1920x1080)`);
    process.exit(2);
  }
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4832), size ? { width: Number(size[1]), height: Number(size[2]) } : undefined);
  for (const f of failures) console.error(`FAIL ${f}`);
  console.log(failures.length ? `${failures.length} check(s) failed` : 'all checks passed; shots in ' + resolve(out));
  process.exit(failures.length ? 1 : 0);
}
