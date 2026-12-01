// Icathos (shared/maps/icathos.ts): three floating islands, the walkways between them, and the sky
// round them that nobody walks into. Every seat is on an island and every worker can walk to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NavGrid, pathLength, type Rect } from '../src/shared/nav.js';
import { checkCustomMaps, mapChoices, planOf } from '../src/shared/maps/index.js';
import { ICATHOS, voidsAround } from '../src/shared/maps/icathos.js';
import { icathosFootprint } from '../src/shared/maps/icathos-props.js';

const ground = (kind: string): Rect[] =>
  ICATHOS.props!.filter((p) => p.kind === kind).map((p) => [p.x - p.width! / 2, p.x + p.width! / 2, p.z - p.length! / 2, p.z + p.length! / 2]);
const ISLANDS = ground('island');
const WALKABLE = [...ISLANDS, ...ground('bridge')];
const onGround = (x: number, z: number, rects = WALKABLE) => rects.some(([x0, x1, z0, z1]) => x > x0 && x < x1 && z > z0 && z < z1);

test('Icathos is a built-in map to pick, in its own style, with three islands', () => {
  const plan = planOf('icathos');
  assert.equal(plan.id, 'icathos');
  assert.equal(plan.style, 'icathos');
  assert.ok(mapChoices().some((c) => c.id === 'icathos' && !c.custom));
  assert.equal(ISLANDS.length, 3);
  for (const kind of ['arch', 'obelisk', 'pylon']) assert.ok(ICATHOS.props!.some((p) => p.kind === kind), `it has a placeholder ${kind}`);
});

test('the sky round the islands covers everything that is not ground, and nothing that is', () => {
  const plan = planOf('icathos');
  const voids = voidsAround(plan.bounds, WALKABLE);
  const b = plan.bounds;
  for (let x = b.minX + 0.25; x < b.maxX; x += 0.5) {
    for (let z = b.minZ + 0.25; z < b.maxZ; z += 0.5) {
      const open = voids.some(([x0, x1, z0, z1]) => x > x0 && x < x1 && z > z0 && z < z1);
      assert.equal(open, !onGround(x, z), `(${x}, ${z}) is ${open ? 'sky' : 'ground'}`);
    }
  }
  // The map's voids are those.
  assert.deepEqual(
    ICATHOS.props!.filter((p) => p.kind === 'void').map((p) => icathosFootprint(p)!.rect),
    voids,
  );
});

test('every seat, the arch, the line and the herald are on an island', () => {
  const plan = planOf('icathos');
  for (const d of plan.byId.values()) assert.ok(onGround(d.x, d.z, ISLANDS), `${d.id} (${d.label}) is on an island`);
  for (const s of plan.lineup) assert.ok(onGround(s.x, s.z, ISLANDS));
  assert.ok(onGround(plan.door.x, plan.door.z, ISLANDS));
  assert.ok(onGround(plan.spawn.x, plan.spawn.z, ISLANDS));
  assert.ok(plan.herald && onGround(plan.herald.x, plan.herald.z, ISLANDS));
  // Workers sit on both desk isles, and the board agents and the meeting are on the Command isle.
  const isle = (x: number, z: number) => ISLANDS.findIndex(([x0, x1, z0, z1]) => x > x0 && x < x1 && z > z0 && z < z1);
  assert.deepEqual(new Set(plan.desks.map((d) => isle(d.x, d.z))), new Set([1, 2]));
  assert.deepEqual(new Set([...plan.stations, ...plan.meeting].map((d) => isle(d.x, d.z))), new Set([0]));
});

test('on Icathos every worker can walk from its seat to the arch and the line, over the walkways and never off an edge', () => {
  const plan = planOf('icathos');
  const nav = new NavGrid(plan.bounds, plan.obstacles!);
  for (const spot of plan.lineup) assert.ok(nav.walkable(spot.x, spot.z), `the line's spot at (${spot.x}, ${spot.z}) is clear`);
  const clear = (way: [number, number][], skip: number, what: string) => {
    for (let i = skip + 1; i < way.length; i++) {
      const [x0, z0] = way[i - 1];
      const [x1, z1] = way[i];
      const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.2);
      for (let k = 0; k <= n; k++) {
        const x = x0 + ((x1 - x0) * k) / n;
        const z = z0 + ((z1 - z0) * k) / n;
        assert.ok(nav.walkable(x, z), `${what} walks into something at (${x.toFixed(2)}, ${z.toFixed(2)})`);
        assert.ok(onGround(x, z), `${what} walks off the ground at (${x.toFixed(2)}, ${z.toFixed(2)})`);
      }
    }
  };
  for (const d of plan.byId.values()) {
    for (const to of [plan.door, ...plan.lineup]) {
      const way = nav.wayFrom(d, [to.x, to.z]);
      assert.ok(way.length > 1, `${d.id} has a way to (${to.x}, ${to.z})`);
      clear(way, 1, `${d.id} going`);
      assert.ok(pathLength(way) < 3 * Math.hypot(to.x - d.x, to.z - d.z) + 15, `${d.id} doesn't go the long way round`);
    }
  }
});

test('a map of your own can extend Icathos and keeps its seats', () => {
  const [mine] = checkCustomMaps([{ file: 'mine.json', json: { id: 'mine', name: 'My isles', extends: 'icathos', lineup: null } }]);
  assert.ok(mine.config, mine.error);
  assert.deepEqual(planOf('mine', [mine]).desks, planOf('icathos').desks);
});
