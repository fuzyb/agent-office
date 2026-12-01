// The fixed camera reproduces the mockup's projection P(i, j, z) exactly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { createCamera } from '../../scene/camera.js';
import { ARTBOARD, artboardToViewport, frustumFor, heightToWorld, project, toWorld } from '../../scene/iso.js';

/** A world point through the real Three.js camera, to viewport pixels. */
function through(cam: THREE.Camera, width: number, height: number, i: number, j: number, z: number): [number, number] {
  const v = new THREE.Vector3(...toWorld(i, j, z)).project(cam);
  return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
}

const SAMPLES: [number, number, number][] = [
  [0, 0, 0],
  [12, 12, 0],
  [5.75, 5.75, 190], // the obelisk's tip
  [3.5, 1.2, 140], // the tallest pillar's top
  [6.2, 10.2, 128], // the arch's lintel
  [3.5, 5.9, 36], // a unit's hood
];

test("the mockup's projection: P(i, j, z) = [720 + (i - j) * 34, 250 + (i + j) * 17 - z]", () => {
  assert.deepEqual(project(0, 0, 0), [720, 250]);
  assert.deepEqual(project(1, 0, 0), [754, 267]);
  assert.deepEqual(project(0, 1, 0), [686, 267]);
  assert.deepEqual(project(2, 3, 40), [686, 335 - 40]);
});

test('on the 1440 x 900 artboard, the camera puts every point exactly where the mockup draws it', () => {
  const cam = createCamera(ARTBOARD.width, ARTBOARD.height);
  for (const [i, j, z] of SAMPLES) {
    const [x, y] = through(cam, ARTBOARD.width, ARTBOARD.height, i, j, z);
    const [mx, my] = project(i, j, z);
    assert.ok(Math.abs(x - mx) < 0.01 && Math.abs(y - my) < 0.01, `P(${i}, ${j}, ${z}): camera ${x.toFixed(3)},${y.toFixed(3)} vs mockup ${mx},${my}`);
  }
});

for (const [w, h] of [
  [1920, 1080],
  [1366, 768],
  [1280, 1024],
]) {
  test(`at ${w} x ${h} the artboard is scaled to cover the viewport and stays centred, like the mockup's SVG`, () => {
    const cam = createCamera(w, h);
    for (const [i, j, z] of SAMPLES) {
      const [x, y] = through(cam, w, h, i, j, z);
      const [ex, ey] = artboardToViewport(...project(i, j, z), w, h);
      assert.ok(Math.abs(x - ex) < 0.01 && Math.abs(y - ey) < 0.01, `P(${i}, ${j}, ${z}) at ${w}x${h}`);
    }
  });
}

test('the frustum covers the viewport (slice), never letterboxes', () => {
  assert.equal(frustumFor(1920, 1080).scale, 1920 / 1440);
  assert.equal(frustumFor(1366, 768).scale, 1366 / 1440);
  assert.equal(frustumFor(1000, 1000).scale, 1000 / 900);
});

test("a height in the mockup's pixels becomes world units that project back to the same pixels", () => {
  const cam = createCamera(ARTBOARD.width, ARTBOARD.height);
  const [, y0] = through(cam, 1440, 900, 4, 4, 0);
  const [, y1] = through(cam, 1440, 900, 4, 4, 100);
  assert.ok(Math.abs(y0 - y1 - 100) < 0.01);
  assert.ok(heightToWorld(100) > 2 && heightToWorld(100) < 2.5);
});

test('the camera is fixed: orthographic, with no controls attached', () => {
  const cam = createCamera(1440, 900);
  assert.ok(cam instanceof THREE.OrthographicCamera);
  const before = cam.matrixWorld.clone();
  createCamera(1920, 1080); // another viewport makes another frustum, not another angle
  assert.deepEqual(cam.matrixWorld.elements, before.elements);
});
