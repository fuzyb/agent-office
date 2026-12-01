// Every tech asset exports to .glb and loads back intact; the committed files are current.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { TECH_CATALOG } from '../catalog-tech.js';
import { triangleCount } from '../geometry.js';
import { exportGlb } from '../glb.js';
import { PALETTE_HEX } from '../palette.js';

const GLB_DIR = resolve(import.meta.dirname, '../glb');
const load = (bytes: ArrayBuffer) => new Promise<GLTF>((ok, fail) => new GLTFLoader().parse(bytes, '', ok, fail));

test('each tech asset round-trips through .glb: same triangles, palette colours, under 200 KB', async () => {
  for (const e of TECH_CATALOG) {
    const o = e.create();
    const bytes = await exportGlb(o);
    assert.ok(bytes.byteLength < 200 * 1024, `${e.id}.glb is ${bytes.byteLength} bytes`);
    const gltf = await load(bytes);
    // Hidden parts (an idle station's screen) are left out of the file, as GLTFExporter's onlyVisible does.
    let visible = 0;
    o.traverseVisible((c) => {
      const m = c as THREE.Mesh;
      if (m.isMesh) visible += (m.geometry.getAttribute('position').count / 3);
    });
    assert.equal(triangleCount(gltf.scene), visible, `${e.id}: triangles survive`);
    gltf.scene.traverse((c) => {
      const m = c as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      assert.ok(PALETTE_HEX.has(`#${mat.color.getHexString()}`), `${e.id}: #${mat.color.getHexString()} in the palette`);
    });
  }
});

test("the obelisk's glows stay unlit and its ground glow keeps its fade", async () => {
  const gltf = await load(await exportGlb(TECH_CATALOG.find((e) => e.id === 'obelisk')!.create()));
  let unlit = 0;
  let faded = false;
  gltf.scene.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    if ((m.material as THREE.Material).type === 'MeshBasicMaterial') unlit++;
    const col = m.geometry.getAttribute('color');
    if (col && col.itemSize === 4) faded = true;
  });
  assert.ok(unlit >= 8, `${unlit} unlit meshes`);
  assert.ok(faded, 'the ground glow carries its alpha fade');
});

test('the committed tech .glb files match a fresh export (regenerate with icathos/assets/export-tech-glb.ts)', async () => {
  for (const e of TECH_CATALOG) {
    const file = resolve(GLB_DIR, `${e.id}.glb`);
    assert.ok(existsSync(file), `${e.id}.glb is committed`);
    const fresh = Buffer.from(await exportGlb(e.create()));
    assert.ok(Buffer.from(readFileSync(file)).equals(fresh), `${e.id}.glb is stale`);
  }
});
