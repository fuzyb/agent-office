/**
 * The archipelago's layout and what it says about each floor, from the floors the office sends
 * everyone (FloorInfo: who's there and what they're up to). Pure: no three.js, no DOM, so the tests run
 * it under node.
 *
 * Every floor is an island. They're laid out in a sunflower spiral, the first floor in the middle, each
 * a little further out than the last, so any number of floors fits with none on top of another. An
 * island is bigger the more workers it has. Bridges join each island to its nearest neighbours, like a
 * tree that reaches every one (so there's always a way across) without a web of crossings.
 */
import type { FloorInfo } from '../../../shared/protocol';

/** How far apart neighbouring islands are, at the least (meters), and how big one is with nobody on it. */
export const SPACING = 26;
export const BASE_RADIUS = 6;
/** The most islands there are (the instanced meshes are made this big): floors past it aren't shown as islands. */
export const MAX_ISLANDS = 64;
/** How much bigger an island grows for each worker it has, and the most it grows. */
const PER_WORKER = 0.55;
const MAX_RADIUS = 13;
/** The golden angle: each island turns this far round from the last, so they never line up. */
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** What a floor's beacon, label and list row say about it. */
export type FloorState = 'cloning' | 'needs-you' | 'working' | 'idle' | 'empty';

export interface Island {
  floor: FloorInfo;
  x: number;
  z: number;
  /** Half its width (meters). */
  radius: number;
  state: FloorState;
}

/** What a floor is up to, for its beacon and its row: being cloned, someone waiting on you, workers at it, workers resting, or nobody. */
export function stateOf(f: Pick<FloorInfo, 'cloning' | 'workers' | 'busy' | 'waiting'>): FloorState {
  if (f.cloning) return 'cloning';
  if (f.waiting > 0) return 'needs-you';
  if (f.busy > 0) return 'working';
  if (f.workers > 0) return 'idle';
  return 'empty';
}

/** How each state reads, and its colour (the Icathos palette: cyan for work, lavender for rest, red only for what needs you). */
export const STATE: Record<FloorState, { label: string; color: string }> = {
  cloning: { label: 'Cloning', color: '#8d93a8' },
  'needs-you': { label: 'Needs you', color: '#ef476f' },
  working: { label: 'Working', color: '#2fd3e8' },
  idle: { label: 'Idle', color: '#c9b8ff' },
  empty: { label: 'Empty', color: '#5c5c63' },
};

/** How big an island is for `workers` workers. */
export function radiusFor(workers: number): number {
  return Math.min(MAX_RADIUS, BASE_RADIUS + Math.sqrt(Math.max(0, workers)) * PER_WORKER * 2);
}

/**
 * Every floor's island, in the order the floors come (the building's order), the first `max` of them:
 * what the scene draws, and what the labels are put over (so the two never disagree on how many).
 */
export function layOut(floors: readonly FloorInfo[], max = MAX_ISLANDS): Island[] {
  return floors.slice(0, max).map((floor, i) => {
    // The sunflower: the i-th seed at radius ∝ √i, turned by the golden angle each time.
    const r = SPACING * Math.sqrt(i) * 1.15;
    const a = i * GOLDEN;
    return { floor, x: Math.cos(a) * r, z: Math.sin(a) * r, radius: radiusFor(floor.workers), state: stateOf(floor) };
  });
}

/**
 * The bridges: pairs of islands (by index) that together join every island, each as short as can be
 * (a minimum spanning tree, Prim's: there are only ever a handful of floors).
 */
export function bridges(islands: readonly Pick<Island, 'x' | 'z'>[]): [number, number][] {
  const n = islands.length;
  if (n < 2) return [];
  const inTree = new Array<boolean>(n).fill(false);
  const best = new Array<number>(n).fill(Infinity);
  const from = new Array<number>(n).fill(-1);
  best[0] = 0;
  const out: [number, number][] = [];
  for (let step = 0; step < n; step++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!inTree[i] && (u < 0 || best[i] < best[u])) u = i;
    inTree[u] = true;
    if (from[u] >= 0) out.push([from[u], u]);
    for (let v = 0; v < n; v++) {
      if (inTree[v]) continue;
      const d = Math.hypot(islands[u].x - islands[v].x, islands[u].z - islands[v].z);
      if (d < best[v]) {
        best[v] = d;
        from[v] = u;
      }
    }
  }
  return out;
}

/** The middle of every island and how far out they reach, to frame them all. */
export function extent(islands: readonly Pick<Island, 'x' | 'z' | 'radius'>[]): { x: number; z: number; reach: number } {
  if (!islands.length) return { x: 0, z: 0, reach: BASE_RADIUS };
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const i of islands) {
    minX = Math.min(minX, i.x - i.radius);
    maxX = Math.max(maxX, i.x + i.radius);
    minZ = Math.min(minZ, i.z - i.radius);
    maxZ = Math.max(maxZ, i.z + i.radius);
  }
  return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, reach: Math.max(maxX - minX, maxZ - minZ) / 2 };
}

/** The whole building at a glance: workers, how many are at work, how many wait on you, and floors. */
export function totals(floors: readonly Pick<FloorInfo, 'workers' | 'busy' | 'waiting' | 'cloning'>[]): { workers: number; busy: number; waiting: number; floors: number } {
  let workers = 0;
  let busy = 0;
  let waiting = 0;
  for (const f of floors) {
    workers += f.workers;
    busy += f.busy;
    waiting += f.waiting;
  }
  return { workers, busy, waiting, floors: floors.filter((f) => !f.cloning).length };
}

/**
 * The little figures on an island, at most `max`: one for each worker, those waiting on you first, then
 * those at work, then the rest. Each is the state it's drawn in.
 */
export function figures(f: Pick<FloorInfo, 'workers' | 'busy' | 'waiting'>, max = 12): ('needs-you' | 'working' | 'idle')[] {
  const out: ('needs-you' | 'working' | 'idle')[] = [];
  const waiting = Math.min(f.waiting, f.workers);
  const busy = Math.min(f.busy, f.workers - waiting);
  for (let i = 0; i < f.workers && out.length < max; i++) out.push(i < waiting ? 'needs-you' : i < waiting + busy ? 'working' : 'idle');
  return out;
}

/** A box on the screen (pixels). */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether a label's box is clear of every one of `over` (the floors panel, the hint bar): one under them is hidden, its floor still in the panel. */
export function clearOf(label: Box, over: readonly Box[]): boolean {
  return over.every((b) => label.right <= b.left || label.left >= b.right || label.bottom <= b.top || label.top >= b.bottom);
}
