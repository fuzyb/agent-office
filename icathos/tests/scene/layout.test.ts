// The citadel's layout is the mockup's: its island, ruins, arch, six workstations and obelisk.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARCH, GATE, OBELISK, PILLARS, STATIONS, WALL, islandTiles, onIsland, solids } from '../../scene/layout.js';

test("the island is the mockup's: 12 x 12 tiles kept within (i-5.5)^2 + (j-5.5)^2 <= 38", () => {
  let expected = 0;
  let moss = 0;
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) if ((i - 5.5) ** 2 + (j - 5.5) ** 2 <= 38) {
    expected++;
    if ((i * 7 + j * 3) % 9 === 0) moss++;
  }
  const tiles = islandTiles();
  assert.equal(tiles.length, expected);
  assert.equal(tiles.filter((t) => t.kind === 'moss').length, moss);
  assert.ok(!tiles.some((t) => t.i === 0 && t.j === 0), 'corners are cut');
});

test("the ruins, arch and wall are at the mockup's positions and heights", () => {
  assert.deepEqual(
    PILLARS.map((p) => [p.i, p.j, p.h]),
    [
      [1.2, 3.5, 120],
      [1.2, 7.5, 70],
      [3.5, 1.2, 140],
      [8, 1, 60],
      [10, 4, 130],
      [10, 8, 90],
    ],
  );
  assert.deepEqual([ARCH.left.i, ARCH.left.j, ARCH.left.h, ARCH.right.i, ARCH.right.j], [6.2, 10.2, 110, 8.6, 10.2]);
  assert.deepEqual([ARCH.lintel.w, ARCH.lintel.h, ARCH.lintel.z0], [3.1, 18, 110]);
  assert.deepEqual([WALL.i, WALL.j, WALL.w, WALL.d, WALL.h], [2.4, 9.4, 1.6, 0.6, 26]);
  assert.deepEqual([OBELISK.i, OBELISK.j, OBELISK.height], [5.75, 5.75, 190]);
});

test("six workstations, s1 to s6, with the mockup's desks, conduit sockets and standing points", () => {
  assert.deepEqual(
    STATIONS.map((s) => s.id),
    ['s1', 's2', 's3', 's4', 's5', 's6'],
  );
  assert.deepEqual(STATIONS[0].desk, { i: 3, j: 4, w: 1.1, d: 0.7, h: 16, z0: 0 });
  assert.deepEqual(STATIONS[0].socket, [3.5, 4.7]);
  assert.deepEqual(STATIONS[0].stand, [3.5, 5.9]);
  assert.deepEqual(STATIONS[5].desk.i, 7.6);
});

test('every standing point and the gate are on the island and clear of every solid', () => {
  const inside = (p: [number, number]) => solids().some((s) => p[0] > s.i && p[0] < s.i + s.w && p[1] > s.j && p[1] < s.j + s.d);
  for (const s of STATIONS) {
    assert.ok(onIsland(...s.stand), `${s.id} stands on the island`);
    assert.ok(!inside(s.stand), `${s.id}'s standing point is clear`);
  }
  assert.ok(onIsland(...GATE));
  assert.ok(!inside(GATE));
});
