// Baked flat shading. The mockup lights every box the same way: the top brightest, the face towards the
// viewer's left (+j) a little darker, the face towards the right (+i) darkest (stone #5c5f72 / #4b4d5e /
// #3a3b4a). One fixed light reproduces those ratios, so every shape here (pillars, rock, units, the
// crystal) shares the mockup's light without any real-time lighting. Pure maths, tested.

/** The light: brightness = AMBIENT + DIFFUSE * max(0, n . LIGHT). Top 1.0, +j 0.82, +i 0.63. */
export const AMBIENT = 0.4;
const RAW: [number, number, number] = [0.23, 0.6, 0.42];
export const DIFFUSE = Math.hypot(...RAW);
export const LIGHT: [number, number, number] = [RAW[0] / DIFFUSE, RAW[1] / DIFFUSE, RAW[2] / DIFFUSE];

/** How bright a face with this (unit) normal is, as a factor of its base colour. */
export function brightness(nx: number, ny: number, nz: number): number {
  const d = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
  return AMBIENT + DIFFUSE * Math.max(0, d);
}

/** "#rrggbb" as [r, g, b] in 0..1 (sRGB). */
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** [r, g, b] (sRGB, 0..1) as "#rrggbb". */
export function rgbToHex([r, g, b]: [number, number, number]): string {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** A base colour lit for a face with this normal, in sRGB. */
export function shadeHex(hex: string, nx: number, ny: number, nz: number): string {
  const b = brightness(nx, ny, nz);
  const [r, g, bl] = hexToRgb(hex);
  return rgbToHex([r * b, g * b, bl * b]);
}

/** A small deterministic random generator (mulberry32), so the rock and the stars are the same every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
