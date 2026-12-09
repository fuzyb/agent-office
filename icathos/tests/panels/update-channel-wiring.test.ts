// L7: the Update & restart screen, mounted in a real Chrome on the real panel modules (served by Vite from this
// checkout), with the desktop shell's real command handler (icathos/shell/app-protocol.ts) standing between the page
// and a stand-in office. No office, launcher or network is contacted: the office's answers are the test's.
//   - Without an update source (the fixture feed, the previews): the top bar's button is off, with "no update command".
//   - A source that isn't the live feed's: the screen opens, its buttons are off, and nothing is ever sent.
//   - The live feed's: off until the service is known; off for a hand-run office; on with it. The typed short SHA
//     sends exactly the route's `app.update` body, through the shell's guarded forward, which adds this run's proof.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import type { FetchLike } from '../../panels/update/update.js';
import { createAppHandler } from '../../shell/app-protocol.js';
import { APP_ORIGIN } from '../../shell/security.js';
import { launchForCapture, openAppPage } from '../scene/capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const OFFICE = 'http://127.0.0.1:4614';
const PROOF = 'placeholder-proof-not-a-real-key_0123456789';
const SHA = 'c'.repeat(40);

test('Update & restart: off without the live feed; on with it, the typed short SHA goes only through the guarded shell forward', { skip: CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)', timeout: 120_000 }, async (t) => {
  const requests: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
  let proofReads = 0;
  let answers = [
    { status: 403, body: { ok: false, code: 'not-owner', message: 'Only the owner can do this.' } },
    { status: 200, body: { ok: true, code: 'accepted', message: 'Building and testing ccccccc while Icathos keeps running. Then it restarts at once.' } },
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
    desktopProof: async () => { proofReads++; return PROOF; },
    readFile: async () => { throw new Error('commands must not use the file route'); },
  });
  const server = await createServer({ root: resolve(import.meta.dirname, '../../..'), configFile: false, appType: 'custom', server: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  server.middlewares.use((req, res, next) => {
    if (req.url !== '/') return next();
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><div id="app" data-icathos-app></div>');
  });
  await server.listen();
  const origin = server.resolvedUrls!.local[0];
  const browser = await launchForCapture(chromium, CHROME!);
  t.after(() => browser.close());
  const page = await openAppPage(browser, origin, '/');
  await page.exposeFunction('forwardUpdate', async (url: string, init: Parameters<FetchLike>[1]) => {
    requests.push({ url, init });
    const response = await handler(new Request(APP_ORIGIN + url, init));
    return { status: response.status, body: await response.text() };
  });
  // Plain JavaScript, so the test runner's transform helpers never reach the browser.
  const seen = await page.evaluate(`(async () => {
    const { mountPanels } = await import('/icathos/panels/panels.ts');
    const { updateSource } = await import('/icathos/scene/app.ts');
    const { FIXTURE_SNAPSHOT } = await import('/icathos/panels/fixture-snapshot.ts');
    const { UPDATE_WAITING, UPDATE_HAND_RUN, NO_CHANNEL } = await import('/icathos/panels/update/update.ts');
    const host = document.getElementById('app');
    const SHA = '${SHA}';
    const IDLE = { current: 'a'.repeat(40), state: 'idle', offer: { sha: SHA, commits: [{ sha: SHA, title: 'feat: a change' }, { sha: 'b'.repeat(40), title: 'fix: another' }], more: false }, notOffered: null, sha: null, message: null, waitingOn: [], checkedAt: Date.parse('2026-12-09T18:30:00Z') };
    let sends = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      sends++;
      const answer = await window.forwardUpdate(url, init);
      return new Response(answer.body, { status: answer.status });
    };
    const wait = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
    const out = {};
    try {
      // 1. No update source: the fixture feed has none.
      out.fixtureSource = updateSource({ mode: 'fixture' }) === undefined;
      const none = mountPanels(host, { tickMs: 0 });
      const off = none.root.querySelector('.icp-update');
      off.click();
      none.showScreen('update');
      out.none = { disabled: off.disabled, why: off.title, screen: none.screen, noScreen: none.root.querySelector('[data-icathos-update]') === null };
      none.destroy();

      // 2. A source that isn't the live feed's: the screen opens, but nothing can be sent.
      let facts = { known: true, update: IDLE };
      const listeners = new Set();
      const feed = { mode: 'live', update: { state: () => facts, subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)) } };
      const notLive = mountPanels(host, { tickMs: 0, update: { state: () => facts, subscribe: () => () => {} } });
      notLive.showScreen('update');
      const nl = notLive.root.querySelector('[data-icathos-update]');
      const idleNl = nl.querySelector('[data-action="idle"]');
      idleNl.click();
      out.notLive = { screen: notLive.screen, idleDisabled: idleNl.disabled, nowDisabled: nl.querySelector('[data-action="now"]').disabled, why: idleNl.title === NO_CHANNEL, sheetHidden: nl.querySelector('.ics-sheet').hidden, sends };
      notLive.destroy();

      // 3. The live feed's source.
      const source = updateSource(feed);
      out.liveSource = source.live === true;
      facts = { known: false, update: null };
      const panels = mountPanels(host, { tickMs: 0, update: source });
      panels.update(FIXTURE_SNAPSHOT, 'live');
      const button = panels.root.querySelector('.icp-update');
      const notify = () => listeners.forEach((fn) => fn());
      out.waiting = { disabled: button.disabled, why: button.title === UPDATE_WAITING };
      facts = { known: true, update: null };
      notify();
      out.handRun = { disabled: button.disabled, why: button.title === UPDATE_HAND_RUN };
      facts = { known: true, update: IDLE };
      notify();
      out.offered = { disabled: button.disabled, text: button.textContent };
      button.click();
      const root = panels.root.querySelector('[data-icathos-update]');
      out.opened = { screen: panels.screen, expanded: button.getAttribute('aria-expanded'), focusBack: document.activeElement === root.querySelector('.ics-back'), title: root.querySelector('.ics-h1').textContent, installed: root.querySelector('[data-role="installed"]').textContent, commits: [...root.querySelectorAll('[data-role="commits"] li')].map((li) => li.textContent) };

      const sendWith = async (action, typedWrong, typed) => {
        const before = sends;
        const b = root.querySelector('[data-action="' + action + '"]');
        const enabled = !b.disabled;
        b.click();
        const sheet = root.querySelector('.ics-sheet');
        const confirm = sheet.querySelector('[data-sheet="confirm"]');
        const input = sheet.querySelector('[data-field="confirm"]');
        const notes = [...sheet.querySelectorAll('.ics-sheet-note')].map((n) => n.textContent).join(' ');
        const initiallyDisabled = confirm.disabled;
        input.value = typedWrong;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const wrongDisabled = confirm.disabled;
        input.value = typed;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const ready = !confirm.disabled;
        const sentBeforeClick = sends - before;
        confirm.click();
        await wait(() => !root.querySelector('.ics-result').hidden && !b.disabled || !root.querySelector('.ics-result').hidden && root.querySelector('.ics-result').dataset.code === 'accepted');
        const result = root.querySelector('.ics-result');
        return { enabled, initiallyDisabled, wrongDisabled, ready, sentBeforeClick, sent: sends - before, closed: sheet.hidden, code: result.dataset.code, said: result.textContent, notes };
      };
      out.idle = await sendWith('idle', 'cccccc', 'ccccccc');
      out.now = await sendWith('now', SHA, ' CCCCCCC ');

      // After a send both buttons may be off, so focus is on the answer box (it stays focusable) and the screen's
      // Escape still works. Once the feed moves on from where it was answered, the old answer is dimmed as earlier.
      const resultBox = root.querySelector('.ics-result');
      out.afterSend = { focusResult: document.activeElement === resultBox, freshFirst: resultBox.dataset.stale === undefined };
      facts = { known: true, update: { ...IDLE, state: 'preparing', sha: SHA, message: 'Building and testing ccccccc.' } };
      notify();
      out.afterSend.dimmed = resultBox.dataset.stale === '' && /an earlier answer/.test(resultBox.textContent);
      out.afterSend.stillFocused = document.activeElement === resultBox;
      out.afterSend.buttonsOff = root.querySelector('[data-action="idle"]').disabled && root.querySelector('[data-action="now"]').disabled;
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      out.afterSend.screen = panels.screen;
      out.afterSend.focusButton = document.activeElement === button;
      panels.showScreen('update');
      out.midTurn = FIXTURE_SNAPSHOT.workers.filter((w) => w.state === 'working' || w.state === 'needs-you').map((w) => w.name);

      // The sheet's top-right ✕ closes it (AGENTS.md: every modal has one), and focus goes back where it was.
      facts = { known: true, update: { ...IDLE } };
      notify();
      const idleBtn = root.querySelector('[data-action="idle"]');
      idleBtn.click();
      const x = root.querySelector('.ics-sheet-box [data-sheet="close"]');
      const xr = x.getBoundingClientRect();
      const br = root.querySelector('.ics-sheet-box').getBoundingClientRect();
      out.closeX = { text: x.textContent, label: x.getAttribute('aria-label'), topRight: xr.top - br.top < 24 && br.right - xr.right < 24 && xr.left > br.left + br.width / 2 };
      x.click();
      Object.assign(out.closeX, { sheetHidden: root.querySelector('.ics-sheet').hidden, screen: panels.screen, focus: document.activeElement === idleBtn });

      // Escape closes a sheet, not the screen; then Escape closes the screen and focus returns to the button.
      idleBtn.click();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      out.escSheet = { sheetHidden: root.querySelector('.ics-sheet').hidden, screen: panels.screen, focus: document.activeElement === idleBtn };
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      out.escScreen = { screen: panels.screen, focus: document.activeElement === button };

      // The feed moves on: the screen follows it while open.
      panels.showScreen('update');
      facts = { known: true, update: { ...IDLE, state: 'waiting-idle', sha: SHA, waitingOn: ['Ada', 'Bo'], message: 'ccccccc is built and tested. Waiting until no worker is mid-turn: Ada, Bo.' } };
      notify();
      out.following = { title: root.querySelector('.ics-h1').textContent, waitingOn: [...root.querySelectorAll('[data-role="waiting-on"] li')].map((li) => li.textContent), status: root.querySelector('[data-role="status"]').textContent, idleDisabled: root.querySelector('[data-action="idle"]').disabled, button: button.textContent, buttonDisabled: button.disabled };
      panels.destroy();
      out.afterDestroy = listeners.size;
      return out;
    } finally {
      globalThis.fetch = original;
    }
  })()`) as Record<string, unknown>;

  const midTurn = seen.midTurn as string[];
  delete seen.midTurn;
  const nowNotes = (seen.now as { notes: string }).notes;
  delete (seen.now as Record<string, unknown>).notes;
  delete (seen.idle as Record<string, unknown>).notes;
  assert.ok(midTurn.length > 0, 'the fixture snapshot has workers mid-turn');
  assert.ok(midTurn.every((n) => nowNotes.includes(n)), `"now" names the workers mid-turn: ${midTurn.join(', ')}`);
  const said = { idle: (seen.idle as { said: string }).said, now: (seen.now as { said: string }).said };
  delete (seen.idle as Record<string, unknown>).said;
  delete (seen.now as Record<string, unknown>).said;
  assert.match(said.idle, /Not started.*Only the owner can do this\. Nothing was started\./);
  assert.match(said.now, /Started.*Building and testing ccccccc/);

  assert.deepEqual(seen, {
    fixtureSource: true,
    none: { disabled: true, why: 'Update & restart is not available here: this feed has no update command. It works in the live app that the Icathos launcher opened.', screen: null, noScreen: true },
    notLive: { screen: 'update', idleDisabled: true, nowDisabled: true, why: true, sheetHidden: true, sends: 0 },
    liveSource: true,
    waiting: { disabled: true, why: true },
    handRun: { disabled: true, why: true },
    offered: { disabled: false, text: 'Update & restart · ccccccc' },
    opened: { screen: 'update', expanded: 'true', focusBack: true, title: 'Update & restart · ccccccc offered', installed: 'aaaaaaa', commits: ['cccccccfeat: a change', 'bbbbbbbfix: another'] },
    idle: { enabled: true, initiallyDisabled: true, wrongDisabled: true, ready: true, sentBeforeClick: 0, sent: 1, closed: true, code: 'not-owner' },
    now: { enabled: true, initiallyDisabled: true, wrongDisabled: true, ready: true, sentBeforeClick: 0, sent: 1, closed: true, code: 'accepted' },
    afterSend: { focusResult: true, freshFirst: true, dimmed: true, stillFocused: true, buttonsOff: true, screen: null, focusButton: true },
    closeX: { text: '✕', label: 'Close', topRight: true, sheetHidden: true, screen: 'update', focus: true },
    escSheet: { sheetHidden: true, screen: 'update', focus: true },
    escScreen: { screen: null, focus: true },
    following: { title: 'Update & restart · waiting for workers to finish their turn', waitingOn: ['Ada', 'Bo'], status: 'ccccccc is built and tested. Waiting until no worker is mid-turn: Ada, Bo.', idleDisabled: true, button: 'Updating…', buttonDisabled: false },
    afterDestroy: 0,
  });
  const bodies = [
    { type: 'app.update', sha: SHA, when: 'idle', confirm: 'ccccccc' },
    { type: 'app.update', sha: SHA, when: 'now', confirm: ' CCCCCCC ' },
  ];
  assert.deepEqual(requests, bodies.map((body) => ({ url: '/api/icathos/command', init: { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(body) } })));
  assert.deepEqual(posted, bodies.map((body) => ({ url: OFFICE + '/api/icathos/command', headers: { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE, 'x-icathos-desktop-proof': PROOF }, body: JSON.stringify(body) })));
  assert.equal(proofReads, 2, 'only the shell reads its proof, once per confirmed command');
});
