// Stage 3 media (handoff item 6) and progress (item 5): which files a unit's card shows, that nothing
// is ever loaded from outside the app's origin, the viewer's zoom steps, the definition-of-done wording
// and the districts' progress items; and the temporary mirror of MediaRef is minimal, read-only,
// marked and logic-free.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { deepFreeze } from '../../panels/freeze.js';
import { MEDIA_FIXTURE } from '../../panels/media-fixture.js';
import type { MediaRef } from '../../panels/media-shim.js';
import { mediaFor, nextZoom, servedUrl, ZOOM_STEPS } from '../../panels/media-view.js';
import { districtRows, unitView } from '../../panels/side-view.js';

const TZ = 'America/New_York';
const M = deepFreeze(structuredClone(MEDIA_FIXTURE));
const S = FIXTURE_SNAPSHOT;

test("a unit's media: on its task or made by it, oldest first, with role, kind and time", () => {
  assert.deepEqual(mediaFor(M, 'fx-builder', 'fx-t2', TZ).map((m) => [m.id, m.caption, m.url]), [
    ['fx-media-1', 'Before · screenshot · 11:00 AM', null],
    ['fx-media-2', 'After · screenshot · 12:20 PM', null],
  ]);
  assert.deepEqual(mediaFor(M, 'fx-designer', 'fx-t5', TZ).map((m) => [m.id, m.kind, m.caption]), [['fx-media-3', 'video', 'Evidence · recording · 11:52 AM']]);
  // Another unit now on Builder 2's task sees its media; a unit with neither sees none.
  assert.deepEqual(mediaFor(M, 'someone-else', 'fx-t2', TZ).map((m) => m.id), ['fx-media-1', 'fx-media-2']);
  assert.deepEqual(mediaFor(M, 'fx-chief', 'fx-t1', TZ), []);
});

test('nothing is loaded from outside the app: only a same-origin /api/icathos/media/<id> path is served', () => {
  assert.equal(servedUrl('/api/icathos/media/fx-shot_1'), '/api/icathos/media/fx-shot_1');
  for (const bad of [null, 'https://example.com/x.png', '//example.com/api/icathos/media/x', '/api/icathos/media/../../secret', '/api/icathos/media/', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '/api/icathos/media/a b', `/api/icathos/media/${'x'.repeat(65)}`]) {
    assert.equal(servedUrl(bad), null, String(bad));
  }
  const odd: MediaRef = { ...M[0], id: 'x', url: 'https://example.com/x.png' };
  assert.equal(mediaFor([odd], 'fx-builder', null, TZ)[0].url, null);
});

test('zoom steps: up and down from a step or from a fit value between steps, within the range', () => {
  assert.deepEqual([nextZoom(1, 1), nextZoom(1, -1), nextZoom(0.62, 1), nextZoom(0.62, -1)], [1.5, 0.75, 0.75, 0.5]);
  assert.equal(nextZoom(ZOOM_STEPS[ZOOM_STEPS.length - 1], 1), 4);
  assert.equal(nextZoom(ZOOM_STEPS[0], -1), 0.25);
});

test("a definition-of-done checklist reads as items ticked; other progress keeps its steps; none is never 0%", () => {
  const t = S.tasks.find((x) => x.id === 'fx-t2')!;
  const dod = deepFreeze({ ...structuredClone(S), tasks: S.tasks.map((x) => (x.id === t.id ? { ...structuredClone(x), progress: { done: 4, planned: 6, label: 'Definition of done' } } : structuredClone(x))) });
  assert.deepEqual([unitView(dod, 'fx-builder', 0, TZ)!.task.steps, unitView(dod, 'fx-builder', 0, TZ)!.task.pct], ['4 of 6 definition-of-done items ticked', 67]);
  assert.equal(unitView(S, 'fx-builder', 0, TZ)!.task.steps, '3 of 5 steps done · Lighting');
});

test("each district's progress items: task progress summed over its tasks that report any; none reporting is no bar", () => {
  const rows = districtRows(S);
  assert.deepEqual(rows.map((r) => [r.id, r.items]), [
    ['icathos', { value: '14 / 22', pct: 64, note: '5 of 5 tasks report progress' }],
    ['galexii', null],
  ]);
});

// ── The temporary mirror of fuzyb/agent-office#40's MediaRef ─────────────────

const panels = path.resolve(import.meta.dirname, '../../panels');
const shim = readFileSync(path.join(panels, 'media-shim.ts'), 'utf8').replace(/\r\n/g, '\n');
const code = shim.replace(/\/\/.*$/gm, '');

test('the media mirror is marked TEMPORARY, names fuzyb/agent-office#40 and its head, and holds no logic or values', () => {
  assert.equal(shim.split('\n')[0], '// TEMPORARY read-only mirror of MediaRef in icathos/api/track.ts (fuzyb/agent-office#40) at c9478ef; deleted when it merges.');
  assert.match(shim, /c9478ef1f9832ca2bd247cd4e038d997cbd60cb4/);
  assert.doesNotMatch(code, /\bfunction\b|=>|\bclass\b|\b(const|let|var|enum)\s/);
  const fields = [...code.matchAll(/^\s+(readonly\s+)?(\w+)\??:\s/gm)];
  assert.equal(fields.length, 8, 'the eight fields the panels read');
  assert.deepEqual(fields.filter((m) => !m[1]).map((m) => m[2]), [], 'every field is readonly');
});

test('the media mirror is minimal: every field it declares is read by the panels', () => {
  const declared = [...code.matchAll(/readonly (\w+)\??:/g)].map((m) => m[1]);
  const others = readdirSync(panels)
    .filter((f) => f.endsWith('.ts') && !['media-shim.ts', 'media-fixture.ts'].includes(f))
    .map((f) => readFileSync(path.join(panels, f), 'utf8'))
    .join('\n');
  assert.deepEqual(declared.filter((f) => !new RegExp(`\\.${f}\\b`).test(others)), []);
});

test('only the preview and the tests read the temporary media fixture', () => {
  const users = readdirSync(panels, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && f !== 'media-fixture.ts')
    .filter((f) => /media-fixture\.js/.test(readFileSync(path.join(panels, f), 'utf8')));
  assert.deepEqual(users.map((f) => f.replace(/\\/g, '/')), ['preview/main.ts']);
});
