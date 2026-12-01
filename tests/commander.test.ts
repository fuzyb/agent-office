import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CommanderRig, DISTANCE, ELEVATION, REACH, SIZE, yawOf } from '../src/client/features/commander/rig.js';
import { deskNamed, focusOf, nearestTo, pick } from '../src/client/features/commander/select.js';
import { View } from '../src/client/core/registry.js';
import type { Interactable } from '../src/client/world/types.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The commander view (features/commander): its camera's numbers, and what a click in it selects.

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('the camera looks down at 30°, from a corner, so a floor tile is drawn twice as wide as it is tall', () => {
  const rig = new CommanderRig();
  rig.lookAt({ x: 3, y: 0, z: -2 }, true);
  const p = rig.pose(16 / 9);
  const dx = p.position.x - p.target.x;
  const dy = p.position.y - p.target.y;
  const dz = p.position.z - p.target.z;
  near(Math.hypot(dx, dy, dz), DISTANCE);
  near(Math.atan2(dy, Math.hypot(dx, dz)), ELEVATION);
  near(Math.atan2(dx, dz), Math.PI / 4);
  near(p.halfHeight, SIZE.start);
  near(p.halfWidth, SIZE.start * (16 / 9));

  // A 1 m tile, drawn through a real orthographic camera at that pose: its corners across the screen
  // are twice as far apart as its corners up the screen.
  const cam = new THREE.OrthographicCamera(-p.halfWidth, p.halfWidth, p.halfHeight, -p.halfHeight, 1, DISTANCE * 3);
  cam.position.set(p.position.x, p.position.y, p.position.z);
  cam.lookAt(p.target.x, p.target.y, p.target.z);
  cam.updateMatrixWorld();
  const screen = (x: number, z: number) => new THREE.Vector3(x, 0, z).project(cam);
  const [a, b, c, d] = [screen(3, -2), screen(4, -2), screen(4, -1), screen(3, -1)];
  const wide = Math.abs(b.x - d.x) * p.halfWidth;
  const tall = Math.abs(a.y - c.y) * p.halfHeight;
  near(wide / tall, 2, 1e-9);
});

test('Q and E turn it a quarter at a time, easing the short way, or snapping', () => {
  const rig = new CommanderRig();
  rig.rotate(1);
  assert.equal(rig.step, 1);
  rig.update(1 / 60, false);
  const p1 = rig.pose(1);
  // Partway round after one frame…
  const yaw1 = Math.atan2(p1.position.x - p1.target.x, p1.position.z - p1.target.z);
  assert.ok(yaw1 > Math.PI / 4 && yaw1 < yawOf(1), `${yaw1}`);
  // …and all the way round once snapped.
  rig.snap();
  const p2 = rig.pose(1);
  near(Math.atan2(p2.position.x - p2.target.x, p2.position.z - p2.target.z), yawOf(1));
  assert.equal(rig.moving, false);
  rig.rotate(-1);
  rig.rotate(-1);
  rig.snap();
  const p3 = rig.pose(1);
  near(Math.atan2(p3.position.x - p3.target.x, p3.position.z - p3.target.z), yawOf(-1));
});

test('panning W moves the view up the screen, away from the camera, whichever corner it looks from', () => {
  for (const step of [0, 1, 2, 3]) {
    const rig = new CommanderRig();
    for (let i = 0; i < step; i++) rig.rotate(1);
    rig.snap();
    const before = rig.pose(1);
    rig.pan(0, 1, 0.5);
    rig.snap();
    const after = rig.pose(1);
    const moved = { x: after.target.x - before.target.x, z: after.target.z - before.target.z };
    // Away from the camera is the opposite of where it stands.
    const back = { x: before.position.x - before.target.x, z: before.position.z - before.target.z };
    assert.ok(moved.x * back.x + moved.z * back.z < 0, `step ${step}: moved toward the camera`);
    // D is across the screen: square to it.
    const r = new CommanderRig();
    for (let i = 0; i < step; i++) r.rotate(1);
    r.snap();
    r.pan(1, 0, 0.5);
    const t = r.target;
    near(t.x * back.x + t.z * back.z, 0, 1e-9);
  }
});

test('it pans faster zoomed out, never past the edge of the map, and zooms only so far', () => {
  const close = new CommanderRig();
  close.zoom(0.5);
  close.pan(1, 0, 1);
  const far = new CommanderRig();
  far.zoom(2);
  far.pan(1, 0, 1);
  const d = (r: CommanderRig) => Math.hypot(r.target.x, r.target.z);
  near(d(far) / d(close), 4);
  const rig = new CommanderRig();
  rig.move(10_000, -10_000);
  assert.equal(rig.target.x, REACH);
  assert.equal(rig.target.z, -REACH);
  rig.zoom(1000);
  assert.equal(rig.size, SIZE.max);
  rig.zoom(1e-6);
  assert.equal(rig.size, SIZE.min);
});

test('zooming toward a point of the floor keeps it under the mouse', () => {
  const rig = new CommanderRig();
  rig.lookAt({ x: 5, y: 0, z: 5 }, true);
  const aspect = 1.5;
  const o = rig.groundOffset(0.6, -0.3, aspect);
  const spot = { x: 5 + o.x, z: 5 + o.z };
  rig.zoom(0.5, o);
  rig.snap();
  const o2 = rig.groundOffset(0.6, -0.3, aspect);
  const t = rig.target;
  near(t.x + o2.x, spot.x, 1e-9);
  near(t.z + o2.z, spot.z, 1e-9);
});

test('the point of the floor under the middle of the screen is the target, and under an edge is on the floor there', () => {
  const rig = new CommanderRig();
  rig.lookAt({ x: 2, y: 1, z: -4 }, true);
  const aspect = 4 / 3;
  const zero = rig.groundOffset(0, 0, aspect);
  near(zero.x, 0);
  near(zero.z, 0);
  // Through a real camera: the ray under the screen point lands where groundOffset says.
  const p = rig.pose(aspect);
  const cam = new THREE.OrthographicCamera(-p.halfWidth, p.halfWidth, p.halfHeight, -p.halfHeight, 1, DISTANCE * 3);
  cam.position.set(p.position.x, p.position.y, p.position.z);
  cam.lookAt(p.target.x, p.target.y, p.target.z);
  cam.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(0.7, -0.4), cam);
  const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -1), new THREE.Vector3())!;
  const o = rig.groundOffset(0.7, -0.4, aspect);
  near(hit.x, 2 + o.x, 1e-6);
  near(hit.z, -4 + o.z, 1e-6);
});

// ---- What a click selects --------------------------------------------------------------------------

const desk = (deskId: string, x: number, z: number, extra: Partial<Interactable> = {}): Interactable => ({ kind: 'desk', deskId, x, z, radius: 1.6, ...extra });

test('a click that lands by a desk selects it, before anything else as near, and only on its own level', () => {
  const lists = [[desk('d1', 0, 0), desk('d2', 3, 0), { kind: 'coffee', x: 0.5, z: 0, radius: 1.5 } as Interactable]];
  assert.equal(nearestTo(lists, { x: 0.4, y: 0.8, z: 0 })?.deskId, 'd1');
  assert.equal(nearestTo(lists, { x: 2.6, y: 0, z: 0.3 })?.deskId, 'd2');
  // Nothing within reach.
  assert.equal(nearestTo(lists, { x: 10, y: 0, z: 10 }), null);
  // Up on the loft, a desk downstairs isn't what you clicked.
  assert.equal(nearestTo(lists, { x: 0, y: 4, z: 0 }), null);
  // A desk put away is never picked.
  assert.equal(nearestTo([[desk('d1', 0, 0, { off: true })]], { x: 0, y: 0, z: 0 }), null);
  assert.equal(deskNamed(lists, 'd2')?.x, 3);
  assert.equal(deskNamed(lists, 'nope'), null);
});

test('a click on a worker selects it with its desk, and nothing above the cut is clicked', () => {
  const scene = new THREE.Scene();
  const box = (y: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    m.position.set(0, y, 0);
    return m;
  };
  // A roof high over the floor, and a worker on the floor under it.
  const roof = box(8);
  const unit = new THREE.Group();
  unit.add(box(0.5));
  const floor = new THREE.Group();
  floor.add(roof);
  scene.add(floor, unit);
  scene.updateMatrixWorld(true);
  const lists = [[desk('d1', 0.3, 0)]];
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 50, 0), new THREE.Vector3(0, -1, 0));
  const world = { units: () => [{ root: unit, deskId: 'd1', name: 'Ada' }], pickables: () => [floor], usable: () => lists };
  // Under the cut, the roof's left out and the worker's what's clicked.
  const sel = pick(ray, world, 2.6);
  assert.equal(sel?.unit, unit);
  assert.equal(sel?.name, 'Ada');
  assert.equal(sel?.it?.deskId, 'd1');
  // With no cut, the roof's in the way, and there's nothing to use up there.
  assert.equal(pick(ray, world, Infinity), null);
  // A worker that's hidden isn't clicked either.
  unit.visible = false;
  assert.equal(pick(ray, world, 2.6), null);
});

test('the frame is drawn through the first view effect that has a camera of its own, else yours', () => {
  const view = new View<never, string>();
  assert.equal(view.camera('yours'), 'yours');
  let on = false;
  view.add({ camera: () => (on ? 'commander' : null) });
  view.add({ camera: () => 'later' });
  assert.equal(view.camera('yours'), 'later');
  on = true;
  assert.equal(view.camera('yours'), 'commander');
});

// ---- Which screens count as near, in the commander view -----------------------------------------------

test('what counts as near is your camera, unless a view effect is looking somewhere else', () => {
  const view = new View<never, never, string>();
  assert.equal(view.focus('camera'), 'camera');
  let on = false;
  view.add({ focus: () => (on ? 'commander' : null) });
  assert.equal(view.focus('camera'), 'camera');
  on = true;
  assert.equal(view.focus('camera'), 'commander');
});

test('the commander view looks at the worker selected, else the desk selected, else the middle of the view', () => {
  const lookAt = { x: 10, y: 0, z: -4 };
  const spots: Record<string, [number, number, number]> = { 'desk-3': [2, 0, 5] };
  const deskSpot = (id: string, out: THREE.Vector3) => (spots[id] ? (out.set(...spots[id]), true) : false);
  const out = new THREE.Vector3();
  // Nothing selected: the middle of the view.
  assert.deepEqual(focusOf(null, deskSpot, lookAt, out).toArray(), [10, 0, -4]);
  // A desk: where the map has it standing, or where its interactable says if the map hasn't.
  assert.deepEqual(focusOf({ it: { kind: 'desk', deskId: 'desk-3', x: 9, z: 9, radius: 1 }, unit: null }, deskSpot, lookAt, out).toArray(), [2, 0, 5]);
  assert.deepEqual(focusOf({ it: { kind: 'desk', deskId: 'desk-9', x: 7, z: 1, radius: 1, y: 3 }, unit: null }, deskSpot, lookAt, out).toArray(), [7, 3, 1]);
  // A worker: wherever it is now (walking in, say), not its desk.
  const unit = new THREE.Group();
  unit.position.set(-3, 0, 8);
  unit.updateMatrixWorld(true);
  assert.deepEqual(focusOf({ it: { kind: 'desk', deskId: 'desk-3', x: 9, z: 9, radius: 1 }, unit, name: 'Ada' }, deskSpot, lookAt, out).toArray(), [-3, 0, 8]);
});

test('the laptops measure near from where you are looking (ctx.view.focus), not always from the walking camera', () => {
  const views = readFileSync(path.join(import.meta.dirname, '../src/client/features/workers/views.ts'), 'utf8');
  assert.ok(views.includes('const camPos = ctx.view.focus(camera.position);'), 'views.ts takes camPos from ctx.view.focus');
  // And the laptops' distance comes from it.
  assert.ok(views.includes('desk.x - camPos.x, desk.z - camPos.z'), "the laptops' distance is from camPos");
  const commander = readFileSync(path.join(import.meta.dirname, '../src/client/features/commander/index.ts'), 'utf8');
  assert.ok(commander.includes('focus: () => (on ? focus : null)'), 'the commander view says where it is looking');
});
