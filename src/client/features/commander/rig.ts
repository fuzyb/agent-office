/**
 * The commander view's camera, as numbers: where it looks, from which of the four isometric corners,
 * and how much of the floor it takes in. Pure (no three.js, no DOM), so it runs under node in the tests;
 * index.ts puts what `pose` says on an orthographic camera each frame.
 *
 * The angle is the classic 2:1 isometric one: looking down at 30°, so a square tile on the floor is
 * drawn twice as wide as it is tall, from one of its corners (45°, then in 90° steps).
 */

/** How far above the floor the camera looks down from: 30°, which draws a floor tile 2:1. */
export const ELEVATION = Math.PI / 6;
/** How far back along its line of sight the camera stands (meters). It only has to be clear of everything it shows. */
export const DISTANCE = 120;
/** Half the height of the view, in meters of floor seen straight on: the default, and how close and far you can zoom. */
export const SIZE = { start: 14, min: 4, max: 60 } as const;
/** How far from the middle of the map (meters, each way) the view can be panned. */
export const REACH = 180;
/** How fast the view pans, in views a second (a view is SIZE.start meters at the default zoom). */
const PAN_SPEED = 1.3;
/** How quickly what's shown catches up with where you've sent it (1/s); lite mode and reduced motion snap instead. */
const EASE = 12;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Where to put an orthographic camera: its position, the point it looks at, and its frustum's half sizes. */
export interface Pose {
  position: Vec3;
  target: Vec3;
  /** Half the width and height of what it shows, in meters. */
  halfWidth: number;
  halfHeight: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The camera's heading (radians) at 90° step `step`: a corner of the map, 45° round from the axes. */
export function yawOf(step: number): number {
  return Math.PI / 4 + (step * Math.PI) / 2;
}

/**
 * Where the camera wants to be (`want`) and where it is now (`shown`), which eases after it. Panning,
 * zooming and turning change `want`; `update` moves `shown` along, or straight there when `snap`.
 */
export class CommanderRig {
  /** Which corner it looks from: any whole number, a quarter turn each (it isn't wrapped, so turning eases the short way). */
  step = 0;
  private readonly want = { x: 0, y: 0, z: 0, yaw: yawOf(0), size: SIZE.start as number };
  private readonly shown = { x: 0, y: 0, z: 0, yaw: yawOf(0), size: SIZE.start as number };

  /** Looks at (x, y, z) from now on; `snap` puts it straight there. */
  lookAt(p: Vec3, snap = false) {
    this.want.x = clamp(p.x, -REACH, REACH);
    this.want.y = p.y;
    this.want.z = clamp(p.z, -REACH, REACH);
    if (snap) this.snap();
  }

  /** The point it's heading for (what it will look at once it gets there). */
  get target(): Vec3 {
    return { x: this.want.x, y: this.want.y, z: this.want.z };
  }

  /** Half the height of the view it's heading for, in meters. */
  get size(): number {
    return this.want.size;
  }

  /** A quarter turn: +1 one way round the map, -1 the other. */
  rotate(dir: 1 | -1) {
    this.step += dir;
    this.want.yaw = yawOf(this.step);
  }

  /** Zooms by `factor` (above 1 takes in more of the floor), keeping the floor point `around` (an offset from the target, see groundOffset) where it is on screen. */
  zoom(factor: number, around: { x: number; z: number } = { x: 0, z: 0 }) {
    const before = this.want.size;
    const after = clamp(before * factor, SIZE.min, SIZE.max);
    const k = 1 - after / before;
    this.want.size = after;
    this.lookAt({ x: this.want.x + around.x * k, y: this.want.y, z: this.want.z + around.z * k });
  }

  /** Moves the target by (dx, dz) meters on the floor. */
  move(dx: number, dz: number) {
    this.lookAt({ x: this.want.x + dx, y: this.want.y, z: this.want.z + dz });
  }

  /**
   * Pans with the keys for `dt` seconds: `right` and `up` are -1, 0 or 1, along the screen (up the
   * screen is away from the camera, across the floor). Faster the further out you've zoomed.
   */
  pan(right: number, up: number, dt: number) {
    if (!right && !up) return;
    const len = Math.hypot(right, up);
    const step = (PAN_SPEED * this.want.size * dt) / len;
    const a = this.axes(this.want.yaw);
    this.move((a.rx * right + a.fx * up) * step, (a.rz * right + a.fz * up) * step);
  }

  /**
   * The point on the floor (at the target's height) under a point of the screen, as an offset from the
   * target: `nx`, `ny` from -1 to 1 across and up the screen, as normalized device coordinates are.
   */
  groundOffset(nx: number, ny: number, aspect: number): { x: number; z: number } {
    const s = this.shown;
    const a = this.axes(s.yaw);
    // Across the screen is across the floor; up the screen is further away, foreshortened by the elevation.
    const across = nx * s.size * aspect;
    const away = (ny * s.size) / Math.sin(ELEVATION);
    return { x: a.rx * across + a.fx * away, z: a.rz * across + a.fz * away };
  }

  /** Eases what's shown toward what's wanted, over `dt` seconds; `snap` goes straight there. */
  update(dt: number, snap: boolean) {
    if (snap) return this.snap();
    const k = 1 - Math.exp(-EASE * dt);
    const s = this.shown;
    const w = this.want;
    s.x += (w.x - s.x) * k;
    s.y += (w.y - s.y) * k;
    s.z += (w.z - s.z) * k;
    s.yaw += (w.yaw - s.yaw) * k;
    // Zoom eases in proportion, so zooming in feels as quick as zooming out.
    s.size = Math.exp(Math.log(s.size) + (Math.log(w.size) - Math.log(s.size)) * k);
  }

  /** What's shown is what's wanted, now. */
  snap() {
    Object.assign(this.shown, this.want);
  }

  /** Whether what's shown is still catching up. */
  get moving(): boolean {
    const s = this.shown;
    const w = this.want;
    return Math.abs(s.x - w.x) + Math.abs(s.z - w.z) + Math.abs(s.y - w.y) > 0.01 || Math.abs(s.yaw - w.yaw) > 0.001 || Math.abs(s.size / w.size - 1) > 0.001;
  }

  /** Where the camera goes for what's shown now, on a screen `aspect` wide for each unit high. */
  pose(aspect: number): Pose {
    const s = this.shown;
    const flat = Math.cos(ELEVATION) * DISTANCE;
    return {
      position: { x: s.x + Math.sin(s.yaw) * flat, y: s.y + Math.sin(ELEVATION) * DISTANCE, z: s.z + Math.cos(s.yaw) * flat },
      target: { x: s.x, y: s.y, z: s.z },
      halfWidth: s.size * aspect,
      halfHeight: s.size,
    };
  }

  /** Across the screen (r) and up it (f, away from the camera), as directions on the floor, for heading `yaw`. */
  private axes(yaw: number) {
    return { rx: Math.cos(yaw), rz: -Math.sin(yaw), fx: -Math.sin(yaw), fz: -Math.cos(yaw) };
  }
}

/**
 * Which way the view pans this frame, from the pan keys held (each [right, up]) and where the mouse is
 * over a canvas `w` by `h` (panning at the edge, within `edge` pixels): each -1, 0 or 1. Nothing while
 * `paused`: the archipelago overview is over the view, and the floors panel against the right edge (or
 * a key held for it) mustn't drift the floor underneath. Nothing at the edge while dragging, or with the
 * page not focused.
 */
export function panInput(held: Iterable<readonly [number, number]>, mouse: { x: number; y: number } | null, w: number, h: number, edge: number, o: { paused: boolean; dragging: boolean; focused: boolean }): { right: number; up: number } {
  if (o.paused) return { right: 0, up: 0 };
  let right = 0;
  let up = 0;
  for (const [r, u] of held) {
    right += r;
    up += u;
  }
  if (mouse && !o.dragging && o.focused) {
    if (mouse.x < edge) right -= 1;
    else if (mouse.x > w - edge) right += 1;
    if (mouse.y < edge) up += 1;
    else if (mouse.y > h - edge) up -= 1;
  }
  return { right: Math.sign(right), up: Math.sign(up) };
}
