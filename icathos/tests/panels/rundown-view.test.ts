// Stage 3 rundown: the panel puts fuzyb/agent-office#40's composed briefing into words and adds
// nothing; and its temporary mirror of `Rundown` is minimal, read-only, marked and logic-free.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deepFreeze } from '../../panels/freeze.js';
import { RUNDOWN_FIXTURE } from '../../panels/rundown-fixture.js';
import type { Rundown } from '../../panels/rundown-shim.js';
import { defaultKind, rundownView } from '../../panels/rundown-view.js';

const R = deepFreeze(structuredClone(RUNDOWN_FIXTURE));
const TZ = 'America/New_York';
const at = (s: string) => Date.parse(s);
const morning = (p: Partial<Rundown>): Rundown => deepFreeze({ ...structuredClone(R.morning), ...structuredClone(p) });

test('the morning rundown in words: counts, window, needs you, progress, shipped, usage left, unknowns', () => {
  const v = rundownView(R.morning);
  assert.equal(v.title, 'Morning rundown');
  assert.equal(v.sub, 'From the feeds · 12:30 PM · since Mon 6:00 PM');
  assert.deepEqual(v.counts, { shipped: 2, inProgress: 5, blocked: 0, needsYou: 1 });
  assert.deepEqual(v.needsYou, ['Codex Chief: Needs your OK on a package']);
  assert.deepEqual(v.inProgress[1], { id: 'fx-t2', title: 'World scene: citadel tiles and ruins', owner: 'Builder 2', steps: '3 of 5 steps · Lighting', pct: 60 });
  assert.deepEqual(v.shipped, ['PR #101 (example/fixture): Units walk to their stations · ≈10:10 PM', 'PR #102 (example/fixture): Task board columns from live states · ≈8:40 AM']);
  assert.deepEqual(v.usage, ['Claude session: 66% left · resets 3:10 PM', 'Claude weekly: 84% left · resets Fri 10:00 AM', 'Codex session: unknown', 'Codex weekly: unknown']);
  assert.deepEqual(v.unknowns, R.morning.unknowns);
});

test('the evening wrap-up runs from local midnight', () => {
  const v = rundownView(R.evening);
  assert.equal(v.title, 'Evening wrap-up');
  assert.equal(v.sub, 'From the feeds · 12:30 PM · since Tue 12:00 AM');
  assert.equal(v.counts.shipped, 1);
});

test('unknowns stay unknown: no progress is never 0%, no reading is never 100% left, a bad time says so', () => {
  const v = rundownView(
    morning({
      inProgress: [{ taskId: 'x', title: 'Untracked', ownerName: null, progress: null }, { taskId: 'y', title: 'Zero planned', ownerName: 'A', progress: { done: 0, planned: 0, label: null } }],
      usage: [
        { provider: 'codex', window: 'session', status: 'reset', leftPct: 100, resetsAt: null },
        { provider: 'claude', window: 'weekly', status: 'stale', leftPct: 70, resetsAt: null },
      ],
      shipped: [{ title: 'Odd', repo: null, number: null, at: 'never', atApproximate: false }],
      needsYou: [{ name: 'Codex Chief', text: null }],
    }),
  );
  assert.deepEqual(v.inProgress.map((t) => [t.owner, t.steps, t.pct]), [['No owner', 'No progress reported', null], ['A', 'No progress reported', null]]);
  assert.deepEqual(v.usage, ['Codex session: unknown', 'Claude weekly: 70% left (stale reading)']);
  assert.deepEqual(v.shipped, ['Odd · time unknown']);
  assert.deepEqual(v.needsYou, ["Codex Chief: what it needs wasn't reported"]);
});

test('the briefing opens on the morning rundown until 3 PM in the owner\'s zone, then the evening wrap-up', () => {
  assert.equal(defaultKind(at('2026-12-01T17:30:00.000Z'), TZ), 'morning'); // 12:30 PM
  assert.equal(defaultKind(at('2026-12-01T19:59:00.000Z'), TZ), 'morning'); // 2:59 PM
  assert.equal(defaultKind(at('2026-12-01T20:00:00.000Z'), TZ), 'evening'); // 3:00 PM
  assert.equal(defaultKind(at('2026-12-02T04:59:00.000Z'), TZ), 'evening'); // 11:59 PM
});

test('the view never writes to the rundown', () => {
  const before = JSON.stringify(R);
  rundownView(R.morning);
  rundownView(R.evening);
  assert.equal(JSON.stringify(R), before);
});

// ── The temporary mirror of fuzyb/agent-office#40's Rundown ──────────────────

const panels = path.resolve(import.meta.dirname, '../../panels');
const shim = readFileSync(path.join(panels, 'rundown-shim.ts'), 'utf8').replace(/\r\n/g, '\n');
const code = shim.replace(/\/\/.*$/gm, '');

test('the rundown mirror is marked TEMPORARY, names fuzyb/agent-office#40 and its head, and holds no logic or values', () => {
  assert.equal(shim.split('\n')[0], '// TEMPORARY read-only mirror of icathos/api/rundown.ts (fuzyb/agent-office#40) at c9478ef; deleted when it merges.');
  assert.match(shim, /c9478ef1f9832ca2bd247cd4e038d997cbd60cb4/);
  assert.doesNotMatch(code, /\bfunction\b|=>|\bclass\b|\b(const|let|var|enum)\s/);
  const fields = [...code.matchAll(/^\s+(readonly\s+)?(\w+)\??:\s/gm)];
  assert.ok(fields.length >= 25, 'found the fields');
  assert.deepEqual(fields.filter((m) => !m[1]).map((m) => m[2]), [], 'every field is readonly');
});

test('the rundown mirror is minimal: every field it declares is read by the panels', () => {
  const declared = [...new Set([...code.matchAll(/readonly (\w+)\??:/g)].map((m) => m[1]))];
  const others = readdirSync(panels)
    .filter((f) => f.endsWith('.ts') && !['rundown-shim.ts', 'rundown-fixture.ts'].includes(f))
    .map((f) => readFileSync(path.join(panels, f), 'utf8'))
    .join('\n');
  assert.deepEqual(declared.filter((f) => !new RegExp(`\\.${f}\\b|\\b${f}:`).test(others)), []);
});

test('only the preview and the tests read the temporary rundown fixture', () => {
  const users = readdirSync(panels, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && f !== 'rundown-fixture.ts')
    .filter((f) => /rundown-fixture\.js/.test(readFileSync(path.join(panels, f), 'utf8')));
  assert.deepEqual(users.map((f) => f.replace(/\\/g, '/')), ['preview/main.ts']);
});
