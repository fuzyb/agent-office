import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { siteChannel, type FetchLike } from '../../panels/sites/client.js';
import { createAppHandler } from '../../shell/app-protocol.js';
import { APP_ORIGIN } from '../../shell/security.js';
import { launchForCapture, openAppPage } from '../scene/capture-guard.js';

const CHROME = [process.env.ICATHOS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
  (p): p is string => Boolean(p && existsSync(p)),
);
const OFFICE = 'http://127.0.0.1:4613';
const PROOF = 'placeholder-proof-not-a-real-key_0123456789';

test('mounted Sites gets the page channel; confirmed commands use only the guarded shell forward', { skip: CHROME ? false : 'no Chrome found (set ICATHOS_CHROME)', timeout: 120_000 }, async (t) => {
  const requests: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
  let proofReads = 0;
  const handler = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async () => { throw new Error('commands must not use the read route'); },
    postOffice: async (url, headers, body) => {
      posted.push({ url, headers, body });
      return new Response(JSON.stringify({ ok: false, code: 'owner-only', message: 'Owner session required.' }), { status: 403 });
    },
    desktopProof: async () => { proofReads++; return PROOF; },
    readFile: async () => { throw new Error('commands must not use the file route'); },
  });
  // Serve only a local test host and the real renderer modules. No office or live site is contacted.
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
  await page.exposeFunction('forwardSites', async (url: string, init: Parameters<FetchLike>[1]) => {
    requests.push({ url, init });
    const response = await handler(new Request(APP_ORIGIN + url, init));
    return { status: response.status, body: await response.text() };
  });
  // Plain JavaScript, so the test runner's transform helpers never reach the browser.
  const seen = await page.evaluate(`(async () => {
    const { mountPanels } = await import('/icathos/panels/panels.ts');
    const { sitesSource } = await import('/icathos/scene/app.ts');
    const { FIXTURE_GALEXII, FIXTURE_GALEXII_DOWN } = await import('/icathos/sites/fixture.ts');
    const { mountSites } = await import('/icathos/panels/sites/sites.ts');
    const { NO_CHANNEL } = await import('/icathos/panels/sites/view.ts');
    const { siteChannel, readSiteAnswer } = await import('/icathos/panels/sites/client.ts');
    const noChannel = mountSites(document.getElementById('app'));
    noChannel.update([FIXTURE_GALEXII]);
    const disabledWithoutChannel = noChannel.root.querySelector('[data-action="deploy"]').disabled;
    noChannel.destroy();
    const refused = readSiteAnswer(403, { ok: false, code: 'owner-only', message: 'Owner session required.' });
    const broken = siteChannel(async () => { throw new TypeError('offline'); });
    const errored = await broken.send({ type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' });
    const unavailableChecks = [];
    // SiteChannel's unavailable branch carries a host refusal/error reason; it must never enable a send.
    for (const [kind, reason] of [['missing', NO_CHANNEL], ['refused', refused.message], ['error', errored.message]]) {
      const panel = mountSites(document.getElementById('app'), kind === 'missing' ? {} : { channel: { unavailable: reason } });
      panel.update([FIXTURE_GALEXII_DOWN]);
      const deploy = panel.root.querySelector('[data-action="deploy"]');
      const rollback = panel.root.querySelector('[data-action="rollback"]');
      deploy.click();
      rollback.click();
      unavailableChecks.push({ kind, deployDisabled: deploy.disabled, rollbackDisabled: rollback.disabled, deployReason: deploy.title === reason, rollbackReason: rollback.title === reason, message: panel.root.querySelector('.ics-why').textContent === reason, sheetHidden: panel.root.querySelector('.ics-sheet').hidden });
      panel.destroy();
    }
    let sites = [FIXTURE_GALEXII];
    let sends = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      sends++;
      const answer = await window.forwardSites(url, init);
      return new Response(answer.body, { status: answer.status });
    };
    const fixtureSource = sitesSource({ mode: 'fixture' });
    const fixtureChecks = [];
    for (const reading of [FIXTURE_GALEXII, FIXTURE_GALEXII_DOWN]) {
      const fixture = mountPanels(document.getElementById('app'), { sites: { ...fixtureSource, state: () => [reading] }, tickMs: 0 });
      fixture.showScreen('sites');
      const root = fixture.root.querySelector('[data-icathos-sites]');
      const actions = ['deploy', 'deploy-web', 'rollback'].map((action) => {
        const button = root.querySelector('[data-action="' + action + '"]');
        button.click();
        return button.disabled;
      });
      fixtureChecks.push({ actions, sheetHidden: root.querySelector('.ics-sheet').hidden });
      fixture.destroy();
    }
    const fixtureIsLive = fixtureSource.live === true;
    const fixtureSends = sends;
    const liveSource = sitesSource({ mode: 'live' });
    const liveIsLive = liveSource.live === true;
    const panels = mountPanels(document.getElementById('app'), { sites: { ...liveSource, state: () => sites }, tickMs: 0 });
    const checks = [];
    try {
      panels.showScreen('sites');
      const root = panels.root.querySelector('[data-icathos-sites]');
      for (const action of ['deploy-web', 'deploy', 'rollback']) {
        if (action === 'rollback') {
          sites = [FIXTURE_GALEXII_DOWN];
          panels.refresh();
          panels.showScreen(null);
          panels.showScreen('sites');
        }
        const before = sends;
        const button = root.querySelector('[data-action="' + action + '"]');
        const enabled = !button.disabled && !button.hidden;
        if (!enabled) throw new Error(action + ' has no enabled channel: ' + button.title);
        button.click();
        const sheet = root.querySelector('.ics-sheet');
        const confirm = sheet.querySelector('[data-sheet="confirm"]');
        const initiallyDisabled = confirm.disabled;
        const type = (field, value) => {
          const input = sheet.querySelector('[data-field="' + field + '"]');
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        type('confirm', 'wrong');
        const wrongDisabled = confirm.disabled;
        type('confirm', action === 'rollback' ? 'galexii' : 'galexii f1c2a3b');
        const migrationRequired = action === 'deploy' ? confirm.disabled : null;
        if (action === 'deploy') {
          type('migrate-confirm', 'migrate galexii database');
          type('password', 'placeholder-not-a-password');
        }
        const ready = !confirm.disabled;
        const sendsBeforeClick = sends - before;
        confirm.click();
        for (let i = 0; i < 200 && root.querySelector('.ics-result').dataset.code !== 'owner-only'; i++) {
          await new Promise((done) => setTimeout(done, 10));
        }
        // A previous result remains visible while the next command runs; wait for its answer too.
        for (let i = 0; i < 200 && button.disabled; i++) await new Promise((done) => setTimeout(done, 10));
        checks.push({ action, enabled, initiallyDisabled, wrongDisabled, migrationRequired, ready, sendsBeforeClick, sent: sends - before, closed: sheet.hidden, code: root.querySelector('.ics-result').dataset.code });
      }
      return { disabledWithoutChannel, unavailableChecks, fixtureIsLive, fixtureSends, fixtureChecks, liveIsLive, checks };
    } finally {
      panels.destroy();
      globalThis.fetch = original;
    }
  })()`);
  assert.deepEqual(seen, { fixtureIsLive: false, fixtureSends: 0, fixtureChecks: [0, 1].map(() => ({ actions: [true, true, true], sheetHidden: true })), liveIsLive: true, disabledWithoutChannel: true, unavailableChecks: ['missing', 'refused', 'error'].map((kind) => ({ kind, deployDisabled: true, rollbackDisabled: true, deployReason: true, rollbackReason: true, message: true, sheetHidden: true })), checks: ['deploy-web', 'deploy', 'rollback'].map((action) => ({ action, enabled: true, initiallyDisabled: true, wrongDisabled: true, migrationRequired: action === 'deploy' ? true : null, ready: true, sendsBeforeClick: 0, sent: 1, closed: true, code: 'owner-only' })) });
  const bodies = [
    { type: 'site.deploy', siteId: 'galexii', scope: 'web', commit: 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4', confirm: 'galexii f1c2a3b' },
    { type: 'site.deploy', siteId: 'galexii', scope: 'all', commit: 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4', confirm: 'galexii f1c2a3b', migrations: { confirm: 'migrate galexii database', password: 'placeholder-not-a-password' } },
    { type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' },
  ];
  assert.deepEqual(requests, bodies.map((body) => ({ url: '/api/icathos/command', init: { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(body) } })));
  assert.deepEqual(posted, bodies.map((body) => ({ url: OFFICE + '/api/icathos/command', headers: { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE, 'x-icathos-desktop-proof': PROOF }, body: JSON.stringify(body) })));
  assert.equal(proofReads, 3, 'only the shell reads its proof, once per confirmed command');
});

test('the page channel cannot turn a disconnected shell into an office forward', async () => {
  const handler = createAppHandler({
    office: null, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async () => { assert.fail('no office GET'); },
    postOffice: async () => { assert.fail('no office POST'); },
    desktopProof: async () => { assert.fail('no proof read'); },
    readFile: async () => { assert.fail('no file read'); },
  });
  const channel = siteChannel(async (url, init) => handler(new Request(APP_ORIGIN + url, init)));
  assert.ok('send' in channel);
  const outcome = await channel.send({ type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' });
  assert.equal(outcome.kind, 'refused');
  assert.equal(outcome.code, 'not-available');
});
