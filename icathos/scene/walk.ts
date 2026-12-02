// Where each unit is, over time. A unit already at its station when the map opens is simply there; one that
// joins walks in from the gate; one whose station changes walks across; one that leaves walks out by the
// gate and is gone. Movement is never a state: a unit's state (and its ring and station) comes from the
// feed alone. With reduced motion every walk finishes at once. Pure, tested.
import { GATE, STATIONS } from './layout.js';
import { findPath, pathLength, pointAlong, type Point } from './paths.js';

/** Walking speed, tiles per second. */
export const SPEED = 1.5;

export interface Walk {
  route: Point[];
  start: number;
  length: number;
  /** Walking out of the citadel: the unit is removed when it gets there. */
  leaving: boolean;
}

export interface Placement {
  at: Point;
  /** Direction of travel (or the way it faces at rest). */
  dir: Point;
  walking: boolean;
  /** Distance walked so far, for the gait. */
  walked: number;
  arrived: boolean;
}

/** Where a unit stands to work at a station; units with no station wait inside the gate. */
export function standPoint(station: string | null): Point {
  const s = STATIONS.find((x) => x.id === station);
  return s ? [s.stand[0], s.stand[1]] : [GATE[0], GATE[1] - 1.3];
}

/** At rest, units face the viewer (the camera looks from +i, +j), as in the mockup. */
export const REST_DIR: Point = [Math.SQRT1_2, Math.SQRT1_2];

export function walkTo(from: Point, to: Point, now: number, leaving = false): Walk {
  const route = findPath(from, to);
  return { route, start: now, length: pathLength(route), leaving };
}

export function arrive(station: string | null, now: number): Walk {
  return walkTo([GATE[0], GATE[1]], standPoint(station), now);
}

export function leave(from: Point, now: number): Walk {
  return walkTo(from, [GATE[0], GATE[1] + 0.6], now, true);
}

/** `restDir`: the way it faces once there (the viewer, or the war table for a unit at a stand-up). */
export function placement(w: Walk | null, rest: Point, now: number, reducedMotion: boolean, restDir: Point = REST_DIR): Placement {
  if (!w) return { at: rest, dir: restDir, walking: false, walked: 0, arrived: true };
  const walked = reducedMotion ? w.length : Math.max(0, (now - w.start) * SPEED);
  const p = pointAlong(w.route, walked);
  if (p.done || walked >= w.length) return { at: p.at, dir: w.leaving ? p.dir : restDir, walking: false, walked: w.length, arrived: true };
  return { at: p.at, dir: p.dir, walking: true, walked, arrived: false };
}

/** The unit direction from a point to the war table's centre (how a unit stands at a stand-up). */
export function facing(from: Point, to: Point): Point {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const n = Math.hypot(dx, dz);
  return n > 1e-6 ? [dx / n, dz / n] : REST_DIR;
}
