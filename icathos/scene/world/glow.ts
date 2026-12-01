// Soft glows: one radial-gradient texture, used on additive sprites and ground discs.
import * as THREE from 'three';

let shared: THREE.Texture | null = null;

/** A white radial falloff, tinted per use by the material's colour. */
export function glowTexture(): THREE.Texture {
  if (shared) return shared;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('icathos: no 2D canvas for the glow texture');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  shared = new THREE.CanvasTexture(canvas);
  shared.colorSpace = THREE.SRGBColorSpace;
  return shared;
}

/** An additive glow material in one colour. */
export function glowMaterial(color: string, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    map: glowTexture(),
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

/** A glow lying flat on the ground, radius r (world units), centred at (x, y, z). */
export function groundGlow(x: number, y: number, z: number, r: number, color: string, opacity: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(r * 2, r * 2), glowMaterial(color, opacity));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, y, z);
  m.renderOrder = 2;
  return m;
}

/** A glow that always faces the camera, size s (world units). */
export function spriteGlow(color: string, opacity: number, s: number): THREE.Sprite {
  const sp = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  sp.scale.set(s, s, 1);
  sp.renderOrder = 3;
  return sp;
}
