// The obelisk, conduits and workstations: valid low-poly geometry at the mockup's sizes, palette colours only,
// shared materials, and state and motion that never touch a shared material.
//   node --import tsx --test icathos/assets/tests/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { TECH_CATALOG } from '../catalog-tech.js';
import { CONDUIT, createConduit, createConduitRun, pointAlongConduit } from '../conduit.js';
import { fadeMaterials } from '../fx.js';
import { PX, drawCalls, triangleCount } from '../geometry.js';
import { sharedMaterials } from '../materials.js';
import { OBELISK, createObelisk, obeliskParts, updateObelisk } from '../obelisk.js';
import { PALETTE, PALETTE_HEX, STATE_KEY } from '../palette.js';
import { DESK, createWorkstation, setWorkstationState, updateWorkstation } from '../workstation.js';

function meshes(o: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  o.traverse((c) => void ((c as THREE.Mesh).isMesh && out.push(c as THREE.Mesh)));
  return out;
}

/** Bounds of the solid parts (the ground glow is a decal, as wide as the mockup's light). */
function solidBounds(o: THREE.Object3D): THREE.Box3 {
  o.updateMatrixWorld(true);
  const b = new THREE.Box3();
  for (const m of meshes(o)) if (!m.userData.decal) b.expandByObject(m);
  return b;
}

const hex = (c: THREE.Color) => `#${c.getHexString()}`;

test('every tech asset is valid, flat, non-degenerate geometry within its triangle and draw budgets', () => {
  assert.equal(TECH_CATALOG.length, 9);
  for (const e of TECH_CATALOG) {
    const o = e.create();
    for (const m of meshes(o)) {
      const pos = m.geometry.getAttribute('position');
      assert.ok(pos && m.geometry.getAttribute('normal'), `${e.id}: positions and normals`);
      assert.equal(m.geometry.index, null, `${e.id}: non-indexed`);
      assert.equal(pos.count % 3, 0);
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      for (let v = 0; v < pos.count; v += 3) {
        a.fromBufferAttribute(pos, v);
        b.fromBufferAttribute(pos, v + 1);
        c.fromBufferAttribute(pos, v + 2);
        assert.ok(Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z + c.x + c.y + c.z), `${e.id}: finite`);
        const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() / 2;
        assert.ok(area > 1e-7, `${e.id} (${m.name}): triangle ${v / 3} is degenerate`);
      }
    }
    assert.ok(triangleCount(o) <= e.budget, `${e.id}: ${triangleCount(o)} triangles, budget ${e.budget}`);
    assert.ok(drawCalls(o) <= e.draws, `${e.id}: ${drawCalls(o)} draws, budget ${e.draws}`);
  }
});

test('palette colours only, every material shared (state looks included)', () => {
  const shared = new Set<THREE.Material>([...sharedMaterials(), ...fadeMaterials()]);
  const objects = TECH_CATALOG.map((e) => e.create());
  const ws = createWorkstation('working');
  for (const s of ['needs-you', 'done', 'paused', 'unknown', 'idle', 'working'] as const) {
    setWorkstationState(ws, s);
    objects.push(ws.clone());
  }
  for (const o of objects) {
    for (const m of meshes(o)) {
      const mat = m.material as THREE.MeshBasicMaterial;
      assert.ok(shared.has(mat) || [...sharedMaterials(), ...fadeMaterials()].includes(mat), `${m.name}: ${mat.name} is shared`);
      assert.ok(PALETTE_HEX.has(hex(mat.color)), `${m.name}: ${hex(mat.color)} in the palette`);
      const em = (mat as unknown as THREE.MeshLambertMaterial).emissive;
      if (em) assert.equal(em.getHex(), 0);
      // A vertex-colour material may only fade (white, alpha falling), never tint.
      const col = m.geometry.getAttribute('color');
      if (col) {
        assert.equal(col.itemSize, 4);
        for (let k = 0; k < col.count; k++) assert.ok(col.getX(k) === 1 && col.getY(k) === 1 && col.getZ(k) === 1);
      }
    }
  }
});

test("the obelisk keeps the mockup's measurements and colours", () => {
  const o = createObelisk();
  const b = solidBounds(obeliskParts(o).crystal);
  assert.ok(Math.abs(b.max.y - 190 * PX) < 1e-6, `tip at ${b.max.y}, want ${190 * PX}`);
  assert.ok(Math.abs(OBELISK.shoulder - 160 * PX) < 1e-9);
  // 36 px across at its foot: a square of side w seen corner-on is 68 w px wide.
  assert.ok(Math.abs((b.max.x - b.min.x) * 68 - 36) < 0.5, `crystal ${(b.max.x - b.min.x) * 68} px across`);
  // The faces: left #2bb8d6, right #1b7f9c, the #9ff3ff sheen, and violet.
  const colours = new Set(meshes(obeliskParts(o).crystal).map((m) => hex((m.material as THREE.MeshBasicMaterial).color)));
  for (const c of [PALETTE.cyanDeep, PALETTE.cyanDark, PALETTE.cyanPale, PALETTE.violet]) assert.ok(colours.has(c), `crystal has ${c}`);
  // The crystal is unlit: the same colour by day or night.
  for (const m of meshes(obeliskParts(o).crystal)) assert.ok((m.material as THREE.Material).type === 'MeshBasicMaterial');
  // The ground glow: the mockup's 150 px ellipse, cyan, 0.55 at its centre fading to nothing.
  const glow = obeliskParts(o).glow;
  glow.geometry.computeBoundingBox();
  assert.ok(Math.abs(glow.geometry.boundingBox!.max.x - OBELISK.glow) < 1e-6);
  assert.ok(Math.abs(OBELISK.glow * 34 * Math.SQRT2 - 150) < 1e-9);
  const mat = glow.material as THREE.MeshBasicMaterial;
  assert.equal(hex(mat.color), PALETTE.cyan);
  assert.equal(mat.opacity, 0.55);
  const alpha = glow.geometry.getAttribute('color');
  let max = 0;
  let min = 1;
  for (let k = 0; k < alpha.count; k++) {
    max = Math.max(max, alpha.getW(k));
    min = Math.min(min, alpha.getW(k));
  }
  assert.equal(max, 1);
  assert.equal(min, 0);
});

test('updateObelisk moves only transforms, deterministically, and stands still at t = 0', () => {
  const o = createObelisk();
  const before = meshes(o).map((m) => m.material);
  updateObelisk(o, 0);
  const p = obeliskParts(o);
  assert.equal(p.crystal.position.y, 0);
  assert.equal(p.orbit.rotation.y, 0);
  updateObelisk(o, 3.7, 0.5);
  const a = [p.crystal.position.y, p.halo.rotation.y, p.orbit.rotation.y, p.glow.scale.x];
  const o2 = createObelisk();
  updateObelisk(o2, 3.7, 0.5);
  const q = obeliskParts(o2);
  assert.deepEqual(a, [q.crystal.position.y, q.halo.rotation.y, q.orbit.rotation.y, q.glow.scale.x]);
  assert.ok(Math.abs(p.crystal.position.y) <= 0.05);
  // More energy, a bigger glow.
  updateObelisk(o2, 0, 1);
  updateObelisk(o, 0, 0);
  assert.ok(q.glow.scale.x > p.glow.scale.x);
  assert.deepEqual(meshes(o).map((m) => m.material), before);
});

test("the workstation is the mockup's desk: 1.1 x 0.7 tiles, its top at 16 px, the screen facing the unit", () => {
  const ws = createWorkstation('working');
  const top = ws.getObjectByName('state-top') as THREE.Mesh;
  top.geometry.computeBoundingBox();
  const tb = top.geometry.boundingBox!;
  assert.ok(Math.abs(tb.max.x - tb.min.x - DESK.w) < 1e-6 && Math.abs(tb.max.z - tb.min.z - DESK.d) < 1e-6);
  assert.ok(Math.abs(tb.max.y - 16 * PX) < 1e-6);
  // The screen's normal points to the front (+z), where the unit stands, and up a little towards the camera.
  const screen = ws.getObjectByName('screen-panel')!;
  ws.updateMatrixWorld(true);
  const n = new THREE.Vector3(0, 0, 1).transformDirection(screen.matrixWorld);
  assert.ok(n.z > 0.9 && n.y > 0, `screen faces ${n.toArray()}`);
  // The footprint, plinth included, stays close to the mockup's.
  const b = new THREE.Box3().setFromObject(ws.children[0]);
  assert.ok(b.max.x - b.min.x <= DESK.w + 0.15 && b.min.y >= -1e-6);
});

test('setWorkstationState swaps shared palette materials and the screen, nothing else', () => {
  const ws = createWorkstation('idle');
  const top = ws.getObjectByName('state-top') as THREE.Mesh;
  const screen = ws.getObjectByName('screen')!;
  assert.equal(screen.visible, false, 'idle: screen off');
  assert.equal(hex((top.material as THREE.MeshBasicMaterial).color), PALETTE.deskShadow);
  for (const s of ['working', 'needs-you', 'done'] as const) {
    setWorkstationState(ws, s);
    assert.equal(ws.userData.state, s);
    assert.equal(screen.visible, true);
    assert.equal(hex((top.material as THREE.MeshBasicMaterial).color), PALETTE[STATE_KEY[s]], `${s} top`);
    const panel = ws.getObjectByName('screen-panel') as THREE.Mesh;
    assert.equal(hex((panel.material as THREE.MeshBasicMaterial).color), PALETTE[STATE_KEY[s]], `${s} screen`);
    assert.equal(ws.getObjectByName('screen-content')!.visible, true);
  }
  // The working top is the mockup's desk top, #3ee6ff.
  setWorkstationState(ws, 'working');
  assert.equal(hex((top.material as THREE.MeshBasicMaterial).color), '#3ee6ff');
  // Two stations in the same state share every material and geometry.
  const a = meshes(createWorkstation('done'));
  const b = meshes(createWorkstation('done'));
  a.forEach((m, k) => {
    assert.equal(m.material, b[k].material);
    assert.equal(m.geometry, b[k].geometry);
  });
});

test('no paused cue: paused, unknown and any other value look exactly like idle', () => {
  // What a viewer sees: every mesh whose whole ancestry is visible, with its material.
  const look = (o: THREE.Object3D) => {
    const out: [string, THREE.Material | THREE.Material[]][] = [];
    const walk = (n: THREE.Object3D) => {
      if (!n.visible) return;
      if ((n as THREE.Mesh).isMesh) out.push([n.name, (n as THREE.Mesh).material]);
      n.children.forEach(walk);
    };
    walk(o);
    return out;
  };
  const idle = createWorkstation('idle');
  for (const s of ['paused', 'unknown', 'starting', '']) {
    // Created in that state, and switched to it from a lit state.
    const fresh = createWorkstation(s);
    const switched = createWorkstation('needs-you');
    setWorkstationState(switched, s);
    for (const ws of [fresh, switched]) {
      assert.equal(ws.userData.state, 'idle', `${JSON.stringify(s)} is idle`);
      assert.deepEqual(look(ws), look(idle), `${JSON.stringify(s)} looks like idle`);
    }
  }
  // No workstation mesh, in any state, ever uses the palette's paused grey.
  assert.ok(!TECH_CATALOG.some((e) => e.id.includes('paused')), 'no paused catalogue entry');
  const stations = TECH_CATALOG.filter((e) => e.id.startsWith('workstation')).map((e) => e.create());
  for (const s of ['working', 'needs-you', 'done', 'paused', 'idle', 'unknown']) stations.push(createWorkstation(s));
  for (const ws of stations) {
    for (const m of meshes(ws)) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) assert.notEqual(hex((mat as THREE.MeshBasicMaterial).color), PALETTE.paused, `${m.name} uses the paused grey`);
    }
  }
});

test('updateWorkstation: needs-you pulses, the others do not; t = 0 is still', () => {
  const needs = createWorkstation('needs-you');
  const work = createWorkstation('working');
  const scales = [0.1, 0.4, 0.7].map((t) => {
    updateWorkstation(needs, t);
    updateWorkstation(work, t);
    return [needs.getObjectByName('screen')!.scale.x, work.getObjectByName('screen')!.scale.x];
  });
  assert.ok(new Set(scales.map((s) => s[0].toFixed(4))).size > 1, 'needs-you pulses');
  assert.ok(scales.every((s) => s[1] === 1), 'working does not');
  assert.ok(scales.every((s) => s[0] >= 1 && s[0] <= 1.06 + 1e-9));
});

test('conduit runs reach from one point to the other, flat on the ground; pieces fill one tile', () => {
  const from: [number, number] = [5.75, 5.75];
  const to: [number, number] = [3.5, 4.7];
  const run = createConduitRun(from, to);
  run.updateMatrixWorld(true);
  const b = solidBounds(run);
  // Both ends are inside the run's bounds (give or take a socket), and it stays low.
  for (const [x, z] of [from, to]) assert.ok(x >= b.min.x - 1e-6 && x <= b.max.x + 1e-6 && z >= b.min.z - 1e-6 && z <= b.max.z + 1e-6);
  assert.ok(b.max.y < 0.15 && b.min.y > -1e-6);
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const span = Math.hypot(b.max.x - b.min.x, b.max.z - b.min.z);
  assert.ok(span >= length && span <= length + 0.7, `span ${span} for a ${length} run`);
  // Equal lengths share geometry.
  assert.equal(meshes(createConduitRun([0, 0], [2, 0]))[0].geometry, meshes(createConduitRun([1, 1], [1, 3]))[0].geometry);
  // The halfway point.
  assert.deepEqual(pointAlongConduit([0, 0], [2, 4], 0.5).toArray(), [1, 0, 2]);
  assert.deepEqual(pointAlongConduit([0, 0], [2, 4], 7).toArray(), [2, 0, 4]);
  // A straight piece is exactly one tile long; every piece stays inside its tile.
  for (const k of ['straight', 'corner', 'tee', 'cross', 'end'] as const) {
    const pb = solidBounds(createConduit(k));
    assert.ok(pb.max.x <= 0.5 + 1e-6 && pb.min.x >= -0.5 - 1e-6 && pb.max.z <= 0.5 + 1e-6 && pb.min.z >= -0.5 - 1e-6, `${k} inside its tile`);
  }
  const s = solidBounds(createConduit('straight'));
  assert.ok(Math.abs(s.max.x - s.min.x - 1) < 1e-6);
  assert.ok(s.max.z - s.min.z <= CONDUIT.glow + 1e-6);
});
