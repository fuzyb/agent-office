// The Sites panel's pure view, its commands (S4-D3: Deploy, Deploy web only, Roll back), and what the panel may import
// and do: it sends only through the channel it is given, never by itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_GALEXII, FIXTURE_GALEXII_DOWN, FIXTURE_GALEXII_UNREAD } from '../../sites/fixture.js';
import { commandBody, readSiteAnswer, sendSite, type FetchLike } from '../../panels/sites/client.js';
import {
  ACTIONS_WHY, actionsView, card, clock, deployReady, deploySheet, MAIN_UNKNOWN, NO_CHANNEL, NO_WEB_PART, outcomeView, rollbackSheet, sitesView, WAITING_ANSWER,
} from '../../panels/sites/view.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('sitesView: nothing read is "not read yet", never an empty list read as no sites', () => {
  assert.deepEqual(sitesView(null, null), { title: 'Sites · not read yet', cards: [], selected: null, current: null });
  assert.equal(sitesView([], null).title, 'Sites · 0 sites');
  const v = sitesView([FIXTURE_GALEXII], 'nope');
  assert.equal(v.title, 'Sites · 1 site');
  assert.equal(v.selected, 'galexii');
});

test('card: the live version, waiting work, flags and health, in plain words', () => {
  const c = card(FIXTURE_GALEXII);
  assert.equal(c.sub, 'fuzyb/ao-hq-001-lead-capture · main');
  assert.deepEqual(c.healthChip, { text: 'All checks up', tone: 'good' });
  assert.deepEqual(c.waitingChip, { text: '3 commits waiting · 1 migration', tone: 'warn' });
  assert.deepEqual(c.live.map((r) => `${r.label}: ${r.value}`), ['API: commit 9e8d7c6', 'Web app: commit 9e8d7c6', 'Database: migrations through 0044', 'Last recorded: 2026-11-30T21:04:12']);
  assert.match(c.versionNote ?? '', /needs wrangler/);
  assert.deepEqual(c.waiting.map((g) => `${g.label}: ${g.count}`), ['API: 1 commit', 'Web app: 3 commits']);
  assert.deepEqual(c.flags.map((r) => `${r.label}: ${r.value}`), ['Migrations: 1 migration waiting', 'Packages: no change']);
  assert.equal(c.fixture?.startsWith('FIXTURE'), true);
  assert.equal(c.steps.length, 16);
});

test('card: a down check is down, an unknown one is unknown; unknown is never "up to date"', () => {
  const d = card(FIXTURE_GALEXII_DOWN);
  assert.deepEqual(d.healthChip, { text: '1 check down', tone: 'bad' });
  assert.deepEqual(d.waitingChip, { text: 'Up to date', tone: 'good' });
  assert.deepEqual(d.health.map((h) => h.tone), ['good', 'bad', 'good', 'quiet']);
  const u = card(FIXTURE_GALEXII_UNREAD);
  assert.deepEqual(u.healthChip, { text: 'Health unknown', tone: 'quiet' });
  assert.deepEqual(u.waitingChip, { text: 'Waiting: unknown', tone: 'quiet' });
  assert.ok(u.live.every((r) => r.value === 'unknown' && r.note));
  assert.ok(u.waiting.every((g) => g.count === 'Unknown' && g.note));
  // A part that can't be read keeps the whole site from reading "up to date".
  const mixed = { ...FIXTURE_GALEXII_DOWN, parts: [FIXTURE_GALEXII_DOWN.parts[0], { ...FIXTURE_GALEXII_DOWN.parts[1], waiting: { kind: 'unknown' as const, reason: 'x' } }] };
  assert.equal(card(mixed).waitingChip.text, 'Waiting: unknown');
});

test("clock: the owner's time zone, and unknown for a missing time", () => {
  assert.equal(clock('2026-12-01T17:29:00.000Z'), 'Dec 1, 12:29 PM');
  assert.equal(clock('2026-07-01T17:29:00.000Z'), 'Jul 1, 1:29 PM');
  assert.equal(clock(null), 'unknown');
  assert.equal(clock('nope'), 'unknown');
});

test('the panel sends only through the channel it is given: no fetch of its own, no storage, no log; imports its own files and the read model', () => {
  const dir = join(root, 'panels', 'sites');
  const files = [...readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)), join(dir, 'preview', 'main.ts')];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    // A password must never be kept: no storage, no log, no other way out.
    for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket(', 'child_process', '.innerHTML', 'insertAdjacentHTML', 'icathos.command', 'postMessage', 'sendBeacon', 'eval(', 'localStorage', 'sessionStorage', 'indexedDB', 'console.', 'document.cookie']) {
      assert.equal(text.includes(banned), false, `${f} mentions ${banned}`);
    }
    for (const m of text.matchAll(/from '([^']+)'/g)) {
      assert.match(m[1], /^(\.\/[a-z-]+\.js|\.\.\/index\.js|\.\.\/\.\.\/sites\/(status|fixture)\.js|\.\.\/\.\.\/\.\.\/sites\/(status|fixture)\.js|vite|node:path)$/, `${f} imports ${m[1]}`);
    }
  }
  // The password field is masked, not filled in by the browser, and cleared as the sheet sends.
  const sites = readFileSync(join(dir, 'sites.ts'), 'utf8');
  assert.match(sites, /textInput\('password', 'password'\)/);
  assert.match(sites, /autocomplete: 'off'/);
  assert.match(sites, /password\.value = '';\s*\n\s*closeSheet\(\);/);
  assert.doesNotMatch(sites, /answers\.set\([^)]*command/, 'the remembered answer never holds the command');
});

// ── The buttons, the sheets and the answers (S4-D3) ────────────────────────────────────────────────────────────

test('actionsView: off without a channel or while an answer is awaited; Deploy needs a known main; Roll back shows only with a recorded point', () => {
  assert.deepEqual(actionsView(FIXTURE_GALEXII, NO_CHANNEL, false), { deploy: NO_CHANNEL, web: NO_CHANNEL, rollback: { shown: false, disabled: NO_CHANNEL }, why: NO_CHANNEL });
  assert.deepEqual(actionsView(FIXTURE_GALEXII, null, false), { deploy: null, web: null, rollback: { shown: false, disabled: null }, why: ACTIONS_WHY });
  assert.equal(actionsView(FIXTURE_GALEXII, null, true).deploy, WAITING_ANSWER);
  const unread = actionsView(FIXTURE_GALEXII_UNREAD, null, false);
  assert.deepEqual([unread.deploy, unread.web, unread.why], [MAIN_UNKNOWN, MAIN_UNKNOWN, MAIN_UNKNOWN]);
  assert.deepEqual(actionsView(FIXTURE_GALEXII_DOWN, null, false).rollback, { shown: true, disabled: null });
  const noWeb = { ...FIXTURE_GALEXII, parts: FIXTURE_GALEXII.parts.filter((p) => p.id !== 'web') };
  assert.equal(actionsView(noWeb, null, false).web, NO_WEB_PART);
  assert.match(ACTIONS_WHY, /Roll back is only offered, never automatic/);
});

test('the Deploy sheet: the commit going live, the typed line, and with migrations the second line and the password', () => {
  const all = deploySheet(FIXTURE_GALEXII, 'all')!;
  assert.equal(all.commit, 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4');
  assert.deepEqual([all.confirmText, all.migrateText, all.migrations], ['galexii f1c2a3b', 'migrate galexii database', ['0045_sample_payout_months']]);
  assert.deepEqual(all.lines.map((l) => l.label), ['Site', 'What', 'Going live', 'Waiting', 'Migrations']);
  assert.ok(all.notes.some((n) => /no button rolls them back.*kept nowhere/.test(n)));
  assert.ok(all.notes.some((n) => /rollback point is recorded.*nothing rolls back by itself/.test(n)));
  const web = deploySheet(FIXTURE_GALEXII, 'web')!;
  assert.deepEqual(web.migrations, [], 'web only never applies migrations');
  assert.equal(deploySheet(FIXTURE_GALEXII_UNREAD, 'all'), null, 'nothing to name when main is unknown');
  // Ready: the route's own rules (spaces and case aside), and a password of 1 to 200 characters.
  assert.equal(deployReady(web, '  GALEXII   F1C2A3B ', '', 0), true);
  assert.equal(deployReady(web, 'galexii f1c2a3', '', 0), false);
  assert.equal(deployReady(all, 'galexii f1c2a3b', '', 9), false, 'migrations need the second line');
  assert.equal(deployReady(all, 'galexii f1c2a3b', 'migrate galexii database', 0), false, 'and a password');
  assert.equal(deployReady(all, 'galexii f1c2a3b', 'Migrate  Galexii database', 9), true);
  assert.equal(deployReady(all, 'galexii f1c2a3b', 'migrate galexii database', 201), false);
});

test('the Roll back sheet: exactly what the record would restore, the migration that stays, and only offered', () => {
  const v = rollbackSheet(FIXTURE_GALEXII_DOWN)!;
  assert.equal(v.confirmText, 'galexii');
  assert.deepEqual(v.lines.map((l) => `${l.label}: ${l.value}`), [
    'Undoes: the deploy of Dec 1, 12:24 PM',
    'API: back to version 5a6b7c8d (commit f1c2a3b back to 9e8d7c6)',
    'Web app: back to version 9d8c7b6a (commit f1c2a3b back to 9e8d7c6)',
  ]);
  assert.ok(v.notes.includes("Migrations aren't rolled back: the database stays at migration 0045."));
  assert.ok(v.notes.includes('Roll back is only offered: nothing rolls back by itself.'));
  assert.equal(rollbackSheet(FIXTURE_GALEXII), null, 'nothing recorded, nothing offered');
});

test("readSiteAnswer: the route's answers, read honestly; only ok: true is done", () => {
  assert.deepEqual(readSiteAnswer(200, { ok: true, code: 'deployed', message: 'Deployed api and web.', deploy: { rollbackOffered: false } }), { kind: 'done', code: 'deployed', message: 'Deployed api and web.' });
  assert.deepEqual(readSiteAnswer(200, { ok: false, code: 'check-failed', message: 'Deployed, but a live check failed.', deploy: { rollbackOffered: true } }), { kind: 'refused', code: 'check-failed', message: 'Deployed, but a live check failed.', rollbackOffered: true });
  assert.equal((readSiteAnswer(403, { ok: false, code: 'desktop-only', message: 'Desktop only.' }) as { code: string }).code, 'desktop-only');
  assert.deepEqual(readSiteAnswer(400, { error: 'Not an allowed command' }), { kind: 'refused', code: 'http-400', message: 'The office refused the request (HTTP 400: Not an allowed command).', rollbackOffered: false });
  assert.equal((readSiteAnswer(429, null) as { code: string }).code, 'rate-limited');
  assert.equal((readSiteAnswer(200, { ok: false, code: 'Not A Code!', message: 'x' }) as { code: string }).code, 'refused');
  assert.equal((readSiteAnswer(200, 'garbage') as { code: string }).code, 'bad-answer');
  assert.equal((readSiteAnswer(200, { ok: 'true' }) as { kind: string }).kind, 'refused', 'only the boolean true is done');
});

test('the request: same origin, the session, JSON, x-icathos: 1, exactly the route body; migrations only when present; never throws', async () => {
  assert.deepEqual(commandBody({ type: 'site.deploy', siteId: 'galexii', scope: 'web', commit: 'f'.repeat(40), confirm: 'galexii fffffff', migrations: null }), { type: 'site.deploy', siteId: 'galexii', scope: 'web', commit: 'f'.repeat(40), confirm: 'galexii fffffff' });
  assert.deepEqual(commandBody({ type: 'site.deploy', siteId: 'galexii', scope: 'all', commit: 'f'.repeat(40), confirm: 'galexii fffffff', migrations: { confirm: 'migrate galexii database', password: 'p' } }).migrations, { confirm: 'migrate galexii database', password: 'p' });
  assert.deepEqual(commandBody({ type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' }), { type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' });
  const seen: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const ok: FetchLike = async (url, init) => (seen.push({ url, init }), { status: 200, json: async () => ({ ok: true, code: 'deployed', message: 'Done.' }) });
  await sendSite({ type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' }, ok);
  assert.deepEqual([seen[0].url, seen[0].init.method, seen[0].init.credentials, seen[0].init.headers], ['/api/icathos/command', 'POST', 'same-origin', { 'content-type': 'application/json', 'x-icathos': '1' }]);
  const down: FetchLike = async () => { throw new TypeError('Failed to fetch https://office.example/secret?x=1'); };
  const r = await sendSite({ type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' }, down);
  assert.equal(r.kind === 'refused' && r.code, 'network');
  assert.doesNotMatch(r.message, /secret|office\.example/, "the error's text is not echoed");
});

test("outcomeView: the office's words; a refusal says nothing happened, unless Roll back is offered", () => {
  assert.deepEqual(outcomeView('deploy', { kind: 'done', code: 'deployed', message: 'Deployed.' }), { title: 'Deployed', tone: 'good', text: 'Deployed.', note: '' });
  assert.equal(outcomeView('deploy', { kind: 'refused', code: 'check-failed', message: 'Deployed, but a live check failed.', rollbackOffered: true }).note, 'Roll back is offered: it is the button below. Nothing rolled back by itself.');
  assert.deepEqual(outcomeView('deploy', { kind: 'refused', code: 'http-400', message: 'x', rollbackOffered: false }), { title: "The office doesn't take this yet", tone: 'warn', text: 'x', note: 'Nothing was deployed.' });
  assert.equal(outcomeView('rollback', { kind: 'refused', code: 'not-available', message: 'Not built. Nothing was rolled back.', rollbackOffered: false }).note, '', 'the office already said it');
  assert.equal(outcomeView('rollback', { kind: 'refused', code: 'desktop-only', message: 'Desktop only.', rollbackOffered: false }).note, 'Nothing was rolled back.');
});
