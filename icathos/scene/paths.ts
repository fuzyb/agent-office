// Walking routes on the island: A* over a fine grid that keeps a unit's width clear of every solid (pillars,
// desks, the arch, the wall, rubble, the obelisk's plinth) and of the island's edge, then pulled straight
// wherever the way is clear. Pure and deterministic, tested.
import { GRID, OBELISK, onIsland, solids, type Prism } from './layout.js';

export type Point = [number, number];

/** Grid cells per tile. */
const RES = 4;
/** How far a unit's centre stays from anything solid. */
export const CLEARANCE = 0.3;

const obeliskPlinth: Prism = { i: OBELISK.i - 0.65, j: OBELISK.j - 0.65, w: 1.3, d: 1.3, h: 14, z0: 0 };

/** Whether a unit can stand at (x, z). */
export function walkable(x: number, z: number, blockers: Prism[] = [...solids(), obeliskPlinth]): boolean {
  // on the island, with a margin from its staircase edge
  const c = CLEARANCE;
  for (const [dx, dz] of [
    [-c, -c],
    [c, -c],
    [-c, c],
    [c, c],
  ]) {
    const px = x + dx;
    const pz = z + dz;
    if (px < 0 || pz < 0 || px >= GRID || pz >= GRID || !onIsland(Math.floor(px), Math.floor(pz))) return false;
  }
  return !blockers.some((b) => x > b.i - c && x < b.i + b.w + c && z > b.j - c && z < b.j + b.d + c);
}

const N = GRID * RES;
let cache: Uint8Array | null = null;
function grid(): Uint8Array {
  if (cache) return cache;
  const g = new Uint8Array(N * N);
  const blockers = [...solids(), obeliskPlinth];
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) g[a * N + b] = walkable((a + 0.5) / RES, (b + 0.5) / RES, blockers) ? 1 : 0;
  return (cache = g);
}

const cellOf = (p: Point): [number, number] => [Math.min(N - 1, Math.max(0, Math.floor(p[0] * RES))), Math.min(N - 1, Math.max(0, Math.floor(p[1] * RES)))];
const centre = (a: number, b: number): Point => [(a + 0.5) / RES, (b + 0.5) / RES];

/** The nearest walkable cell to a point (searching outwards ring by ring). */
function nearestFree(p: Point): [number, number] | null {
  const g = grid();
  const [a0, b0] = cellOf(p);
  for (let r = 0; r < N; r++) {
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (let a = a0 - r; a <= a0 + r; a++) {
      for (let b = b0 - r; b <= b0 + r; b++) {
        if (Math.max(Math.abs(a - a0), Math.abs(b - b0)) !== r || a < 0 || b < 0 || a >= N || b >= N || !g[a * N + b]) continue;
        const [cx, cz] = centre(a, b);
        const d = (cx - p[0]) ** 2 + (cz - p[1]) ** 2;
        if (d < bestD) [best, bestD] = [[a, b], d];
      }
    }
    if (best) return best;
  }
  return null;
}

/** Whether a straight walk from a to b stays walkable. */
export function clearLine(a: Point, b: Point): boolean {
  const g = grid();
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(len * RES * 2));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const [ca, cb] = cellOf([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    if (!g[ca * N + cb]) return false;
  }
  return true;
}

/**
 * A route from `from` to `to`: the two points themselves (or the nearest places a unit can stand) and the
 * corners between them. Returns [from, to] if no route exists, so a unit never freezes.
 */
export function findPath(from: Point, to: Point): Point[] {
  const g = grid();
  const s = nearestFree(from);
  const t = nearestFree(to);
  if (!s || !t) return [from, to];
  const key = (a: number, b: number) => a * N + b;
  const goal = key(...t);
  const open = new Map<number, number>([[key(...s), 0]]);
  const gScore = new Map<number, number>([[key(...s), 0]]);
  const came = new Map<number, number>();
  const h = (k: number) => Math.hypot(Math.floor(k / N) - t[0], (k % N) - t[1]);
  const fScore = new Map<number, number>([[key(...s), h(key(...s))]]);
  while (open.size) {
    // the open cell with the lowest f (ties broken by key, so routes are deterministic)
    let cur = -1;
    let best = Infinity;
    for (const k of open.keys()) {
      const f = fScore.get(k)!;
      if (f < best || (f === best && k < cur)) [cur, best] = [k, f];
    }
    if (cur === goal) break;
    open.delete(cur);
    const ca = Math.floor(cur / N);
    const cb = cur % N;
    for (let da = -1; da <= 1; da++) {
      for (let db = -1; db <= 1; db++) {
        if (!da && !db) continue;
        const na = ca + da;
        const nb = cb + db;
        if (na < 0 || nb < 0 || na >= N || nb >= N || !g[key(na, nb)]) continue;
        if (da && db && (!g[key(ca + da, cb)] || !g[key(ca, cb + db)])) continue; // no corner cutting
        const nk = key(na, nb);
        const tentative = gScore.get(cur)! + (da && db ? Math.SQRT2 : 1);
        if (tentative < (gScore.get(nk) ?? Infinity)) {
          came.set(nk, cur);
          gScore.set(nk, tentative);
          fScore.set(nk, tentative + h(nk));
          open.set(nk, tentative);
        }
      }
    }
  }
  if (!came.has(goal) && goal !== key(...s)) return [from, to];
  const cells: Point[] = [];
  for (let k: number | undefined = goal; k !== undefined; k = came.get(k)) cells.unshift(centre(Math.floor(k / N), k % N));
  // pull the string: keep only the corners a straight walk cannot skip
  const raw: Point[] = [from, ...cells, to];
  const out: Point[] = [raw[0]];
  let anchor = 0;
  for (let i = 2; i < raw.length; i++) {
    if (!clearLine(raw[anchor], raw[i])) {
      out.push(raw[i - 1]);
      anchor = i - 1;
    }
  }
  out.push(raw[raw.length - 1]);
  return out;
}

/** A route's length in tiles. */
export function pathLength(p: Point[]): number {
  let d = 0;
  for (let i = 1; i < p.length; i++) d += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return d;
}

/** The point `dist` tiles along a route, and the direction of travel there. */
export function pointAlong(p: Point[], dist: number): { at: Point; dir: Point; done: boolean } {
  let left = dist;
  for (let i = 1; i < p.length; i++) {
    const seg = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (left < seg && seg > 0) {
      const t = left / seg;
      return { at: [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t], dir: [(p[i][0] - p[i - 1][0]) / seg, (p[i][1] - p[i - 1][1]) / seg], done: false };
    }
    left -= seg;
  }
  const n = p.length;
  const last = p[n - 1];
  const prev = p[Math.max(0, n - 2)];
  const seg = Math.hypot(last[0] - prev[0], last[1] - prev[1]) || 1;
  return { at: [last[0], last[1]], dir: [(last[0] - prev[0]) / seg, (last[1] - prev[1]) / seg], done: true };
}
