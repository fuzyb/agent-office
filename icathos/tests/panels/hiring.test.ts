// Terminals and hiring PR-E: the Hire sheet and Send home (UI only; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197).
//   - The sheet's checks mirror the office's (brief 1–4000, the provider list from the hiring read), each with its
//     reason; a refusal is shown word for word; nothing is "hired" before the feed shows the worker.
//   - Send home goes through `onCommand` and says the worktree and branch are kept (D4).
//   - Live only (§3.4, the fuzyb/agent-office#93 rule): a fixture feed gets no hire or send-home channel.
//   - The modal has a top-right ✕; ✕ and Escape put focus straight back on Hire.
// The last test mounts the real panels in headless Chrome (served by Vite from this checkout), with the desktop
// shell's real command handler (icathos/shell/app-protocol.ts) between the page and a stand-in office. No office,
// launcher or network is contacted: the office's answers are the test's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import {
  AGENTS_ONLY, BRIEF_MAX, HIRE_FIXTURE, HIRE_NO_FLOORS, HIRE_NO_SOURCE, HIRE_WAITING, SIGN_IN_NEEDED, changeForm, cleanBrief, defaultForm, formProblem, hireButtonReason, hireCommand,
  notesView, phaseAfter, resultView, submitView, type HireForm,
} from '../../panels/hiring/view.js';
import { HOME_KEEPS, TURN_STOPS, sendHomeConfirmText } from '../../panels/unitcard.js';
import type { HiringAnswer, HiringRead } from '../../panels/worker-client.js';
import { connectHiringSource, createHiringSource, fixtureHiringSource } from '../../scene/hiring-source.js';
import type { FetchLike } from '../../panels/talk-client.js';
import { createAppHandler } from '../../shell/app-protocol.js';
import { APP_ORIGIN } from '../../shell/security.js';
import { launchForCapture, openAppPage } from '../scene/capture-guard.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ANSWER: HiringAnswer = {
  floors: [
    { id: 'icathos', name: 'Icathos', worktreeDefault: true, seatsFree: 3, providers: [
      { id: 'claude', label: 'Claude', isDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], models: null },
      { id: 'codex', label: 'Codex', isDefault: false, efforts: ['low', 'medium', 'high'], models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }] },
    ] },
    { id: 'galexii', name: 'Galexii', worktreeDefault: false, seatsFree: 0, providers: [{ id: 'codex', label: 'Codex', isDefault: true, efforts: [], models: null }] },
  ],
  workers: { active: 6, limit: 12 },
  claudeSignIn: 'needed',
  roles: [{ id: 'developer', label: 'Software Developer' }],
};
const READ: HiringRead = { kind: 'read', answer: ANSWER };
const filled = (over: Partial<HireForm> = {}): HireForm => ({ ...defaultForm(ANSWER, 'icathos'), brief: 'Fix the flaky test', ...over });

test('the Hire button: off with why for no source, the fixture, a pending read, a refusal, no floors; on with a live read', () => {
  assert.equal(hireButtonReason(undefined, READ), HIRE_NO_SOURCE);
  assert.equal(hireButtonReason({}, READ), HIRE_FIXTURE);
  assert.equal(hireButtonReason({ live: false }, READ), HIRE_FIXTURE);
  assert.equal(HIRE_FIXTURE, 'This is the labelled fixture: nothing is sent.');
  assert.equal(hireButtonReason({ live: true }, { kind: 'waiting' }), HIRE_WAITING);
  assert.equal(hireButtonReason({ live: true }, { kind: 'unavailable', reason: 'Only the owner can hire from Icathos.' }), 'Only the owner can hire from Icathos.');
  assert.equal(hireButtonReason({ live: true }, { kind: 'read', answer: { ...ANSWER, floors: [] } }), HIRE_NO_FLOORS);
  assert.equal(hireButtonReason({ live: true }, READ), null);
});

test('a new form: the selected district\'s floor, its default provider, its worktree default; changes follow the read', () => {
  assert.deepEqual(defaultForm(ANSWER, 'galexii'), { floorId: 'galexii', provider: 'codex', model: '', effort: '', role: '', name: '', brief: '', worktree: false });
  assert.deepEqual(defaultForm(ANSWER, 'nope'), { floorId: 'icathos', provider: 'claude', model: '', effort: '', role: '', name: '', brief: '', worktree: true });
  let f = changeForm(ANSWER, filled({ effort: 'max' }), 'provider', 'codex');
  assert.equal(f.effort, '', "an effort Codex doesn't take is cleared");
  f = changeForm(ANSWER, { ...f, model: 'gpt-5.5', effort: 'high' }, 'floorId', 'galexii');
  assert.deepEqual([f.provider, f.model, f.effort, f.worktree], ['codex', '', '', false]);
});

test('the checks mirror the office: brief 1–4000 (cleaned as the office cleans it), the read\'s providers, seats, limit, fields', () => {
  assert.equal(formProblem(ANSWER, filled()), null);
  assert.equal(formProblem(ANSWER, filled({ brief: '' })), 'Write the brief: the new agent starts on it.');
  assert.equal(formProblem(ANSWER, filled({ brief: ' \r\n\x07\t ' })), 'Write the brief: the new agent starts on it.');
  assert.equal(formProblem(ANSWER, filled({ brief: 'x'.repeat(BRIEF_MAX) })), null);
  assert.equal(formProblem(ANSWER, filled({ brief: 'x'.repeat(BRIEF_MAX + 1) })), 'The brief is over 4000 characters (4001).');
  assert.equal(cleanBrief('  a\r\nb\x00\x1bc\t '), 'a\nbc');
  assert.equal(formProblem(ANSWER, filled({ provider: 'grok' })), 'Pick a provider: Icathos runs Claude, Codex.');
  assert.equal(formProblem(ANSWER, filled({ provider: 'codex', model: 'gpt-4' })), "Pick one of Codex's models.");
  assert.equal(formProblem(ANSWER, filled({ provider: 'codex', effort: 'max' })), "Codex doesn't take that effort.");
  assert.equal(formProblem(ANSWER, filled({ name: 'Ada\x1b[31m' })), "Name can't hold control characters or only spaces.");
  assert.equal(formProblem(ANSWER, filled({ role: 'r'.repeat(201) })), 'Role is over 200 characters.');
  assert.equal(formProblem(ANSWER, filled({ floorId: 'galexii', provider: 'codex' })), 'Every desk and bean bag on Galexii is taken: send someone home first.');
  assert.equal(formProblem({ ...ANSWER, workers: { active: 12, limit: 12 } }, filled()), 'The office is at its worker limit (12 of 12): send someone home first.');
  assert.equal(formProblem(ANSWER, filled({ floorId: 'gone' })), 'Pick a floor.');
});

test('the command: agents only (no kind, no desk), trimmed, blanks left out, worktree only where the floor has a branch', () => {
  assert.deepEqual(hireCommand(ANSWER, filled({ brief: '  Fix it\r\n  ', name: ' Ada ', role: 'Software Developer' })), {
    type: 'worker.hire', floorId: 'icathos', brief: 'Fix it', provider: 'claude', role: 'Software Developer', name: 'Ada', worktree: true,
  });
  const noBranch = { ...ANSWER, floors: [{ ...ANSWER.floors[1], seatsFree: 2 }] };
  const c = hireCommand(noBranch, { ...defaultForm(noBranch, null), brief: 'b' });
  assert.deepEqual(c, { type: 'worker.hire', floorId: 'galexii', brief: 'b', provider: 'codex' });
  assert.equal(hireCommand(ANSWER, filled({ brief: '' })), null);
  for (const cmd of [hireCommand(ANSWER, filled()), c]) assert.ok(cmd && !('kind' in cmd) && !('deskId' in cmd));
});

test('the sheet says what it is, the seats, the limit and the sign-in; Hire & start says why it is off', () => {
  assert.match(AGENTS_ONLY, /^Hires an agent\./);
  assert.deepEqual(notesView(ANSWER, filled()), ['3 free seats on Icathos.', '6 of 12 workers in the office.', SIGN_IN_NEEDED]);
  assert.deepEqual(notesView({ ...ANSWER, workers: { active: 1, limit: null } }, filled({ floorId: 'galexii', provider: 'codex' })), ['0 free seats on Galexii.', '1 worker in the office; no worker limit set.', "Galexii has no branch, so a hire there doesn't get a worktree of its own."]);
  assert.deepEqual(submitView(ANSWER, filled(), { kind: 'editing' }, null), { reason: null, text: 'Hire & start' });
  assert.deepEqual(submitView(ANSWER, filled(), { kind: 'editing' }, HIRE_FIXTURE), { reason: HIRE_FIXTURE, text: 'Hire & start' });
  assert.deepEqual(submitView(ANSWER, filled(), { kind: 'sending' }, null), { reason: "Waiting for the office's answer.", text: 'Hiring…' });
  assert.equal(submitView(ANSWER, filled({ brief: '' }), { kind: 'editing' }, null).reason, 'Write the brief: the new agent starts on it.');
  assert.equal(submitView(null, null, { kind: 'editing' }, null).reason, HIRE_WAITING);
});

test('the answer: a refusal word for word; an accepted hire waits for the feed and is never called hired', () => {
  const said = "You aren't signed in to Claude. Icathos has no sign-ins yet: sign in from the classic office's Your sign-ins. Nobody was hired.";
  assert.deepEqual(resultView(phaseAfter({ kind: 'refused', code: 'refused', message: said })), { tone: 'bad', title: 'Not hired', text: said });
  const waiting = phaseAfter({ kind: 'hired', worker: { id: 'w-9', name: 'Ada' } });
  assert.deepEqual(waiting, { kind: 'waiting-feed', worker: { id: 'w-9', name: 'Ada' } });
  const v = resultView(waiting)!;
  assert.equal(v.title, 'Starting Ada');
  assert.doesNotMatch(`${v.title} ${v.text}`, /\bhired\b/i);
  assert.match(v.text, /isn't on the map yet/);
  assert.equal(submitView(ANSWER, filled(), waiting, null).reason, "Waiting for the office's feed to show Ada.");
});

test('Send home: the confirm says the worktree and branch are kept (D4), and that a mid-turn unit\'s turn stops', () => {
  assert.equal(sendHomeConfirmText('Builder 2', false), `Press Confirm to send Builder 2 home. ${HOME_KEEPS}`);
  assert.equal(sendHomeConfirmText('Builder 2', true), `Press Confirm to send Builder 2 home. ${HOME_KEEPS} ${TURN_STOPS}`);
  assert.equal(HOME_KEEPS, 'Its worktree and branch are kept: nothing is deleted.');
});

test('the hiring source: the fixture reads and sends nothing; the live one reads, re-reads when asked, and stops on dispose', async () => {
  const fixture = fixtureHiringSource<HiringRead>({ kind: 'unavailable', reason: HIRE_FIXTURE });
  assert.equal(fixture.live, false);
  assert.deepEqual(fixture.state(), { kind: 'unavailable', reason: HIRE_FIXTURE });
  connectHiringSource(fixture)(); // nothing to start or stop

  const signals: AbortSignal[] = [];
  let answer: HiringRead = READ;
  let release: (() => void) | null = null;
  const timers: (() => void)[] = [];
  const live = createHiringSource<HiringRead>(async (signal) => {
    signals.push(signal);
    await new Promise<void>((r) => (release = r));
    return answer;
  }, { kind: 'waiting' }, (fn) => (timers.push(fn), () => {}));
  assert.equal(live.live, true);
  let heard = 0;
  live.subscribe(() => heard++);
  const stop = connectHiringSource(live);
  assert.deepEqual(live.state(), { kind: 'waiting' });
  live.refresh(); // asked during the read: read once more afterwards
  release!();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([live.state(), heard, signals.length], [READ, 1, 2]);
  answer = { kind: 'unavailable', reason: 'Only the owner can hire from Icathos.' };
  release!();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([live.state(), heard, timers.length], [answer, 2, 1]);
  timers[0](); // the minute's re-read starts…
  stop(); // …and the app is taken down: it is aborted and nothing more is heard
  assert.equal(signals[2].aborted, true);
  release!();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(heard, 2);
});

test('panels.ts gives the hire channel and Send home only to a live source (the fuzyb/agent-office#93 rule)', () => {
  const panels = readFileSync(join(root, 'panels', 'panels.ts'), 'utf8');
  assert.match(panels, /channel: opts\.hiring\.live === true \? hireChannel\(fetch\) : undefined/);
  assert.match(panels, /const fixture = opts\.hiring !== undefined && opts\.hiring\.live !== true;/);
  assert.match(panels, /const send = opts\.onCommand && !fixture \?/);
  const app = readFileSync(join(root, 'scene', 'app.ts'), 'utf8');
  assert.match(app, /return feed\.mode === 'live' \? commandChannel\(/);
  assert.match(app, /if \(feed\.mode !== 'live'\) return fixtureHiringSource/);
  // Nothing sensitive is shown: the sheet and its client never touch storage, logs or markup.
  for (const f of ['panels/hiring/hiring.ts', 'panels/hiring/view.ts', 'panels/worker-client.ts', 'scene/hiring-source.ts']) {
    const src = readFileSync(join(root, f), 'utf8');
    assert.doesNotMatch(src, /localStorage|sessionStorage|console\.|innerHTML|insertAdjacentHTML/, f);
  }
});

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const OFFICE = 'http://127.0.0.1:4615';
const PROOF = 'placeholder-proof-not-a-real-key_0123456789';

test('mounted: the fixture sends nothing; live, the Hire sheet and Send home go only through the guarded shell forward', { skip: CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)', timeout: 120_000 }, async (t) => {
  const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
  let answers = [
    { status: 200, body: { ok: false, code: 'refused', message: "You aren't signed in to Claude. Icathos has no sign-ins yet: sign in from the classic office's Your sign-ins. Nobody was hired." } },
    { status: 200, body: { ok: true, worker: { id: 'w-new', name: 'Ada' } } },
    { status: 200, body: { ok: true, delivered: ['fx-builder'], refused: [] } },
  ];
  const handler = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async () => { throw new Error('commands must not use the read route'); },
    postOffice: async (url, headers, body) => {
      posted.push({ url, headers, body });
      const [a, ...rest] = answers;
      answers = rest;
      return new Response(JSON.stringify(a.body), { status: a.status });
    },
    desktopProof: async () => PROOF,
    readFile: async () => { throw new Error('commands must not use the file route'); },
  });
  const server = await createServer({ root: resolve(import.meta.dirname, '../../..'), configFile: false, appType: 'custom', server: { host: '127.0.0.1', port: 0 } });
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
  await page.exposeFunction('forwardCommand', async (url: string, init: Parameters<FetchLike>[1]) => {
    const response = await handler(new Request(APP_ORIGIN + url, init));
    return { status: response.status, body: await response.text() };
  });
  const seen = await page.evaluate(`(async () => {
    await import('/icathos/panels/index.ts');
    const { mountPanels } = await import('/icathos/panels/panels.ts');
    const { hiringSource, workerCommands } = await import('/icathos/scene/app.ts');
    const { FIXTURE_SNAPSHOT } = await import('/icathos/panels/fixture-snapshot.ts');
    const answer = ${JSON.stringify(ANSWER)};
    const host = document.getElementById('app');
    let sends = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      sends++;
      const a = await window.forwardCommand(url, init);
      return new Response(a.body, { status: a.status });
    };
    const wait = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
    const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const type = (el, v) => { el.value = v; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
    const out = {};
    try {
      // 1. The fixture feed: its source is not live and it gets no onCommand. Hire and Send home are off; nothing is sent.
      const fx = hiringSource({ mode: 'fixture' });
      out.fixtureSource = { live: fx.live, start: 'start' in fx, onCommand: workerCommands({ mode: 'fixture' }) === undefined };
      // Even an onCommand handed in alongside a fixture source is not used.
      const fixture = mountPanels(host, { tickMs: 0, hiring: fx, onCommand: async () => { sends++; return { ok: true, seq: 1 }; } });
      fixture.update(FIXTURE_SNAPSHOT, 'live');
      fixture.select('fx-builder');
      const fh = fixture.root.querySelector('.icp-hire');
      const fhome = fixture.root.querySelector('[data-action="home"]');
      fh.click(); fhome.click();
      fixture.showScreen('hiring');
      const fsheet = fixture.root.querySelector('[data-icathos-hiring] [data-action="hire"]');
      out.fixture = { hireDisabled: fh.disabled, hireWhy: fh.title, homeDisabled: fhome.disabled, homeWhy: fhome.title, sheetHire: fsheet.disabled, sheetWhy: fsheet.title, sends };
      fixture.destroy();

      // 2. The live feed's source and command channel.
      let read = { kind: 'waiting' };
      const listeners = new Set();
      const refreshes = [];
      const source = { live: true, state: () => read, subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)), refresh: () => refreshes.push(1) };
      const notify = () => listeners.forEach((fn) => fn());
      const selected = [];
      const panels = mountPanels(host, { tickMs: 0, hiring: source, onCommand: workerCommands({ mode: 'live' }), onSelectWorker: (id) => { selected.push(id); panels.select(id); } });
      panels.update(FIXTURE_SNAPSHOT, 'live');
      const hire = panels.root.querySelector('.icp-hire');
      out.waiting = { disabled: hire.disabled, why: hire.title };
      read = { kind: 'read', answer };
      notify();
      out.ready = { disabled: hire.disabled, title: hire.title };
      hire.click();
      const sheet = panels.root.querySelector('[data-icathos-hiring]');
      const q = (s) => sheet.querySelector(s);
      const go = q('[data-action="hire"]');
      out.opened = { screen: panels.screen, expanded: hire.getAttribute('aria-expanded'), focus: document.activeElement === q('[data-field="floorId"]'), refreshed: refreshes.length, floors: [...q('[data-field="floorId"]').options].map((o) => o.textContent), providers: [...q('[data-field="provider"]').options].map((o) => o.textContent), emptyDisabled: go.disabled, emptyWhy: go.title };

      // The ✕ is top-right, and ✕ puts focus straight back on Hire; so does Escape.
      const x = q('.ich-close');
      const xr = x.getBoundingClientRect(), br = q('.ich-box').getBoundingClientRect();
      out.closeX = { text: x.textContent, label: x.getAttribute('aria-label'), topRight: xr.top - br.top < 24 && br.right - xr.right < 24 };
      x.click();
      Object.assign(out.closeX, { screen: panels.screen, focus: document.activeElement === hire });
      hire.click();
      key(document.activeElement, 'Escape');
      out.esc = { screen: panels.screen, focus: document.activeElement === hire };

      // Invalid, then a refusal shown word for word.
      hire.click();
      type(q('[data-field="brief"]'), 'x'.repeat(4001));
      out.invalid = { disabled: go.disabled, why: go.title, count: q('[data-role="count"]').textContent };
      type(q('[data-field="brief"]'), '  Fix the flaky test  ');
      type(q('[data-field="name"]'), 'Ada');
      const before = sends;
      go.click();
      out.sending = { text: go.textContent, disabled: go.disabled };
      await wait(() => sheet.dataset.phase !== 'sending');
      out.refused = { phase: sheet.dataset.phase, title: q('.ich-result-title').textContent, text: q('.ich-result-text').textContent, sent: sends - before, keptBrief: q('[data-field="brief"]').value, again: !go.disabled };

      // Accepted: the sheet waits for the feed; nothing is selected or called hired until the feed shows the worker.
      go.click();
      await wait(() => sheet.dataset.phase === 'waiting-feed');
      out.accepted = { phase: sheet.dataset.phase, title: q('.ich-result-title').textContent, hireOff: go.disabled, selected: selected.length, screen: panels.screen, saysHired: /\\bhired\\b/i.test(q('.ich-result').textContent) };
      panels.update(FIXTURE_SNAPSHOT, 'live'); // the feed hasn't shown it yet
      out.stillWaiting = { phase: sheet.dataset.phase, screen: panels.screen };
      const w = FIXTURE_SNAPSHOT.workers[0];
      panels.update({ ...FIXTURE_SNAPSHOT, workers: [...FIXTURE_SNAPSHOT.workers, { ...w, id: 'w-new', name: 'Ada' }] }, 'live');
      out.arrived = { screen: panels.screen, selected: [...selected], panelsSelected: panels.selected, phase: sheet.dataset.phase, brief: q('[data-field="brief"]').value };

      // Send home: the confirm says what is kept; the second press sends exactly {type, workerId} through onCommand.
      panels.select('fx-builder');
      const home = panels.root.querySelector('[data-action="home"]');
      const status = panels.root.querySelector('.icp-cmd-status');
      const homeBefore = sends;
      home.click();
      out.confirm = { text: home.textContent, status: status.textContent, sent: sends - homeBefore };
      home.click();
      await wait(() => /going home/.test(status.textContent));
      out.sentHome = { status: status.textContent, sent: sends - homeBefore };
      panels.destroy();
      out.afterDestroy = listeners.size;
      return out;
    } finally {
      globalThis.fetch = original;
    }
  })()`) as Record<string, unknown>;

  assert.deepEqual(seen, {
    fixtureSource: { live: false, start: false, onCommand: true },
    fixture: { hireDisabled: true, hireWhy: HIRE_FIXTURE, homeDisabled: true, homeWhy: HIRE_FIXTURE, sheetHire: true, sheetWhy: HIRE_FIXTURE, sends: 0 },
    waiting: { disabled: true, why: HIRE_WAITING },
    ready: { disabled: false, title: 'Hire an agent: opens the Hire sheet.' },
    opened: { screen: 'hiring', expanded: 'true', focus: true, refreshed: 1, floors: ['Icathos', 'Galexii'], providers: ['Claude (office default)', 'Codex'], emptyDisabled: true, emptyWhy: 'Write the brief: the new agent starts on it.' },
    closeX: { text: '✕', label: 'Close', topRight: true, screen: null, focus: true },
    esc: { screen: null, focus: true },
    invalid: { disabled: true, why: 'The brief is over 4000 characters (4001).', count: '4001 / 4000' },
    sending: { text: 'Hiring…', disabled: true },
    refused: { phase: 'refused', title: 'Not hired', text: "You aren't signed in to Claude. Icathos has no sign-ins yet: sign in from the classic office's Your sign-ins. Nobody was hired.", sent: 1, keptBrief: '  Fix the flaky test  ', again: true },
    accepted: { phase: 'waiting-feed', title: 'Starting Ada', hireOff: true, selected: 0, screen: 'hiring', saysHired: false },
    stillWaiting: { phase: 'waiting-feed', screen: 'hiring' },
    arrived: { screen: null, selected: ['w-new'], panelsSelected: 'w-new', phase: 'editing', brief: '' },
    confirm: { text: 'Confirm', status: `Press Confirm to send Builder 2 home. ${HOME_KEEPS} ${TURN_STOPS}`, sent: 0 },
    sentHome: { status: `Builder 2 is going home. ${HOME_KEEPS}`, sent: 1 },
    afterDestroy: 0,
  });
  const hireBody = { type: 'worker.hire', floorId: 'icathos', brief: 'Fix the flaky test', provider: 'claude', name: 'Ada', worktree: true };
  assert.deepEqual(posted, [hireBody, hireBody, { type: 'worker.send-home', workerId: 'fx-builder' }].map((body) => ({
    url: OFFICE + '/api/icathos/command',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE, 'x-icathos-desktop-proof': PROOF },
    body: JSON.stringify(body),
  })));
});
