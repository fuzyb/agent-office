// The citadel's layout, from the mockup's renderVals(): the island's tiles, the ruins, the arch, the six
// workstations, the obelisk and its conduits. Positions are in tiles (i, j) and heights in artboard pixels,
// exactly as the mockup gives them. Pure data, tested.

/** The island is a 12 x 12 grid, keeping the tiles within this squared distance of its centre. */
export const GRID = 12;
export const ISLAND_CENTER = 5.5;
export const ISLAND_R2 = 38;

export interface Tile {
  i: number;
  j: number;
  kind: 'stone' | 'stone-alt' | 'moss';
}

export function onIsland(i: number, j: number): boolean {
  const d = (i - ISLAND_CENTER) ** 2 + (j - ISLAND_CENTER) ** 2;
  return d <= ISLAND_R2;
}

/** The island's tiles, with the mockup's moss pattern and stone checkerboard. */
export function islandTiles(): Tile[] {
  const tiles: Tile[] = [];
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      if (!onIsland(i, j)) continue;
      const moss = (i * 7 + j * 3) % 9 === 0;
      tiles.push({ i, j, kind: moss ? 'moss' : (i + j) % 2 ? 'stone-alt' : 'stone' });
    }
  }
  return tiles;
}

/** A box on the island: corner (i, j), footprint w x d tiles, height h and base z0 in artboard pixels. */
export interface Prism {
  i: number;
  j: number;
  w: number;
  d: number;
  h: number;
  z0: number;
}

const pillar = (i: number, j: number, h: number): Prism => ({ i, j, w: 0.7, d: 0.7, h, z0: 0 });

/** The ruined pillars standing round the island's rim. */
export const PILLARS: Prism[] = [
  pillar(1.2, 3.5, 120),
  pillar(1.2, 7.5, 70),
  pillar(3.5, 1.2, 140),
  pillar(8, 1, 60),
  pillar(10, 4, 130),
  pillar(10, 8, 90),
];

/** The arch at the front of the island: its two pillars and the lintel across them. It is the gate units come and go by. */
export const ARCH = {
  left: pillar(6.2, 10.2, 110),
  right: pillar(8.6, 10.2, 110),
  lintel: { i: 6.2, j: 10.2, w: 3.1, d: 0.7, h: 18, z0: 110 } satisfies Prism,
};

/** The low broken wall at the left front. */
export const WALL: Prism = { i: 2.4, j: 9.4, w: 1.6, d: 0.6, h: 26, z0: 0 };

export interface Station {
  id: string;
  /** The desk's box. */
  desk: Prism;
  /** The point its conduit reaches (the desk's front edge). */
  socket: [number, number];
  /** Where its unit stands to work. */
  stand: [number, number];
}

const DESKS: [number, number][] = [
  [3, 4],
  [3, 7],
  [7.2, 3],
  [8.2, 6.4],
  [4.8, 8.6],
  [7.6, 8.4],
];
const STATION_POINTS: [number, number][] = [
  [3.5, 5],
  [3.5, 8],
  [7.7, 4],
  [8.7, 7.4],
  [5.3, 9.6],
  [8.1, 9.4],
];

/** The six workstations, s1 to s6, in the mockup's order. */
export const STATIONS: Station[] = DESKS.map(([i, j], n) => {
  const [si, sj] = STATION_POINTS[n];
  return {
    id: `s${n + 1}`,
    desk: { i, j, w: 1.1, d: 0.7, h: 16, z0: 0 },
    socket: [si, sj - 0.3],
    stand: [si, sj + 0.9],
  };
});

/** The crystal obelisk at the citadel's heart. Its height and widths are the mockup's, in artboard pixels. */
export const OBELISK = { i: 5.75, j: 5.75, height: 190, shoulder: 160, halfWidth: 18, shoulderHalfWidth: 10 } as const;

/** Where units arrive and leave: under the arch. */
export const GATE: [number, number] = [7.75, 10.9];

/** Fallen blocks and rubble: decoration only, kept clear of every walking route. */
export const RUBBLE: Prism[] = [
  { i: 2.1, j: 3.0, w: 0.45, d: 0.35, h: 12, z0: 0 },
  { i: 4.6, j: 1.4, w: 0.5, d: 0.4, h: 9, z0: 0 },
  { i: 10.3, j: 6.2, w: 0.4, d: 0.5, h: 10, z0: 0 },
  { i: 9.4, j: 9.6, w: 0.35, d: 0.35, h: 8, z0: 0 },
  { i: 1.6, j: 6.0, w: 0.4, d: 0.4, h: 7, z0: 0 },
];

/**
 * The war table, where units gather for a stand-up (the spec: "the Chief runs stand-ups at the war table"). The mockup
 * has none, so this is SCENE-LOCAL placement: just behind the obelisk on the right, the open floor where it overlaps
 * nothing, its seats are walkable, every desk is still reachable from the gate, and no pillar stands in front of it
 * (tests/scene/standups.test.ts). Its centre is (i, j) + (w, d) / 2 = (5.25, 3.25).
 */
export const WAR_TABLE: Prism = { i: 4.55, j: 2.85, w: 1.4, d: 0.8, h: 18, z0: 0 };

/**
 * Where units stand at the war table, head first: the head at the +i end, then two on each long side, then the far
 * end. A stand-up's seats are taken in its own order (the contract's: the head of the table first).
 */
export const TABLE_SEATS: readonly [number, number][] = (() => {
  const ci = WAR_TABLE.i + WAR_TABLE.w / 2;
  const cj = WAR_TABLE.j + WAR_TABLE.d / 2;
  const side = WAR_TABLE.d / 2 + 0.5;
  const end = WAR_TABLE.w / 2 + 0.55;
  return [
    [ci + end, cj],
    [ci + 0.35, cj + side],
    [ci + 0.35, cj - side],
    [ci - 0.35, cj + side],
    [ci - 0.35, cj - side],
    [ci - end, cj],
  ];
})();

/** Every solid box on the island: what units walk round. */
export function solids(): Prism[] {
  return [...PILLARS, ARCH.left, ARCH.right, WALL, ...STATIONS.map((s) => s.desk), WAR_TABLE, ...RUBBLE];
}
