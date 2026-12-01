// Shared materials and the light that makes them look like the mockup.
//
// Every asset draws with a handful of materials, one per palette colour and kind, created once and reused by
// every factory call (so 20 pillars still share one stone material, and one shader program). Lit materials
// are flat Lambert (cheap, no specular); glows are unlit.
//
// The mockup shades every box the same way: the top face brightest, the face towards the viewer's left (+j,
// world +z) darker, the face to the right (+i, world +x) darkest. For carved stone it gives #5c5f72, #4b4d5e and
// #3a3b4a. createIsoLights() is one ambient and one directional light whose ratios reproduce exactly that, so a
// material coloured with the mockup's top-face colour comes out with the mockup's side colours too, and slanted
// faces (broken tops, rock, hoods) fall in between. No shadows: the fixed camera never needs them.
import * as THREE from 'three';
import { PALETTE, type PaletteKey } from './palette.js';

/** "#rrggbb" sRGB to linear [r, g, b]. */
export function hexToLinear(hex: string): [number, number, number] {
  const c = new THREE.Color(hex); // Color stores linear components (ColorManagement converts from sRGB)
  return [c.r, c.g, c.b];
}

function linearRatio(face: string, top: string): number {
  const f = hexToLinear(face);
  const t = hexToLinear(top);
  return (f[0] / t[0] + f[1] / t[1] + f[2] / t[2]) / 3;
}

/**
 * How bright each visible face is, as a factor of the material colour in linear light, measured from the
 * mockup's pillar: top #5c5f72, left #4b4d5e, right #3a3b4a.
 */
export const FACE_LIGHT = {
  top: 1,
  left: linearRatio(PALETTE.stoneLight, PALETTE.stoneTop),
  right: linearRatio(PALETTE.stoneShadow, PALETTE.stoneTop),
} as const;

/** Light every face gets, including the ones facing away (seen only on the preview's turntable). */
export const AMBIENT = 0.2;

/** The directional part: brightness(n) = AMBIENT + max(0, n . DIRECT), in world axes (x = i, y = up, z = j). */
export const DIRECT: readonly [number, number, number] = [FACE_LIGHT.right - AMBIENT, FACE_LIGHT.top - AMBIENT, FACE_LIGHT.left - AMBIENT];

/** The predicted brightness of a face with this unit normal under createIsoLights(). */
export function faceBrightness(nx: number, ny: number, nz: number): number {
  return AMBIENT + Math.max(0, nx * DIRECT[0] + ny * DIRECT[1] + nz * DIRECT[2]);
}

/**
 * The scene's light: add it once to any scene that shows these assets. Lambert divides by pi, so the
 * intensities carry a factor of pi to make the top face exactly its material colour.
 */
export function createIsoLights(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'icathos-iso-lights';
  g.add(new THREE.AmbientLight(0xffffff, Math.PI * AMBIENT));
  const strength = Math.hypot(...DIRECT);
  const sun = new THREE.DirectionalLight(0xffffff, Math.PI * strength);
  sun.position.set(DIRECT[0] / strength, DIRECT[1] / strength, DIRECT[2] / strength).multiplyScalar(50);
  sun.target.position.set(0, 0, 0);
  g.add(sun, sun.target);
  return g;
}

export type MaterialKind = 'lit' | 'glow' | 'holo';

const cache = new Map<string, THREE.Material>();

/**
 * The shared material for a palette colour:
 * - `lit`: flat Lambert, for stone, rock, cloth and metal;
 * - `glow`: unlit, the colour at full strength (conduits, runes, status rings, the crystal's core);
 * - `holo`: unlit, additive and translucent (screens, beams, halos), drawn after the solids.
 */
export function material(key: PaletteKey, kind: MaterialKind = 'lit'): THREE.Material {
  const id = `${kind}:${key}`;
  let m = cache.get(id);
  if (m) return m;
  const color = PALETTE[key];
  if (kind === 'lit') {
    m = new THREE.MeshLambertMaterial({ color, flatShading: true });
  } else if (kind === 'glow') {
    m = new THREE.MeshBasicMaterial({ color });
  } else {
    m = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }
  m.name = `icathos/${id}`;
  m.userData.paletteKey = key;
  m.userData.kind = kind;
  cache.set(id, m);
  return m;
}

/** Every shared material made so far (for tests and for disposing the kit). */
export function sharedMaterials(): THREE.Material[] {
  return [...cache.values()];
}
