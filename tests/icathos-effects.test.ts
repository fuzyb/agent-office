// Icathos's ambient effects (client/world/icathos/effects.ts): few draw calls, none of them in the toon
// outline's or the shadows' passes, nothing to click on, placed where the map's islands and pylons are,
// and every material handed over to be freed with the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { planOf } from '../src/shared/maps/index.js';
import { icathosEffects } from '../src/client/world/icathos/effects.js';

function build() {
  const plan = planOf('icathos');
  const group = new THREE.Group();
  const gem = new THREE.Object3D();
  const owned: THREE.Material[] = [];
  const fx = icathosEffects(plan, group, gem, owned);
  const meshes: THREE.Mesh[] = [];
  group.traverse((o) => (o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh));
  gem.traverse((o) => (o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh));
  return { plan, group, gem, owned, fx, meshes };
}

test('the effects are eight draw calls at most, however many islands and pylons, and none in the outline or shadow passes', () => {
  const { meshes } = build();
  assert.ok(meshes.length <= 10, `${meshes.length} meshes`);
  assert.equal(meshes.length, 8);
  for (const m of meshes) {
    const mat = m.material as THREE.Material;
    assert.deepEqual(mat.userData.outlineParameters, { visible: false }, `${m.name} has no toon outline`);
    assert.equal(m.castShadow, false, `${m.name} casts no shadow`);
    assert.equal(mat.depthWrite, false, `${m.name} writes no depth`);
  }
});

test('nothing in the effects can be clicked: a ray goes through them', () => {
  const { group, gem, meshes } = build();
  group.add(gem);
  group.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 50, -16), new THREE.Vector3(0, -1, 0));
  assert.deepEqual(ray.intersectObjects(meshes, true), []);
  // Even from inside the sky.
  const out = new THREE.Raycaster(new THREE.Vector3(0, 2, 0), new THREE.Vector3(1, 0, 0));
  assert.deepEqual(out.intersectObjects(meshes, true), []);
});

test('one copy of each instanced effect per island and per pylon, where the map has them', () => {
  const { plan, meshes } = build();
  const props = plan.config!.props!;
  const count = (name: string) => (meshes.find((m) => m.name === `icathos-fx:${name}`) as THREE.InstancedMesh).count;
  assert.equal(count('rim'), props.filter((p) => p.kind === 'island').length);
  assert.equal(count('under-glow'), props.filter((p) => p.kind === 'island').length);
  assert.equal(count('pylon-halo'), props.filter((p) => p.kind === 'pylon').length);
  assert.equal(count('pylon-ring'), props.filter((p) => p.kind === 'pylon').length);
  // The crystal's halo rides on the crystal.
  assert.equal(count('crystal-halo'), 1);
  // A rim stands at its island's edge: copy 0 is the first island, stretched to its size.
  const first = props.find((p) => p.kind === 'island')!;
  const rim = meshes.find((m) => m.name === 'icathos-fx:rim') as THREE.InstancedMesh;
  const mx = new THREE.Matrix4();
  rim.getMatrixAt(0, mx);
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  mx.decompose(pos, new THREE.Quaternion(), scale);
  assert.deepEqual([pos.x, pos.z, scale.x, scale.z], [first.x, first.z, first.width! / 2, first.length! / 2]);
});

test('every material is handed over to be freed with the map, and the clock moves them on', () => {
  const { owned, meshes, fx } = build();
  assert.equal(owned.length, meshes.length);
  for (const m of meshes) assert.ok(owned.includes(m.material as THREE.Material));
  fx.update(12.5);
  const sky = meshes.find((m) => m.name === 'icathos-fx:sky')!;
  assert.equal((sky.material as THREE.ShaderMaterial).uniforms.uTime.value, 12.5);
});
