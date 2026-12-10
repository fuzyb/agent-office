// Deterministic headless screenshots of the Hire sheet and Send home (terminals and hiring PR-E):
//
//   node --import tsx icathos/tests/panels/hiring-shots.ts <out-dir> [port] [width×height]
//
// Serves the real panel modules from this checkout with Vite on a loopback port, mounts the panels in headless Chrome
// over a plain page (no map), and shoots, at 1366×768 unless a size is given (1920x1080 or 1920×1080):
//   1. the labelled fixture: Hire and Send home off, "This is the labelled fixture: nothing is sent";
//   2. the Hire sheet, empty (Hire & start off: "Write the brief"); the office's real provider list, of which the
//      picker offers only Claude and Codex (the ones the map draws) and a note names the rest;
//   3. invalid: a brief over 4000 characters (the count in red, the reason under the button);
//   4. refused: the office's refusal, word for word;
//   5. accepted and waiting for the feed (never "hired" before the feed shows the worker);
//   6. the Send home confirm, with the keep warning (and "its turn stops" for a unit mid-turn).
// The office is a stand-in inside the page (its answers are this script's); nothing else is contacted. Every
// screenshot goes through the recorder guard (capture-guard.ts): this run's loopback page only, headless, with the
// panels' marker present; a self-test first shows it refusing anything else. Exits non-zero when a check fails.
// PNGs are written to <out-dir> only; they are evidence for the PR, never committed.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { launchForCapture, openAppPage } from '../scene/capture-guard.js';
import { CaptureRefused, guardedScreenshot, type CaptureTarget } from './capture-guard.js';
import { agentProviders } from '../../../src/server/agents.js';
import { AGENT_EFFORTS, PROVIDER_META, type AgentProvider } from '../../../src/shared/providers.js';
import { WORKER_ROLES } from '../../../src/shared/worker-identity.js';

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

/** A floor as the office's hiring read answers it: each provider from the office's own table, mapped exactly as
 *  src/server/http/routes/icathos-hiring.ts does (that module isn't imported: it would pull the whole server in). */
const officeFloor = (id: string, name: string, providers: readonly AgentProvider[], seatsFree: number, branch?: string) => ({
  id, name, worktreeDefault: !!branch, seatsFree,
  providers: providers.map((p) => {
    const meta = PROVIDER_META[p];
    const fixed = meta.models?.fixed;
    return { id: p, label: meta.label, isDefault: p === 'claude', efforts: meta.takesEffort ? [...AGENT_EFFORTS] : [], models: fixed ? fixed.map((m) => ({ id: m.id, name: m.name ?? null })) : null };
  }),
});
/** The office's answer: every provider an office started with Claude knows (agents.ts agentProviders), its roles. */
const ANSWER = {
  floors: [officeFloor('icathos', 'Icathos', agentProviders('claude'), 3, 'main'), officeFloor('galexii', 'Galexii', ['codex', 'opencode'], 0)],
  workers: { active: 6, limit: 12 },
  claudeSignIn: 'needed',
  roles: WORKER_ROLES.map((r) => ({ id: r.id, label: r.label })),
};
const OTHERS_NOTE = "Icathos's map shows Claude and Codex agents only, so OpenCode, Grok, Muse Code, DeepSeek Harness, Pi, Cursor are hired from the classic office.";
const REFUSAL = "You aren't signed in to Claude. Icathos has no sign-ins yet: sign in from the classic office's Your sign-ins. Nobody was hired.";

// Plain JavaScript strings, so no bundler helper names reach the page.
const SETUP = `(async () => {
  await import('/icathos/panels/index.ts');
  const { mountPanels } = await import('/icathos/panels/panels.ts');
  const { hiringSource, workerCommands } = await import('/icathos/scene/app.ts');
  const { FIXTURE_SNAPSHOT } = await import('/icathos/panels/fixture-snapshot.ts');
  const host = document.getElementById('app');
  const answers = [];
  // The stand-in office: answers in the order the script queues them.
  globalThis.fetch = async (url, init) => {
    window.__shots.sent.push({ url, body: init && init.body });
    const a = answers.shift() || { status: 502, body: { error: 'no answer queued' } };
    return new Response(JSON.stringify(a.body), { status: a.status });
  };
  const listeners = new Set();
  let read = { kind: 'read', answer: ${JSON.stringify(ANSWER)} };
  const live = { live: true, state: () => read, subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)), refresh: () => {} };
  window.__shots = {
    sent: [], answers, panels: null,
    mount(kind) {
      if (this.panels) this.panels.destroy();
      const fixture = kind === 'fixture';
      this.panels = mountPanels(host, { tickMs: 0, now: () => Date.parse('2026-12-09T10:00:00Z'), timeZone: 'UTC', hiring: fixture ? hiringSource({ mode: 'fixture' }) : live, onCommand: workerCommands({ mode: fixture ? 'fixture' : 'live' }) });
      this.panels.update(FIXTURE_SNAPSHOT, 'live');
      return this.panels;
    },
  };
  return true;
})()`;

const READ = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (e) => (e && !e.closest('[hidden]') ? e.textContent.replace(/\\s+/g, ' ').trim() : null);
  const hire = q('.icp-hire');
  const home = q('[data-action="home"]');
  const go = q('[data-icathos-hiring] [data-action="hire"]');
  return {
    hire: { disabled: hire.disabled, title: hire.title },
    home: home ? { disabled: home.disabled, title: home.title, text: home.textContent } : null,
    status: t(q('.icp-cmd-status')),
    sheetOpen: !!q('[data-icathos-hiring]') && !q('[data-icathos-hiring]').hidden,
    phase: q('[data-icathos-hiring]') ? q('[data-icathos-hiring]').dataset.phase : null,
    go: go ? { disabled: go.disabled, title: go.title, text: go.textContent } : null,
    result: t(q('.ich-result')),
    count: t(q('.ich-count')),
    providers: [...document.querySelectorAll('[data-icathos-hiring] [data-field="provider"] option')].map((o) => o.textContent),
    notes: [...document.querySelectorAll('[data-icathos-hiring] [data-role="notes"] li')].map((li) => li.textContent),
    close: !!q('.ich-close'),
    text: document.body.innerText,
  };
})()`;

interface Read {
  hire: { disabled: boolean; title: string };
  home: { disabled: boolean; title: string; text: string } | null;
  status: string | null;
  sheetOpen: boolean;
  phase: string | null;
  go: { disabled: boolean; title: string; text: string } | null;
  result: string | null;
  count: string | null;
  providers: string[];
  notes: string[];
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
      await guardedScreenshot(page, target, { path: resolve(out, `hiring-${name}.png`) });
      results[name] = { ...r, text: undefined };
    };
    const FIXTURE = 'This is the labelled fixture: nothing is sent.';

    // 1. The labelled fixture: Hire and Send home are off, with why; nothing is sent.
    await page.evaluate("(() => { const p = window.__shots.mount('fixture'); p.select('fx-builder'); document.querySelector('.icp-hire').click(); document.querySelector('[data-action=\"home\"]').click(); })()");
    await shoot('1-fixture-disabled', (r) => [
      [r.hire.disabled && r.hire.title === FIXTURE, 'Hire is off with the fixture reason'],
      [r.home?.disabled === true && r.home.title === FIXTURE, 'Send home is off with the fixture reason'],
      [r.text.includes(FIXTURE), 'the reason is visible on the card'],
      [!r.sheetOpen, 'no sheet opened'],
    ]);

    // 2. The live source: the Hire sheet, empty.
    await page.evaluate("(() => { window.__shots.mount('live'); document.querySelector('.icp-hire').click(); })()");
    await shoot('2-sheet-empty', (r) => [
      [!r.hire.disabled, 'Hire is on'],
      [r.sheetOpen && r.close, 'the sheet is open, with its ✕'],
      [r.go?.disabled === true && r.go.title === 'Write the brief: the new agent starts on it.', 'Hire & start is off until there is a brief'],
      [JSON.stringify(r.providers) === JSON.stringify(['Claude Code (office default)', 'Codex']), `the picker offers only what the map draws: ${JSON.stringify(r.providers)}`],
      [r.notes.includes(OTHERS_NOTE), 'the note names the providers hired from the classic office'],
    ]);

    // 3. Invalid: a brief over 4000 characters.
    await page.evaluate(`(() => {
      const b = document.querySelector('[data-field="brief"]');
      b.value = 'Make the Ledger page load its usage bars from the feed, not a fixture. '.repeat(57).slice(0, 4001);
      b.dispatchEvent(new Event('input', { bubbles: true }));
      const n = document.querySelector('[data-field="name"]');
      n.value = 'Ada';
      n.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await shoot('3-sheet-invalid', (r) => [
      [r.go?.disabled === true && r.go.title === 'The brief is over 4000 characters (4001).', 'the reason is said'],
      [r.count === '4001 / 4000', 'the count says how far over'],
    ]);

    // 4. Refused: the office's own words.
    await page.evaluate(`(async () => {
      window.__shots.answers.push({ status: 200, body: { ok: false, code: 'refused', message: ${JSON.stringify(REFUSAL)} } });
      const b = document.querySelector('[data-field="brief"]');
      b.value = 'Make the Ledger page load its usage bars from the feed, not a fixture.';
      b.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-icathos-hiring] [data-action="hire"]').click();
      for (let i = 0; i < 100 && document.querySelector('[data-icathos-hiring]').dataset.phase === 'sending'; i++) await new Promise((r) => setTimeout(r, 10));
    })()`);
    await shoot('4-sheet-refused', (r) => [
      [r.phase === 'refused', 'the sheet is in its refused state'],
      [r.result === `Not hired${REFUSAL}`, 'the refusal is word for word'],
    ]);

    // 5. Accepted: waiting for the feed, not "hired".
    await page.evaluate(`(async () => {
      window.__shots.answers.push({ status: 200, body: { ok: true, worker: { id: 'w-ada', name: 'Ada' } } });
      document.querySelector('[data-icathos-hiring] [data-action="hire"]').click();
      for (let i = 0; i < 100 && document.querySelector('[data-icathos-hiring]').dataset.phase !== 'waiting-feed'; i++) await new Promise((r) => setTimeout(r, 10));
    })()`);
    await shoot('5-sheet-waiting-for-feed', (r) => [
      [r.phase === 'waiting-feed', 'the sheet waits for the feed'],
      [r.result !== null && !/\bhired\b/i.test(r.result), 'it is not called hired'],
      [r.go?.disabled === true, 'Hire & start is off while it waits'],
    ]);

    // 6. Send home's confirm with the keep warning (Builder 2 is mid-turn in the fixture snapshot).
    await page.evaluate("(() => { const p = window.__shots.panels; p.showScreen(null); p.select('fx-builder'); document.querySelector('[data-action=\"home\"]').click(); })()");
    await shoot('6-send-home-confirm', (r) => [
      [r.home?.text === 'Confirm', 'the second press confirms'],
      [r.status === "Press Confirm to send Builder 2 home. Its worktree and branch are kept: nothing is deleted. It's mid-turn, so its turn stops.", 'the keep warning and the turn note are said'],
    ]);

    const sent = (await page.evaluate('window.__shots.sent')) as { url: string; body: string }[];
    results.sent = sent;
    check(sent.length === 2 && sent.every((s) => s.url === '/api/icathos/command' && JSON.parse(s.body).type === 'worker.hire'), 'only the two hires were sent; the fixture and the unconfirmed Send home sent nothing');
    await page.close();
  } finally {
    await browser.close();
    await server.close();
  }
  writeFileSync(resolve(out, 'hiring-results.json'), JSON.stringify({ failures, results }, null, 2));
  return { failures };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('hiring-shots.ts')) {
  const out = process.argv[2];
  if (!out) {
    console.error('usage: node --import tsx icathos/tests/panels/hiring-shots.ts <out-dir> [port] [width×height]');
    process.exit(2);
  }
  const size = process.argv[4]?.match(/^(\d{3,4})[x×](\d{3,4})$/);
  if (process.argv[4] && !size) {
    console.error(`not a size: ${process.argv[4]} (use e.g. 1920x1080)`);
    process.exit(2);
  }
  const { failures } = await run(resolve(out), Number(process.argv[3] ?? 4831), size ? { width: Number(size[1]), height: Number(size[2]) } : undefined);
  for (const f of failures) console.error(`FAIL ${f}`);
  console.log(failures.length ? `${failures.length} check(s) failed` : 'all checks passed; shots in ' + resolve(out));
  process.exit(failures.length ? 1 : 0);
}
