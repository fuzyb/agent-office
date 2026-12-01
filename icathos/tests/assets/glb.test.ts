// Every asset exports to .glb, loads back with three's GLTFLoader intact, and the committed files are current.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { CATALOG } from '../../assets/catalog.js';
import { triangleCount } from '../../assets/geometry.js';
import { exportGlb } from '../../assets/glb.js';
import { PALETTE_HEX } from '../../assets/palette.js';

const GLB_DIR = resolve(import.meta.dirname, '../../assets/glb');

const load = (bytes: ArrayBuffer) => new Promise<GLTF>((ok, fail) => new GLTFLoader().parse(bytes, '', ok, fail));

test('each asset round-trips through .glb: same triangles, palette colours, under 200 KB', async () => {
  for (const e of CATALOG) {
    const o = e.create();
    const bytes = await exportGlb(o);
    assert.ok(bytes.byteLength < 200 * 1024, `${e.id}.glb is ${bytes.byteLength} bytes`);
    const gltf = await load(bytes);
    assert.equal(triangleCount(gltf.scene), triangleCount(o), `${e.id}: triangles survive`);
    let meshes = 0;
    gltf.scene.traverse((c) => {
      const m = c as THREE.Mesh;
      if (!m.isMesh) return;
      meshes++;
      const mat = m.material as THREE.MeshStandardMaterial;
      assert.ok(PALETTE_HEX.has(`#${mat.color.getHexString()}`), `${e.id}: ${mat.color.getHexString()} in palette`);
      assert.ok(m.geometry.getAttribute('normal'), `${e.id}: normals kept`);
    });
    let srcMeshes = 0;
    o.traverse((c) => void ((c as THREE.Mesh).isMesh && srcMeshes++));
    assert.equal(meshes, srcMeshes, `${e.id}: one mesh per material`);
  }
});

test('glows export as unlit materials, stone as rough, metal-free PBR', async () => {
  const gltf = await load(await exportGlb(CATALOG.find((e) => e.id === 'pillar')!.create()));
  const mats = new Set<THREE.Material>();
  gltf.scene.traverse((c) => void ((c as THREE.Mesh).isMesh && mats.add((c as THREE.Mesh).material as THREE.Material)));
  const basic = [...mats].filter((m) => (m as THREE.MeshBasicMaterial).isMeshBasicMaterial);
  const std = [...mats].filter((m) => (m as THREE.MeshStandardMaterial).isMeshStandardMaterial) as THREE.MeshStandardMaterial[];
  assert.ok(basic.length >= 1, 'the rune is unlit');
  assert.ok(std.length >= 1 && std.every((m) => m.roughness === 1 && m.metalness === 0));
});

test('the committed .glb files match a fresh export (regenerate with icathos/assets/export-glb.ts)', async () => {
  for (const e of CATALOG) {
    const file = resolve(GLB_DIR, `${e.id}.glb`);
    assert.ok(existsSync(file), `${e.id}.glb is committed`);
    const fresh = new Uint8Array(await exportGlb(e.create()));
    const saved = new Uint8Array(readFileSync(file));
    assert.equal(saved.length, fresh.length, `${e.id}.glb size`);
    assert.ok(Buffer.from(saved).equals(Buffer.from(fresh)), `${e.id}.glb is stale`);
  }
});
