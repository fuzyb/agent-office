// Materials use palette colours only, are shared, and the light reproduces the mockup's stone faces.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CATALOG } from '../../assets/catalog.js';
import { AMBIENT, DIRECT, createIsoLights, faceBrightness, material, sharedMaterials } from '../../assets/materials.js';
import { PALETTE, PALETTE_HEX } from '../../assets/palette.js';
import { createTileField, mockupIslandCells } from '../../assets/rock.js';

const hex = (c: THREE.Color) => `#${c.getHexString()}`;

test('every material of every asset is a shared palette material', () => {
  const objects = [...CATALOG.map((e) => e.create()), createTileField(mockupIslandCells())];
  const shared = new Set(sharedMaterials());
  for (const o of objects) {
    o.traverse((c) => {
      const m = c as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        assert.ok(shared.has(mat), `${m.name}: ${mat.name} is a shared material`);
        const col = (mat as THREE.MeshBasicMaterial).color;
        assert.ok(PALETTE_HEX.has(hex(col)), `${m.name}: ${hex(col)} is in the palette`);
        const em = (mat as THREE.MeshLambertMaterial).emissive;
        if (em) assert.ok(em.getHex() === 0 || PALETTE_HEX.has(hex(em)), `${m.name}: emissive ${hex(em)} is in the palette`);
        assert.equal(mat.userData.paletteKey && PALETTE[mat.userData.paletteKey as keyof typeof PALETTE], hex(col));
      }
      assert.equal((m as THREE.InstancedMesh).instanceColor ?? null, null, `${m.name}: no per-instance colours`);
    });
  }
});

test('material() returns one instance per colour and kind', () => {
  assert.equal(material('stone'), material('stone'));
  assert.equal(material('cyan', 'glow'), material('cyan', 'glow'));
  assert.notEqual(material('cyan', 'glow'), material('cyan', 'holo'));
  assert.ok(material('stone') instanceof THREE.MeshLambertMaterial);
  assert.ok(material('cyan', 'glow') instanceof THREE.MeshBasicMaterial);
  const holo = material('violet', 'holo');
  assert.equal(holo.transparent, true);
  assert.equal(holo.depthWrite, false);
  assert.equal(holo.blending, THREE.AdditiveBlending);
});

test("the light makes carved stone (#5c5f72) the mockup's three faces", () => {
  const lit = (n: [number, number, number]) => hex(new THREE.Color(PALETTE.stoneTop).multiplyScalar(faceBrightness(...n)));
  // Within 2/255 per channel in sRGB.
  const close = (a: string, b: string) => {
    const x = parseInt(a.slice(1), 16);
    const y = parseInt(b.slice(1), 16);
    return [16, 8, 0].every((s) => Math.abs(((x >> s) & 255) - ((y >> s) & 255)) <= 2);
  };
  assert.equal(lit([0, 1, 0]), PALETTE.stoneTop);
  assert.ok(close(lit([0, 0, 1]), '#4b4d5e'), `left face ${lit([0, 0, 1])}`);
  assert.ok(close(lit([1, 0, 0]), '#3a3b4a'), `right face ${lit([1, 0, 0])}`);
  // Faces turned away get the ambient only; the top is the brightest face there is.
  assert.equal(faceBrightness(-1, 0, 0), AMBIENT);
  assert.ok(faceBrightness(0.3, 0.9, 0.3) <= Math.hypot(...DIRECT) + AMBIENT);
});

test('createIsoLights() is one ambient and one directional light, scaled for Lambert', () => {
  const g = createIsoLights();
  const amb = g.children.find((c) => (c as THREE.AmbientLight).isAmbientLight) as THREE.AmbientLight;
  const sun = g.children.find((c) => (c as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight;
  assert.ok(amb && sun);
  assert.ok(Math.abs(amb.intensity - Math.PI * AMBIENT) < 1e-9);
  assert.ok(Math.abs(sun.intensity - Math.PI * Math.hypot(...DIRECT)) < 1e-9);
  const dir = sun.position.clone().sub(sun.target.position).normalize();
  const want = new THREE.Vector3(...DIRECT).normalize();
  assert.ok(dir.distanceTo(want) < 1e-9);
  assert.equal(sun.castShadow, false);
});
