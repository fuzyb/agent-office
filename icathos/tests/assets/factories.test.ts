// The factories return valid, low-poly, shared geometry, at the mockup's sizes.
//   node --import tsx --test icathos/tests/assets/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CATALOG } from '../../assets/catalog.js';
import { PX, box, drawCalls, prismFromRings, triangleCount } from '../../assets/geometry.js';
import { createRockTile, createTileField, mockupIslandCells, mockupTileVariant } from '../../assets/rock.js';
import { FOOTPRINT, createArch, createBrokenWall, createPillar } from '../../assets/stone.js';

function meshes(o: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) out.push(c as THREE.Mesh);
  });
  return out;
}

const bounds = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o);

test('every catalogue asset is an Object3D of valid, flat-shaded triangles within its budget', () => {
  assert.ok(CATALOG.length >= 10);
  const ids = new Set<string>();
  for (const e of CATALOG) {
    assert.ok(!ids.has(e.id), `duplicate id ${e.id}`);
    ids.add(e.id);
    const o = e.create();
    assert.ok(o instanceof THREE.Object3D, e.id);
    const ms = meshes(o);
    assert.ok(ms.length >= 1, `${e.id} has meshes`);
    for (const m of ms) {
      const g = m.geometry;
      const pos = g.getAttribute('position');
      const nor = g.getAttribute('normal');
      assert.ok(pos && nor, `${e.id}: position and normal`);
      assert.equal(g.index, null, `${e.id}: non-indexed, so every face keeps its flat normal`);
      assert.equal(pos.count % 3, 0, `${e.id}: whole triangles`);
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      for (let v = 0; v < pos.count; v += 3) {
        a.fromBufferAttribute(pos, v);
        b.fromBufferAttribute(pos, v + 1);
        c.fromBufferAttribute(pos, v + 2);
        for (const p of [a, b, c]) assert.ok(Number.isFinite(p.x + p.y + p.z), `${e.id}: finite positions`);
        const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() / 2;
        assert.ok(area > 1e-7, `${e.id}: triangle ${v / 3} is degenerate`);
        const n = new THREE.Vector3().fromBufferAttribute(nor, v);
        assert.ok(Math.abs(n.length() - 1) < 1e-3, `${e.id}: unit normals`);
      }
    }
    const tris = triangleCount(o);
    assert.ok(tris <= e.budget, `${e.id}: ${tris} triangles, budget ${e.budget}`);
    assert.ok(drawCalls(o) <= 6, `${e.id}: ${drawCalls(o)} draw calls`);
  }
});

test('copies of a variant share geometry and materials; each copy is its own object', () => {
  const a = createPillar({ height: 120 });
  const b = createPillar({ height: 120 });
  assert.notEqual(a, b);
  const ma = meshes(a);
  const mb = meshes(b);
  assert.equal(ma.length, mb.length);
  ma.forEach((m, k) => {
    assert.equal(m.geometry, mb[k].geometry);
    assert.equal(m.material, mb[k].material);
  });
  // Another variant shares the materials but not the geometry.
  const tall = meshes(createPillar({ height: 140 }));
  assert.notEqual(tall[0].geometry, ma[0].geometry);
  assert.ok(tall.some((m) => ma.some((n) => n.material === m.material)));
});

test('origins: ruins stand on y = 0 centred on their footprint; tiles have their top at y = 0', () => {
  for (const o of [createPillar(), createPillar({ broken: true }), createArch(), createArch({ broken: true }), createBrokenWall()]) {
    const bb = bounds(o);
    assert.ok(Math.abs(bb.min.y) < 0.03, `${o.name} stands on the ground (min y ${bb.min.y})`);
  }
  for (const o of [createPillar(), createArch(), createBrokenWall()]) {
    const bb = bounds(o);
    const c = bb.getCenter(new THREE.Vector3());
    assert.ok(Math.abs(c.x) < 0.2 && Math.abs(c.z) < 0.25, `${o.name} centred (${c.x.toFixed(2)}, ${c.z.toFixed(2)})`);
  }
  for (const v of ['stone', 'stoneAlt', 'moss', 'cracked'] as const) {
    const bb = bounds(createRockTile(v));
    assert.ok(bb.max.y <= 0.08 && bb.max.y >= -0.001, `tile ${v} top ${bb.max.y}`);
    assert.ok(Math.abs(bb.max.x - 0.5) < 0.02 && Math.abs(bb.min.z + 0.5) < 0.02, `tile ${v} is one tile wide`);
  }
});

test("sizes follow the mockup's renderVals(): pillar heights, the arch's span and lintel, the low wall", () => {
  for (const h of [60, 90, 120, 140]) {
    const bb = bounds(createPillar({ height: h, moss: false }));
    assert.ok(Math.abs(bb.max.y - h * PX) < 0.03, `pillar ${h}px is ${bb.max.y.toFixed(3)} high, want ${(h * PX).toFixed(3)}`);
    // The shaft is the mockup's 0.7 tiles across, give or take the carving.
    assert.ok(bb.max.x - bb.min.x >= FOOTPRINT.pillar.w && bb.max.x - bb.min.x <= 0.95);
  }
  const arch = bounds(createArch());
  // The lintel spans the mockup's 3.1 tiles; the plinths and cornice stand up to 0.1 proud of it at each end.
  assert.ok(arch.max.x - arch.min.x >= FOOTPRINT.arch.w && arch.max.x - arch.min.x <= FOOTPRINT.arch.w + 0.25, `arch span ${arch.max.x - arch.min.x}`);
  // Lintel underside at 110 px, 18 px deep, plus the cornice and keystone.
  assert.ok(arch.max.y > (110 + 18) * PX && arch.max.y < (110 + 18) * PX + 0.3, `arch top ${arch.max.y}`);
  const wall = bounds(createBrokenWall());
  assert.ok(wall.max.y <= 26 * PX + 0.06, `low wall ${wall.max.y}`);
  assert.ok(Math.abs(wall.max.x - wall.min.x - FOOTPRINT.wall.w) < 0.2);
});

test('broken variants are lower than whole ones and the seed changes the break', () => {
  const whole = bounds(createPillar({ height: 120 })).max.y;
  const a = bounds(createPillar({ height: 120, broken: true, seed: 1 })).max.y;
  const b = bounds(createPillar({ height: 120, broken: true, seed: 2 })).max.y;
  assert.ok(a < whole && b < whole);
  assert.notEqual(a, b);
  // Same seed, same stones.
  assert.equal(meshes(createPillar({ broken: true, seed: 7 }))[0].geometry, meshes(createPillar({ broken: true, seed: 7 }))[0].geometry);
});

test('solids are wound outwards and have no face pointing straight down (the camera never sees one)', () => {
  const check = (g: THREE.BufferGeometry, centre: THREE.Vector3) => {
    const pos = g.getAttribute('position');
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let v = 0; v < pos.count; v += 3) {
      a.fromBufferAttribute(pos, v);
      b.fromBufferAttribute(pos, v + 1);
      c.fromBufferAttribute(pos, v + 2);
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      const out = a.clone().add(b).add(c).divideScalar(3).sub(centre);
      assert.ok(n.dot(out) > 0, 'outward');
      assert.ok(n.y > -0.99, 'no bottom face');
    }
  };
  check(box(1, 2, 0.5, 0, 0, 0), new THREE.Vector3(0, 1, 0));
  const ring = [new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 0, -1), new THREE.Vector3(1, 0, 1), new THREE.Vector3(-1, 0, 1)];
  check(prismFromRings(ring, ring.map((p) => new THREE.Vector3(p.x * 0.5, 1, p.z * 0.5))), new THREE.Vector3(0, 0.4, 0));
});

test("the tile field instances the mockup's island: one draw per variant and material", () => {
  const cells = mockupIslandCells();
  let expected = 0;
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) if ((i - 5.5) ** 2 + (j - 5.5) ** 2 <= 38) expected++;
  assert.equal(cells.length, expected);
  const field = createTileField(cells);
  const inst = meshes(field) as THREE.InstancedMesh[];
  assert.ok(inst.every((m) => m.isInstancedMesh));
  assert.ok(drawCalls(field) <= 8, `${drawCalls(field)} draw calls for ${cells.length} tiles`);
  // Every cell is drawn once: the instances of each variant's block add up to the island.
  const blocks = inst.filter((m) => m.name.endsWith(':tileStroke'));
  assert.equal(blocks.reduce((n, m) => n + m.count, 0), cells.length);
  // The mockup's pattern: moss where (7i + 3j) % 9 === 0, else the checkerboard.
  assert.equal(mockupTileVariant(0, 0), 'moss');
  assert.equal(mockupTileVariant(1, 0), 'stoneAlt');
  assert.equal(mockupTileVariant(2, 0), 'stone');
  assert.equal(mockupTileVariant(3, 1), 'stone');
  assert.equal(mockupTileVariant(3, 2), 'moss');
  // Placed at tile centres.
  const m = new THREE.Matrix4();
  blocks[0].getMatrixAt(0, m);
  const p = new THREE.Vector3().setFromMatrixPosition(m);
  assert.equal(p.x % 1, 0.5);
  assert.equal(p.z % 1, 0.5);
});

test('20 copies of an asset add objects, not buffers', () => {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  for (let k = 0; k < 20; k++) for (const m of meshes(createPillar())) {
    geos.add(m.geometry);
    mats.add(m.material as THREE.Material);
  }
  assert.equal(geos.size, meshes(createPillar()).length);
  assert.ok(mats.size <= 5);
});
