import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { LOOKS, nextLook, parseLook } from '../src/client/features/units/look.js';
import { POSES, Poser, SIT_DROP, poseFor } from '../src/client/features/units/pose.js';

// Icathos worker units (features/units): Sky's worker model against the budgets, which pose each
// worker takes, U going round the looks, and the bone posing itself.

const MODEL = path.join(import.meta.dirname, '../src/client/models/icathos/worker.glb');

/** The .glb's JSON chunk, and the bytes of each of its buffer views. */
function readGlb(file: string) {
  const buf = readFileSync(file);
  assert.equal(buf.toString('ascii', 0, 4), 'glTF');
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const bin = 20 + jsonLen + 8;
  const view = (i: number) => {
    const v = gltf.bufferViews[i];
    return buf.subarray(bin + (v.byteOffset ?? 0), bin + (v.byteOffset ?? 0) + v.byteLength);
  };
  return { gltf, view };
}

test("the worker model keeps to the plan's budgets: under 5k triangles, a 1024 px texture, well under 3 MB", () => {
  const { gltf, view } = readGlb(MODEL);
  let triangles = 0;
  for (const m of gltf.meshes) for (const p of m.primitives) triangles += gltf.accessors[p.indices].count / 3;
  assert.ok(triangles <= 5000, `${triangles} triangles`);
  assert.ok(statSync(MODEL).size < 1_000_000, `${statSync(MODEL).size} bytes`);
  for (const image of gltf.images) {
    const jpeg = view(image.bufferView);
    assert.equal(image.mimeType, 'image/jpeg');
    // The size is in the JPEG's start-of-frame marker.
    let size: number[] | null = null;
    for (let i = 2; i < jpeg.length && !size; ) {
      const marker = jpeg[i + 1];
      if (marker >= 0xc0 && marker <= 0xc3) size = [jpeg.readUInt16BE(i + 7), jpeg.readUInt16BE(i + 5)];
      i += 2 + jpeg.readUInt16BE(i + 2);
    }
    assert.ok(size && Math.max(...size) <= 1024, `texture ${size}`);
  }
  // No tangents: there's no normal map to use them.
  for (const m of gltf.meshes) for (const p of m.primitives) assert.equal(p.attributes.TANGENT, undefined);
});

test('the model has every bone a pose turns, and a walk to arrive and leave with', () => {
  const { gltf } = readGlb(MODEL);
  const joints = new Set<string>(gltf.skins[0].joints.map((j: number) => gltf.nodes[j].name));
  for (const [name, pose] of Object.entries(POSES)) for (const bone of Object.keys(pose.bones)) assert.ok(joints.has(bone), `${name} turns ${bone}, which the model hasn't got`);
  assert.ok(gltf.animations.some((a: { name: string }) => /walk/i.test(a.name)));
  assert.ok(joints.has('Head'), 'the visor glow follows the head');
});

test('a worker sits at a desk and stands at a kiosk, and its pose says what it is doing', () => {
  assert.equal(poseFor('working', false), 'typing');
  assert.equal(poseFor('needs_input', false), 'waiting');
  assert.equal(poseFor('offline', false), 'asleep');
  assert.equal(poseFor('exited', false), 'asleep');
  for (const s of ['idle', 'done', 'starting']) assert.equal(poseFor(s, false), 'seated');
  assert.equal(poseFor('working', true), 'standTyping');
  assert.equal(poseFor('needs_input', true), 'standWaiting');
  assert.equal(poseFor('done', true), 'stand');
  // Sitting drops it onto the seat; standing doesn't.
  for (const name of ['typing', 'waiting', 'asleep', 'seated'] as const) assert.equal(POSES[name].drop, SIT_DROP);
  for (const name of ['stand', 'standTyping', 'standWaiting'] as const) assert.equal(POSES[name].drop, 0);
});

test('U goes round classic, units and lite, and anything unknown reads back as classic', () => {
  assert.deepEqual(LOOKS, ['classic', 'units', 'lite']);
  assert.equal(nextLook('classic'), 'units');
  assert.equal(nextLook('units'), 'lite');
  assert.equal(nextLook('lite'), 'classic');
  assert.equal(parseLook('units'), 'units');
  assert.equal(parseLook(null), 'classic');
  assert.equal(parseLook('neon'), 'classic');
});

/** A hip, a thigh and a shin hanging straight down, under a scaled and turned armature (as glTF exports have). */
function leg() {
  const root = new THREE.Group();
  const armature = new THREE.Group();
  armature.scale.setScalar(0.01);
  armature.quaternion.setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
  root.add(armature);
  const hips = new THREE.Bone();
  hips.name = 'Hips';
  // Undo the armature's turn and scale for the bones' own space, as an exporter does.
  hips.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  hips.scale.setScalar(100);
  const thigh = new THREE.Bone();
  thigh.name = 'LeftUpLeg';
  thigh.position.set(0.1, -0.05, 0);
  const shin = new THREE.Bone();
  shin.name = 'LeftLeg';
  shin.position.set(0, -0.2, 0);
  const foot = new THREE.Bone();
  foot.name = 'LeftFoot';
  foot.position.set(0, -0.2, 0);
  armature.add(hips);
  hips.add(thigh);
  thigh.add(shin);
  shin.add(foot);
  return { root, thigh, shin, foot };
}

test('posing turns bones about the model’s own axes, whatever the armature does to them', () => {
  const { root, thigh, shin, foot } = leg();
  const poser = new Poser(root);
  const out = poser.bones.map(() => new THREE.Quaternion());
  const where = (b: THREE.Object3D) => {
    root.updateMatrixWorld(true);
    return b.getWorldPosition(new THREE.Vector3());
  };
  const knee0 = where(shin);
  const hip = where(thigh);
  // Thigh forward (-90° about X: down becomes +Z), shin back down (+90°, as the thigh is posed).
  poser.solve({ bones: { LeftUpLeg: [-Math.PI / 2, 0, 0], LeftLeg: [Math.PI / 2, 0, 0] }, drop: 0 }, out);
  poser.bones.forEach((b, i) => b.quaternion.copy(out[i]));
  const knee = where(shin);
  const ankle = where(foot);
  assert.ok(knee0.y < hip.y - 0.15, 'at rest the knee hangs below the hip');
  assert.ok(Math.abs(knee.y - hip.y) < 1e-6 && knee.z > hip.z + 0.15, `the thigh points forward: knee ${knee.toArray()}`);
  assert.ok(Math.abs(ankle.z - knee.z) < 1e-6 && ankle.y < knee.y - 0.15, `the shin points down from the knee: ankle ${ankle.toArray()}`);
  // Nothing turned: everything as it rests.
  poser.solve({ bones: {}, drop: 0 }, out);
  poser.bones.forEach((b, i) => b.quaternion.copy(out[i]));
  assert.ok(where(foot).distanceTo(new THREE.Vector3(0.1, hip.y - 0.4, 0)) < 1e-6);
});
