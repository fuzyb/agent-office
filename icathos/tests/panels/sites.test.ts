// The Sites panel's pure view, and what the panel may import and do (read-only, no commands).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_GALEXII, FIXTURE_GALEXII_DOWN, FIXTURE_GALEXII_UNREAD } from '../../sites/fixture.js';
import { card, clock, DEPLOY_UNAVAILABLE, sitesView } from '../../panels/sites/view.js';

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

test('the panel only reads: no commands, network or process code, and the deploy buttons say why', () => {
  const dir = join(root, 'panels', 'sites');
  const files = [...readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)), join(dir, 'preview', 'main.ts')];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket(', 'child_process', '.innerHTML', 'insertAdjacentHTML', 'icathos.command', 'postMessage', 'sendBeacon', 'eval(']) {
      assert.equal(text.includes(banned), false, `${f} mentions ${banned}`);
    }
    for (const m of text.matchAll(/from '([^']+)'/g)) {
      assert.match(m[1], /^(\.\/[a-z-]+\.js|\.\.\/index\.js|\.\.\/\.\.\/sites\/(status|fixture)\.js|\.\.\/\.\.\/\.\.\/sites\/(status|fixture)\.js|vite|node:path)$/, `${f} imports ${m[1]}`);
    }
  }
  assert.match(DEPLOY_UNAVAILABLE, /only reads/);
});
