// The fixed isometric projection, taken from the approved command-map mockup (Main.dc.html):
//   P(i, j, z) = [720 + (i - j) * 34, 250 + (i + j) * 17 - z]   on a 1440 x 900 artboard,
// where (i, j) are tile coordinates and z is a height in artboard pixels.
//
// In the 3D world a tile is one unit: world x = i, world z = j, world y = up. An orthographic camera at
// 45 degrees of azimuth and 30 degrees of elevation reproduces that 2:1 projection exactly, at S artboard
// pixels per world unit in the view plane. Pure maths, no Three.js, so it is tested directly.

/** The mockup's artboard. */
export const ARTBOARD = { width: 1440, height: 900 } as const;
/** P(0, 0, 0) on the artboard. */
export const ORIGIN = { x: 720, y: 250 } as const;
/** Half a tile's width and height on the artboard. */
export const HALF_W = 34;
export const HALF_H = 17;

/** Camera elevation: 30 degrees gives the 2:1 tile. */
export const ELEVATION = Math.PI / 6;
/** Artboard pixels per world unit in the camera's view plane: HALF_W = S * cos(45deg). */
export const S = HALF_W * Math.SQRT2;
/** Artboard pixels per world unit of height: S * cos(elevation). */
export const ZPX = S * Math.cos(ELEVATION);

/** The mockup's projection, P(i, j, z), on the artboard. */
export function project(i: number, j: number, z = 0): [number, number] {
  return [ORIGIN.x + (i - j) * HALF_W, ORIGIN.y + (i + j) * HALF_H - z];
}

/** A height in artboard pixels (the mockup's z) as world units. */
export function heightToWorld(px: number): number {
  return px / ZPX;
}

/** A tile coordinate and artboard height as a world position [x, y, z]. */
export function toWorld(i: number, j: number, zPx = 0): [number, number, number] {
  return [i, heightToWorld(zPx), j];
}

/** Unit vector from the camera's target towards the camera. */
export function cameraDirection(): [number, number, number] {
  const a = Math.cos(ELEVATION) / Math.SQRT2;
  return [a, Math.sin(ELEVATION), a];
}

/**
 * The ground point the camera looks at: the one the mockup draws at the artboard's centre
 * (P(t, t) = (720, 450)), so the island sits where the mockup puts it.
 */
export function cameraTarget(): [number, number, number] {
  const t = (ARTBOARD.height / 2 - ORIGIN.y) / (2 * HALF_H);
  return [t, 0, t];
}

export interface Frustum {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Screen pixels per artboard pixel. */
  scale: number;
}

/**
 * The orthographic frustum for a viewport, in world units. Like the mockup's SVG
 * (preserveAspectRatio="xMidYMid slice"), the artboard covers the viewport and stays centred, so the
 * scene lines up with the mockup at any size.
 */
export function frustumFor(width: number, height: number): Frustum {
  const scale = Math.max(width / ARTBOARD.width, height / ARTBOARD.height);
  const halfW = width / scale / 2 / S;
  const halfH = height / scale / 2 / S;
  return { left: -halfW, right: halfW, top: halfH, bottom: -halfH, scale };
}

/** Where an artboard point lands in a viewport of this size (the same "slice" fit). */
export function artboardToViewport(x: number, y: number, width: number, height: number): [number, number] {
  const { scale } = frustumFor(width, height);
  return [(x - ARTBOARD.width / 2) * scale + width / 2, (y - ARTBOARD.height / 2) * scale + height / 2];
}
