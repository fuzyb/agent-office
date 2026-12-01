// Hooded units and the Stage 2 status rings: valid low-poly geometry at the mockup's sizes, palette colours only,
// shared materials, three rings and no paused cue (any other state: a dim visor, no ring), and an instanced crowd
// that stays at 17 draw calls.
//   node --import tsx --test icathos/assets/tests/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { UNITS_CATALOG, demoCrowd } from '../catalog-units.js';
import { fadeMaterials } from '../fx.js';
import { PX, drawCalls, triangleCount } from '../geometry.js';
import { sharedMaterials } from '../materials.js';
import { PALETTE, PALETTE_HEX } from '../palette.js';
import { RING, RING_STATES, createStatusRing, ringMotion, ringStateFor, updateStatusRing, type RingState } from '../rings.js';
import { DIM_VISOR, ROLES, ROLE_KEY, UNIT, UnitCrowd, createUnit, createUnitCrowd, setUnitState, updateUnit } from '../units.js';

function meshes(o: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  o.traverse((c) => void ((c as THREE.Mesh).isMesh && out.push(c as THREE.Mesh)));
  return out;
}
const hex = (m: THREE.Material) => `#${(m as THREE.MeshBasicMaterial).color.getHexString()}`;
const named = (o: THREE.Object3D, n: string) => o.getObjectByName(n) as THREE.Mesh;
const ringOf = (u: THREE.Object3D) => u.children.find((c) => c.name === 'status-ring');

test('every units asset is valid, flat, non-degenerate geometry within its triangle and draw budgets', () => {
  assert.equal(UNITS_CATALOG.length, 10);
  for (const e of UNITS_CATALOG) {
    const o = e.create();
    for (const m of meshes(o)) {
      const pos = m.geometry.getAttribute('position');
      assert.ok(pos && m.geometry.getAttribute('normal'), `${e.id}: positions and normals`);
      assert.equal(m.geometry.index, null, `${e.id}: non-indexed`);
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      for (let v = 0; v < pos.count; v += 3) {
        a.fromBufferAttribute(pos, v);
        b.fromBufferAttribute(pos, v + 1);
        c.fromBufferAttribute(pos, v + 2);
        assert.ok(Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z + c.x + c.y + c.z), `${e.id}: finite`);
        const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() / 2;
        assert.ok(area > 1e-8, `${e.id} (${m.name}): triangle ${v / 3} is degenerate`);
      }
    }
    assert.ok(triangleCount(o) <= e.budget, `${e.id}: ${triangleCount(o)} triangles, budget ${e.budget}`);
    assert.ok(drawCalls(o) <= e.draws, `${e.id}: ${drawCalls(o)} draws, budget ${e.draws}`);
  }
});

test('palette colours only, every material shared, vertex colours only fade', () => {
  const shared = new Set<THREE.Material>([...sharedMaterials(), ...fadeMaterials()]);
  const objects = [...UNITS_CATALOG.map((e) => e.create())];
  const u = createUnit();
  for (const s of ['needs-you', 'done', 'paused', 'working'] as const) {
    setUnitState(u, s, s === 'done');
    objects.push(u.clone());
  }
  for (const o of objects) {
    for (const m of meshes(o)) {
      const mat = m.material as THREE.Material;
      assert.ok(shared.has(mat) || [...sharedMaterials(), ...fadeMaterials()].includes(mat), `${m.name}: ${mat.name} is shared`);
      assert.ok(PALETTE_HEX.has(hex(mat)), `${m.name}: ${hex(mat)} in the palette`);
      const col = m.geometry.getAttribute('color');
      if (col) for (let k = 0; k < col.count; k++) assert.ok(col.getX(k) === 1 && col.getY(k) === 1 && col.getZ(k) === 1);
      assert.equal((m as THREE.InstancedMesh).instanceColor ?? null, null, `${m.name}: no per-instance colours`);
    }
  }
});

test('no unit or ring uses the paused grey anywhere', () => {
  const crowd = createUnitCrowd(4);
  ['working', 'needs-you', 'done', 'paused'].forEach((state, k) => crowd.set(k, { state, x: k, z: 0 }));
  const all = [...UNITS_CATALOG.map((e) => e.create()), crowd, createUnit({ state: 'paused' })];
  for (const o of all) for (const m of meshes(o)) assert.notEqual(hex(m.material as THREE.Material), PALETTE.paused, `${m.name} is paused grey`);
});

test('Stage 2 has three rings, working, needs you and done; every other state has none', () => {
  assert.deepEqual([...RING_STATES], ['working', 'needs-you', 'done']);
  for (const other of ['paused', 'idle', 'offline', 'blocked', '']) assert.equal(ringStateFor(other), null, `${other}: no ring`);
  for (const s of RING_STATES) assert.equal(ringStateFor(s), s);
  assert.throws(() => createStatusRing('paused' as RingState), /no paused ring/);
  // The colours: working #3ee6ff, needs you #f2c14e, done #7ef0a8.
  const want: Record<RingState, string> = { working: '#3ee6ff', 'needs-you': '#f2c14e', done: '#7ef0a8' };
  for (const s of RING_STATES) assert.equal(hex(named(createStatusRing(s), 'band').material as THREE.Material), want[s]);
  // Working has its arcs, needs you its ripple, done neither; a selected ring is doubled.
  assert.ok(named(createStatusRing('working'), 'dashes'));
  assert.ok(named(createStatusRing('needs-you'), 'ripple'));
  assert.equal(meshes(createStatusRing('done')).length, 1);
  const sel = named(createStatusRing('done', { selected: true }), 'select');
  assert.ok(sel && Math.abs(sel.scale.x - RING.selectScale) < 1e-9);
});

test("the ring is the mockup's 16 px ellipse, flat on the ground", () => {
  assert.ok(Math.abs(RING.radius * 34 * Math.SQRT2 - 16) < 1e-9);
  const b = new THREE.Box3().setFromObject(named(createStatusRing('done'), 'band'));
  assert.ok(Math.abs((b.max.x - b.min.x) / 2 - (RING.radius + RING.width / 2)) < 0.01);
  assert.ok(b.max.y - b.min.y < 1e-6 && b.min.y > 0 && b.max.y < 0.03);
});

test('ring motion: working turns, needs you spreads and repeats, done holds still; transforms only', () => {
  assert.ok(ringMotion('working', 1).turn > ringMotion('working', 0.5).turn);
  for (const t of [0, 0.3, 0.9, 1.4, 7.2]) {
    const m = ringMotion('needs-you', t);
    assert.ok(m.spread >= 0.85 && m.spread <= 1.4 + 1e-9, `spread ${m.spread}`);
    assert.deepEqual(ringMotion('done', t), { turn: 0, spread: 1, pulse: 1 });
  }
  assert.equal(ringMotion('needs-you', 0).spread, ringMotion('needs-you', 1 / 0.7).spread);
  const r = createStatusRing('working');
  const mats = meshes(r).map((m) => m.material);
  updateStatusRing(r, 2);
  assert.ok(Math.abs(named(r, 'dashes').rotation.y - 3.2) < 1e-9);
  assert.deepEqual(meshes(r).map((m) => m.material), mats);
});

test("the unit is the mockup's: 36 px tall, 22 px across the hem, the face at 30 px, the visor in the state colour", () => {
  const u = createUnit({ provider: 'claude', state: 'working' });
  const cloak = named(u, 'cloak');
  cloak.geometry.computeBoundingBox();
  const b = cloak.geometry.boundingBox!;
  assert.ok(Math.abs(b.max.y - 36 * PX) < 1e-6, `height ${b.max.y}`);
  // 22 px across on screen: the artboard x of a point is (i - j) * 34.
  const pos = cloak.geometry.getAttribute('position');
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < pos.count; k++) {
    if (pos.getY(k) > 0.01) continue;
    const sx = (pos.getX(k) - pos.getZ(k)) * 34;
    lo = Math.min(lo, sx);
    hi = Math.max(hi, sx);
  }
  assert.ok(Math.abs(hi - lo - 22) < 0.5, `hem ${hi - lo} px on screen`);
  assert.ok(b.min.y >= -1e-9);
  const face = named(u, 'face');
  face.geometry.computeBoundingBox();
  const fc = face.geometry.boundingBox!.getCenter(new THREE.Vector3());
  assert.ok(Math.abs(fc.y - UNIT.face) < 0.02 && fc.z > 0, 'the face is at 30 px, on the front (+z)');
  assert.equal(hex(face.material as THREE.Material), PALETTE.hood);
  // Cloaks: Claude #d9774f, Codex #3fb8a8.
  assert.equal(hex(cloak.material as THREE.Material), '#d9774f');
  assert.equal(hex(named(createUnit({ provider: 'codex' }), 'cloak').material as THREE.Material), '#3fb8a8');
  // Role marks.
  for (const r of ROLES) assert.equal(hex(named(createUnit({ role: r }), 'role-mark').material as THREE.Material), PALETTE[ROLE_KEY[r]]);
  // The visor takes the state's colour for working, needs you and done (as the mockup draws it) ...
  const shown: Record<string, string> = { working: '#3ee6ff', 'needs-you': '#f2c14e', done: '#7ef0a8' };
  for (const [s, c] of Object.entries(shown)) assert.equal(hex(named(createUnit({ state: s }), 'visor').material as THREE.Material), c);
  // ... and every other state gets the dim, neutral visor and no ring: no paused cue in Stage 2.
  assert.equal(PALETTE[DIM_VISOR], '#3a3c4c');
  for (const s of ['paused', 'idle', 'offline', 'blocked']) {
    const other = createUnit({ state: s });
    assert.equal(hex(named(other, 'visor').material as THREE.Material), PALETTE[DIM_VISOR], `${s}: dim visor`);
    assert.equal(ringOf(other), undefined, `${s}: no ring`);
  }
});

test('setUnitState: another state removes the ring and dims the visor, the three add exactly one; selection doubles it', () => {
  const u = createUnit({ state: 'paused' });
  assert.equal(ringOf(u), undefined, 'paused: no ring');
  setUnitState(u, 'working');
  assert.equal(u.children.filter((c) => c.name === 'status-ring').length, 1);
  assert.equal(ringOf(u)!.userData.state, 'working');
  setUnitState(u, 'needs-you', true);
  assert.equal(u.children.filter((c) => c.name === 'status-ring').length, 1);
  assert.ok(ringOf(u)!.getObjectByName('select'));
  assert.equal(hex(named(u, 'visor').material as THREE.Material), PALETTE.needsYou);
  setUnitState(u, 'idle');
  assert.equal(ringOf(u), undefined);
  assert.equal(hex(named(u, 'visor').material as THREE.Material), PALETTE[DIM_VISOR]);
  // Units share geometry.
  assert.equal(named(createUnit(), 'cloak').geometry, named(createUnit({ provider: 'codex' }), 'cloak').geometry);
  // updateUnit changes transforms only, and t = 0 is still.
  const w = createUnit({ state: 'working' });
  updateUnit(w, 0);
  assert.equal(named(ringOf(w)!, 'dashes').rotation.y, 0);
});

test('the crowd: any number of units in 17 draw calls, packed, other states without rings', () => {
  const crowd = createUnitCrowd(24);
  assert.equal(drawCalls(crowd), 17);
  const states = ['working', 'needs-you', 'done', 'paused'];
  for (let k = 0; k < 20; k++) crowd.set(k, { provider: k % 3 ? 'claude' : 'codex', state: states[k % 4], role: ROLES[k % 4], x: k, z: 0, selected: k === 5 });
  assert.equal(drawCalls(crowd), 17);
  assert.equal(crowd.count, 20);
  const count = (key: string) => crowd.part(key).count;
  assert.equal(count('cloak:codex'), 7);
  assert.equal(count('cloak:claude'), 13);
  assert.equal(count('trim'), 20);
  assert.equal(count('face'), 20);
  for (const s of ['working', 'needs-you', 'done', 'dim']) assert.equal(count(`visor:${s}`), 5);
  // Five working, five needs-you, five done get a band; unit 5 (needs-you) is selected and gets a second one.
  assert.equal(count('ring:working'), 5);
  assert.equal(count('ring:needs-you'), 6);
  assert.equal(count('ring:done'), 5);
  assert.equal(count('dashes'), 5);
  assert.equal(count('ripple'), 5);
  assert.equal(crowd.ringAt(3), null, 'a paused slot has no ring');
  // Hide one, unset another: their parts go.
  crowd.set(0, { ...crowd.unitAt(0)!, visible: false });
  crowd.unset(1);
  assert.equal(crowd.count, 18);
  assert.equal(count('trim'), 18);
  // Triangles cost only the units that wear each part.
  assert.ok(triangleCount(crowd) < 18 * 400, `${triangleCount(crowd)} triangles for 18 units`);
  assert.throws(() => crowd.set(24, { x: 0, z: 0 }), RangeError);
});

test('crowd motion: update(t) moves the working arcs and the ripples, never the counts or materials', () => {
  const crowd = demoCrowd() as UnitCrowd;
  const counts = () => crowd.children.map((c) => (c as THREE.InstancedMesh).count);
  const before = counts();
  const mats = meshes(crowd).map((m) => m.material);
  const at = (key: string) => {
    const m = new THREE.Matrix4();
    crowd.part(key).getMatrixAt(0, m);
    return m.elements.slice();
  };
  crowd.update(0);
  const d0 = at('dashes');
  crowd.update(0.5);
  assert.notDeepEqual(at('dashes'), d0);
  assert.deepEqual(counts(), before);
  assert.deepEqual(meshes(crowd).map((m) => m.material), mats);
  // The catalogue's crowd is 20 units within its budget.
  assert.equal(crowd.count, 20);
});
