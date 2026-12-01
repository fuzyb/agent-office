import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { LaptopBatch } from '../src/client/features/workers/laptop-batch.js';

// Every laptop's body drawn together (features/workers/laptop-batch.ts): a few instanced meshes for all of
// them, each part following its own laptop's base or lid, and only the laptops in the scene and shown.

/** A laptop as the batch sees it: a root on a desk, and a lid on its hinge. */
function laptop(scene: THREE.Object3D, x: number) {
  const desk = new THREE.Group();
  desk.position.set(x, 0.8, 0);
  const root = new THREE.Group();
  const lid = new THREE.Group();
  lid.position.set(0, 0.035, -0.24);
  root.add(lid);
  desk.add(root);
  scene.add(desk);
  return { desk, root, lid };
}

const where = (mesh: THREE.InstancedMesh, i: number) => {
  const m = new THREE.Matrix4();
  mesh.getMatrixAt(i, m);
  return new THREE.Vector3().setFromMatrixPosition(m);
};

test('twenty laptops are five instanced meshes, two of them casting shadows, none outlined', () => {
  const scene = new THREE.Scene();
  const batch = new LaptopBatch(scene);
  scene.add(batch.group);
  for (let i = 0; i < 20; i++) batch.add(laptop(scene, i * 2));
  batch.sync();
  const meshes = batch.group.children as THREE.InstancedMesh[];
  assert.equal(meshes.length, 5);
  assert.ok(meshes.every((m) => m.isInstancedMesh && m.count === 20));
  assert.equal(meshes.filter((m) => m.castShadow).length, 2, 'the base and the lid');
  assert.ok(meshes.every((m) => m.userData.outlineParameters?.visible === false));
});

test('each part follows its own laptop: the base parts its root, the lid parts its lid as it opens', () => {
  const scene = new THREE.Scene();
  const batch = new LaptopBatch(scene);
  scene.add(batch.group);
  const a = laptop(scene, 0);
  const b = laptop(scene, 5);
  batch.add(a);
  batch.add(b);
  batch.sync();
  const [base, , , lidShell] = batch.group.children as THREE.InstancedMesh[];
  assert.ok(Math.abs(where(base, 1).x - 5) < 1e-6, 'the second laptop’s base is on the second desk');
  const shut = where(lidShell, 0).clone();
  // Open the lid: its parts swing with it.
  a.lid.rotation.x = Math.PI / 2;
  batch.sync();
  assert.ok(where(lidShell, 0).distanceTo(shut) > 0.1, 'the lid’s shell moved with the lid');
  // Shrinking away (sent home): the parts shrink too.
  a.root.scale.setScalar(0.001);
  batch.sync();
  const m = new THREE.Matrix4();
  base.getMatrixAt(0, m);
  assert.ok(new THREE.Vector3().setFromMatrixScale(m).x < 0.01);
});

test('a laptop hidden, taken off its desk or put away isn’t drawn', () => {
  const scene = new THREE.Scene();
  const batch = new LaptopBatch(scene);
  scene.add(batch.group);
  const ls = [0, 1, 2, 3].map((i) => laptop(scene, i));
  for (const l of ls) batch.add(l);
  batch.sync();
  const [base] = batch.group.children as THREE.InstancedMesh[];
  assert.equal(base.count, 4);
  ls[0].desk.visible = false;
  ls[1].root.removeFromParent();
  batch.remove(ls[2]);
  batch.sync();
  assert.equal(base.count, 1);
  assert.equal(batch.size, 3);
  // The one left is the fourth, on the fourth desk.
  assert.ok(Math.abs(where(base, 0).x - 3) < 1e-6);
});

test('the workers’ views draw laptops through one batch, and name tags only near where you look (not in a wide view) or waiting on you', () => {
  const views = readFileSync(path.join(import.meta.dirname, '../src/client/features/workers/views.ts'), 'utf8');
  assert.ok(views.includes("new Laptop(world.device, world.device === 'laptop' ? laptopBatch : undefined)"));
  assert.ok(views.includes('laptopBatch.sync();'));
  assert.ok(views.includes('const wide = wideView(ctx);'));
  assert.ok(views.includes('const labelCut = wide ? 0 : nearCut(labelDistances, LABEL_NEAR, LABEL_MAX, labelScratch);'));
  assert.ok(views.includes("v.status === 'needs_input' || Math.hypot(workerPos.x - camPos.x, workerPos.z - camPos.z) < labelCut"));
});
