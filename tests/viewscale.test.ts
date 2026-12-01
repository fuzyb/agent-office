// How wide the view is (client/core/viewscale.ts): what decides that name tags, units' shadows and people
// in full aren't drawn in the commander view zoomed out, where each would be a draw call too small to see.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { WIDE_VIEW, nearCut, viewHalfHeight, wideView } from '../src/client/core/viewscale.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FIGURE_WIDE, standIn } from '../src/client/features/figures/index.js';

/** A ctx whose view draws through `eye` (or your own camera, when it's null). */
function ctx(eye: THREE.Camera | null) {
  const camera = new THREE.PerspectiveCamera();
  return { camera, view: { camera: (yours: THREE.Camera) => eye ?? yours } } as unknown as Parameters<typeof viewHalfHeight>[0];
}

test('through your own eyes the view is never wide', () => {
  assert.equal(viewHalfHeight(ctx(null)), 0);
  assert.equal(wideView(ctx(null)), false);
  // Another perspective camera isn't measured either.
  assert.equal(viewHalfHeight(ctx(new THREE.PerspectiveCamera())), 0);
});

test("an orthographic view (the commander view's) is as wide as half its height, zoom and all", () => {
  const ortho = new THREE.OrthographicCamera(-80, 80, 53.4, -53.4, 1, 360);
  assert.equal(viewHalfHeight(ctx(ortho)), 53.4);
  assert.equal(wideView(ctx(ortho)), true, 'the whole map in frame: wide');
  ortho.zoom = 4;
  assert.equal(viewHalfHeight(ctx(ortho)), 53.4 / 4);
  assert.equal(wideView(ctx(ortho)), false, 'zoomed in on a few desks: tags, shadows and people in full again');
  ortho.zoom = 53.4 / WIDE_VIEW;
  assert.equal(wideView(ctx(ortho)), true, 'exactly WIDE_VIEW is wide');
});

test('near is the radius, pulled in to the nearest few when desks are packed close', () => {
  const near = (ds: number[], cut: number) => ds.filter((d) => d < cut).length;
  // Few within the radius: the radius itself.
  assert.equal(nearCut([1, 3, 20, 30], 14, 8), 14);
  // Icathos's packed desks: 12 inside 14 m, kept to the nearest 8.
  const packed = [0.5, 1, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 15, 22];
  const cut = nearCut(packed, 14, 8);
  assert.equal(cut, 7);
  assert.equal(near(packed, cut), 8);
  // An exact tie at the edge leaves fewer, never more.
  assert.ok(near([1, 2, 2, 2], nearCut([1, 2, 2, 2], 14, 2)) <= 2);
  // A cap of 0: nothing is near.
  assert.equal(near([1, 2], nearCut([1, 2], 14, 0)), 0);
  // The scratch array is reused, and the distances left as they were.
  const scratch: number[] = [99];
  const ds = [5, 1, 3];
  nearCut(ds, 14, 1, scratch);
  assert.deepEqual(ds, [5, 1, 3]);
});

test('tags and unit shadows use the cut; units cast none in a wide view or with Icathos lite', () => {
  const src = (f: string) => readFileSync(path.join(import.meta.dirname, '../src/client/features', f), 'utf8');
  const views = src('workers/views.ts');
  assert.ok(views.includes('nearCut(labelDistances, LABEL_NEAR, LABEL_MAX, labelScratch)'));
  assert.ok(views.includes("v.status === 'needs_input' || Math.hypot(workerPos.x - camPos.x, workerPos.z - camPos.z) < labelCut"));
  const units = src('units/index.ts');
  assert.ok(units.includes("look === 'units' && !wide && !icathosLiteNow()"));
  assert.ok(units.includes('nearCut(shadedAt, SHADOW_NEAR, SHADOW_MAX, shadowScratch)'));
});

test('the stand-ins go by the same width as the tags and the shadows', () => {
  assert.equal(FIGURE_WIDE, WIDE_VIEW);
  assert.equal(standIn(true, WIDE_VIEW, 0), true);
  assert.equal(standIn(true, WIDE_VIEW - 1, 0), false);
});
