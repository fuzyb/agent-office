// Units walk real routes round the ruins to their stations, and their walking never stands in for a state.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GATE, STATIONS, solids } from '../../scene/layout.js';
import { CLEARANCE, findPath, pathLength, pointAlong, walkable, type Point } from '../../scene/paths.js';
import { REST_DIR, SPEED, arrive, leave, placement, standPoint } from '../../scene/walk.js';

const along = (route: Point[], step = 0.05): Point[] => {
  const out: Point[] = [];
  const L = pathLength(route);
  for (let d = 0; d <= L; d += step) out.push(pointAlong(route, d).at);
  return out;
};

test('every station can be reached from the gate, and back, without touching a solid', () => {
  for (const s of STATIONS) {
    for (const route of [findPath(GATE, s.stand), findPath(s.stand, GATE)]) {
      assert.ok(route.length >= 2, `${s.id}: a route`);
      const pts = along(route);
      const inside = (m: number) => ([x, z]: Point) => solids().some((b) => x > b.i - m && x < b.i + b.w + m && z > b.j - m && z < b.j + b.d + m);
      assert.deepEqual(pts.filter(inside(0)), [], `${s.id}: never inside a solid`);
      // a margin everywhere, except right at the ends: the mockup puts some standing points against a desk
      const [a, b] = [route[0], route[route.length - 1]];
      const away = pts.filter(([x, z]) => Math.hypot(x - a[0], z - a[1]) > 0.4 && Math.hypot(x - b[0], z - b[1]) > 0.4);
      assert.deepEqual(away.filter(inside(CLEARANCE / 2)), [], `${s.id}: clear of every solid on the way`);
    }
  }
});

test('routes go round the obelisk, not through it', () => {
  const route = findPath([4.2, 4.2], [7.4, 7.4]);
  const near = along(route).filter(([x, z]) => Math.abs(x - 5.75) < 0.6 && Math.abs(z - 5.75) < 0.6);
  assert.deepEqual(near, []);
  assert.ok(pathLength(route) > Math.hypot(3.2, 3.2));
});

test('routes are deterministic and pulled straight where the way is clear', () => {
  assert.deepEqual(findPath(GATE, STATIONS[1].stand), findPath(GATE, STATIONS[1].stand));
  const open = findPath([3.5, 5.9], [3.5, 6.4]);
  assert.equal(open.length, 2, 'a clear straight walk has no corners');
});

test('walkable keeps a margin from the solids and the island edge', () => {
  assert.equal(walkable(5.75, 5.75), false, 'the obelisk');
  assert.equal(walkable(0.1, 6), false, 'the edge');
  assert.equal(walkable(4.5, 6.5), true);
});

test('a unit that joins walks in from the gate at a steady pace, then rests facing the viewer', () => {
  const w = arrive('s2', 10);
  const start = placement(w, standPoint('s2'), 10, false);
  assert.equal(start.walking, true);
  assert.ok(Math.hypot(start.at[0] - GATE[0], start.at[1] - GATE[1]) < 0.3);
  const mid = placement(w, standPoint('s2'), 11, false);
  assert.ok(Math.abs(mid.walked - SPEED) < 1e-9);
  const end = placement(w, standPoint('s2'), 10 + w.length / SPEED + 0.01, false);
  assert.equal(end.arrived, true);
  assert.deepEqual(end.at, standPoint('s2'));
  assert.deepEqual(end.dir, REST_DIR);
});

test('with reduced motion a walk is over at once (and still ends exactly at the station)', () => {
  const w = arrive('s5', 0);
  const p = placement(w, standPoint('s5'), 0, true);
  assert.equal(p.arrived, true);
  assert.equal(p.walking, false);
  assert.deepEqual(p.at, standPoint('s5'));
});

test('a unit that leaves walks out by the gate', () => {
  const w = leave(standPoint('s5'), 0);
  assert.equal(w.leaving, true);
  const end = placement(w, standPoint('s5'), 100, false);
  assert.equal(end.arrived, true);
  assert.ok(end.at[1] > GATE[1]);
});
