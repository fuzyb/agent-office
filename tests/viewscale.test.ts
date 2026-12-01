// How wide the view is (client/core/viewscale.ts): what decides that name tags, units' shadows and people
// in full aren't drawn in the commander view zoomed out, where each would be a draw call too small to see.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { WIDE_VIEW, viewHalfHeight, wideView } from '../src/client/core/viewscale.js';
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

test('the stand-ins go by the same width as the tags and the shadows', () => {
  assert.equal(FIGURE_WIDE, WIDE_VIEW);
  assert.equal(standIn(true, WIDE_VIEW, 0), true);
  assert.equal(standIn(true, WIDE_VIEW - 1, 0), false);
});
