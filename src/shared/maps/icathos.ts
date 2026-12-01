import type { Rect } from '../nav.js';
import type { MapConfig, PropConfig } from './types.js';

/*
 * Icathos: three floating islands of ruins in deep space, joined by walkways. Workers arrive through
 * the ruin arch at the back of the Command isle, where the obelisk beacon stands (workers waiting on
 * you line up in front of it), the boards stand along its edges with the board agents at their
 * lecterns, and the meeting table and the gong are. They walk over the walkways to their desks on
 * the West and East isles, sixteen to an isle.
 *
 * This is the blockout (grey placeholder shapes, see world/icathos/assets.ts): the real models take
 * their places later without anything here moving. It's all data, like the castle and the station:
 * moving something is changing a number here, or a map of your own that `extends: 'icathos'`.
 *
 * The Command isle is to the north (-z); the desk isles south of it (+z), west (-x) and east (+x).
 */

const W = 48;
const L = 60;
const H = 14;

/** Walkable ground, as [minX, maxX, minZ, maxZ]: the three islands, then the walkways between them. */
const COMMAND: Rect = [-14, 14, -28, -3];
const WEST: Rect = [-22, -2, 4, 27];
const EAST: Rect = [2, 22, 4, 27];
const ISLANDS = [COMMAND, WEST, EAST];
/**
 * How each island is turned. Its model (island.glb) has ruined walls along two edges, -x and -z as it
 * comes: turned, they stand on each island's outer sides, off the walkways and clear of the walkable
 * ground (the Command isle's north and west, the West isle's west and south, the East isle's east and south).
 */
const ISLAND_TURNS = [0, Math.PI / 2, Math.PI];
/** The walkways overlap each island a little, so there's no seam to trip on. */
const BRIDGES: Rect[] = [
  [-9.5, -6.5, -3.5, 4.5],
  [6.5, 9.5, -3.5, 4.5],
];

const mid = (r: Rect) => ({ x: (r[0] + r[1]) / 2, z: (r[2] + r[3]) / 2, width: r[1] - r[0], length: r[3] - r[2] });

/**
 * Everything in the hall that isn't ground (`ground`): open sky, fenced off so nobody walks off an
 * island. The hall's cut into cells along every edge of the ground, and the cells off it are joined
 * along each row.
 */
export function voidsAround(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, ground: readonly Rect[]): Rect[] {
  const xs = [...new Set([bounds.minX, bounds.maxX, ...ground.flatMap((r) => [r[0], r[1]])])].filter((x) => x >= bounds.minX && x <= bounds.maxX).sort((a, b) => a - b);
  const zs = [...new Set([bounds.minZ, bounds.maxZ, ...ground.flatMap((r) => [r[2], r[3]])])].filter((z) => z >= bounds.minZ && z <= bounds.maxZ).sort((a, b) => a - b);
  const onGround = (x: number, z: number) => ground.some((r) => x > r[0] && x < r[1] && z > r[2] && z < r[3]);
  const out: Rect[] = [];
  for (let j = 0; j < zs.length - 1; j++) {
    let run: Rect | null = null;
    for (let i = 0; i < xs.length - 1; i++) {
      const open = !onGround((xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2);
      if (open && run) run[1] = xs[i + 1];
      else if (open) run = [xs[i], xs[i + 1], zs[j], zs[j + 1]];
      else if (run) {
        out.push(run);
        run = null;
      }
    }
    if (run) out.push(run);
  }
  return out;
}

const BOUNDS = { minX: -W / 2, maxX: W / 2, minZ: -L / 2, maxZ: L / 2 };
/** The boards stand along the Command isle's long edges, west and east, facing in. */
const BOARD_X = 12.6;
const BOARDS_Z = [-21, -15];
const LECTERN_X = 10.4;

const props: PropConfig[] = [
  ...ISLANDS.map((r, i) => ({ kind: 'island', ...mid(r), rotY: ISLAND_TURNS[i] })),
  ...BRIDGES.map((r) => ({ kind: 'bridge', ...mid(r) })),
  ...voidsAround(BOUNDS, [...ISLANDS, ...BRIDGES]).map((r) => ({ kind: 'void', ...mid(r) })),
  // The arch workers come in by, at the back of the Command isle, facing in over it.
  { kind: 'arch', x: 0, z: -26.5, rotY: 0 },
  { kind: 'obelisk', x: 0, z: -16 },
  // Pylons: the Command isle's corners, and each desk isle's.
  ...[-12.6, 12.6].flatMap((x) => [-26.6, -4.4].map((z) => ({ kind: 'pylon', x, z }))),
  ...[WEST, EAST].flatMap((r) => [r[0] + 1.2, r[1] - 1.2].flatMap((x) => [r[2] + 1.2, r[3] - 1.2].map((z) => ({ kind: 'pylon', x, z })))),
  { kind: 'gong', x: 7.5, z: -9.5, rotY: -Math.PI / 2 },
];

export const ICATHOS: MapConfig = {
  id: 'icathos',
  name: 'Icathos',
  icon: '🏝️',
  description:
    'Floating islands of ancient ruins in deep space. Workers arrive through the ruin arch on the Command isle, where the obelisk beacon stands and the boards are, and cross the walkways to their desks on the West and East isles. (Sandstone and rune-teal models by Higgsfield, for Sky.)',
  style: 'icathos',
  hall: { width: W, length: L, height: H },
  // Far enough in from the arch that the camera behind you is clear of it.
  spawn: { x: 0, z: -20, rotY: 0 },
  door: { x: 0, z: -24.8 },
  throne: null,
  herald: { x: 3.6, z: -23, rotY: -0.5, name: 'Keeper of the Arch', says: 'Speak to me to summon a new worker', ask: 'What should they work on?', button: 'Summon them' },
  // In front of the obelisk, facing it.
  lineup: { x: 0, z: -13.6, rotY: Math.PI, step: [0, 1.3], count: 5 },
  // Rows of desks, one side each (a desk's plinth is as deep as a two-sided table), the workers facing
  // their isle's outer walls. Listed West, East, West…, so the first workers fill both isles.
  tables: [0, 1, 2, 3].flatMap((row) =>
    [-1, 1].map((side) => ({ name: `${side < 0 ? 'West' : 'East'} isle, row ${row + 1}`, x: side * (7 + row * 4), z: 16, length: 8, width: 2, seats: 4, sides: 'inner' as const })),
  ),
  stations: {
    issues: { x: -LECTERN_X, z: BOARDS_Z[0], rotY: -Math.PI / 2 },
    queue: { x: -LECTERN_X, z: BOARDS_Z[1], rotY: -Math.PI / 2 },
    pulls: { x: LECTERN_X, z: BOARDS_Z[0], rotY: Math.PI / 2 },
  },
  // The meeting table, west of the middle of the Command isle, its head toward the obelisk's side.
  council: { x: -6.5, z: -8.5, rotY: Math.PI / 2 },
  boards: {
    issues: { x: -BOARD_X, y: 2.6, z: BOARDS_Z[0], rotY: Math.PI / 2, width: 4, height: 2.4 },
    queue: { x: -BOARD_X, y: 2.6, z: BOARDS_Z[1], rotY: Math.PI / 2, width: 4, height: 2.4 },
    pulls: { x: BOARD_X, y: 2.6, z: BOARDS_Z[0], rotY: -Math.PI / 2, width: 4, height: 2.4 },
    services: { x: BOARD_X, y: 2.6, z: BOARDS_Z[1], rotY: -Math.PI / 2, width: 4, height: 2.4 },
  },
  props,
  agents: { outfit: 'none', ageMinutes: 0 },
  // The plan's sandstone, cyan glow and navy space, for what's built in code (the obelisk, the walkways,
  // boards and lecterns), to sit with the models' own textures.
  palette: { stone: '#d8c39a', floor: '#a88a5e', trim: '#6e5a3e', glow: '#2fd3e8', deck: '#1c1b29' },
  dungeon: null,
  airlock: null,
  sendHome: null,
};
