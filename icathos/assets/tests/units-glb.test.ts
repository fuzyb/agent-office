// Every units asset (the runtime crowd aside) exports to .glb and loads back intact; the committed files are current.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { UNITS_CATALOG } from '../catalog-units.js';
import { triangleCount } from '../geometry.js';
import { exportGlb } from '../glb.js';
import { PALETTE_HEX } from '../palette.js';

const GLB_DIR = resolve(import.meta.dirname, '../glb');
const load = (bytes: ArrayBuffer) => new Promise<GLTF>((ok, fail) => new GLTFLoader().parse(bytes, '', ok, fail));
const files = UNITS_CATALOG.filter((e) => e.glb !== false);

test('each unit and ring round-trips through .glb: same triangles, palette colours, under 200 KB', async () => {
  assert.equal(files.length, 9);
  for (const e of files) {
    const o = e.create();
    const bytes = await exportGlb(o);
    assert.ok(bytes.byteLength < 200 * 1024, `${e.id}.glb is ${bytes.byteLength} bytes`);
    const gltf = await load(bytes);
    assert.equal(triangleCount(gltf.scene), triangleCount(o), `${e.id}: triangles survive`);
    gltf.scene.traverse((c) => {
      const m = c as THREE.Mesh;
      if (m.isMesh) assert.ok(PALETTE_HEX.has(`#${(m.material as THREE.MeshStandardMaterial).color.getHexString()}`), `${e.id}: palette colour`);
    });
  }
});

test('the committed unit and ring .glb files match a fresh export (regenerate with icathos/assets/export-units-glb.ts)', async () => {
  for (const e of files) {
    const file = resolve(GLB_DIR, `${e.id}.glb`);
    assert.ok(existsSync(file), `${e.id}.glb is committed`);
    assert.ok(Buffer.from(readFileSync(file)).equals(Buffer.from(await exportGlb(e.create()))), `${e.id}.glb is stale`);
  }
  assert.ok(!existsSync(resolve(GLB_DIR, 'crowd-20.glb')), 'the runtime crowd is not exported');
});
