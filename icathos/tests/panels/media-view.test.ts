// Stage 3 media (handoff item 6) and progress (item 5): which files a unit's card shows, that nothing
// is ever loaded from outside the app's origin, the viewer's zoom steps, the definition-of-done wording
// and the districts' progress items. Media references are the contract's own (icathos/api/track.ts),
// read from the backend's own track fixture: no mirror and no copied fixture.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { deepFreeze } from '../../panels/freeze.js';
import type { DeepReadonly } from '../../api/own.js';
import { isMediaUrl, type MediaRef } from '../../api/track.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';
import { mediaFor, nextZoom, servedUrl, ZOOM_STEPS } from '../../panels/media-view.js';
import { districtRows, unitView } from '../../panels/side-view.js';

const TZ = 'America/New_York';
const M = createFixtureTrackBackend().trackSnapshot().media;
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
  const odd = deepFreeze({ ...structuredClone(M[0]), id: 'x', url: 'https://example.com/x.png' }) as DeepReadonly<MediaRef>;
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

// ── On the contract: no mirror, and the contract's own URL rule ─────────────

const panels = path.resolve(import.meta.dirname, '../../panels');

test('the temporary media mirror and its copied fixture are gone; the panels use icathos/api/track.ts', () => {
  assert.ok(!existsSync(path.join(panels, 'media-shim.ts')), 'panels/media-shim.ts is deleted');
  assert.ok(!existsSync(path.join(panels, 'media-fixture.ts')), 'panels/media-fixture.ts is deleted');
});

test("servedUrl is exactly the contract's isMediaUrl, minus null", () => {
  for (const u of ['/api/icathos/media/fx-1', 'https://example.com/x.png', '/api/icathos/media/../x', 'data:image/png;base64,AA', '']) {
    assert.equal(servedUrl(u) !== null, isMediaUrl(u), u);
  }
  assert.equal(servedUrl(null), null);
});
