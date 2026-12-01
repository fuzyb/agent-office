// A hooded unit, after the mockup's: a cloak in its provider's colour tapering to a hood, a dark face, a
// visor and a ring on the ground in its state's colour, and a thin band in its role's colour.
// Dimensions are the mockup's (36 px tall, 22 px wide at the hem, the ring 32 x 14 px), in world units.
import * as THREE from 'three';
import { heightToWorld } from '../iso.js';
import { PALETTE, PROVIDER_COLOR, type Provider } from '../palette.js';
import { bakedMaterial, shadeGeometry } from './mesh.js';

export const UNIT_HEIGHT = heightToWorld(36);
const HEM = 0.24;

/** The role band's colour. Roles are free text in the contract; an unlisted role gets a neutral band. */
export const ROLE_COLOR: Record<string, string> = {
  chief: '#f2c14e',
  builder: '#3ee6ff',
  developer: '#3ee6ff',
  reviewer: '#a66bff',
  designer: '#ff8fc7',
};
export const ROLE_COLOR_OTHER = '#9aa0b8';

export function roleColor(role: string): string {
  return ROLE_COLOR[role.trim().toLowerCase()] ?? ROLE_COLOR_OTHER;
}

export interface UnitMesh {
  root: THREE.Group;
  /** What bobs and turns while walking. */
  body: THREE.Group;
  ring: THREE.Mesh;
  ringGlow: THREE.Mesh;
  visor: THREE.Mesh;
  hitbox: THREE.Mesh;
  /** The state's colour on the ring and visor, or null for a unit with no shown state (no ring, a dim visor). */
  setStateColor(hex: string | null): void;
  setSelected(on: boolean): void;
}

/** A lathe profile: hem, waist, shoulders, then the hood to its point. */
function cloakGeometry(): THREE.BufferGeometry {
  const H = UNIT_HEIGHT;
  const pts = [
    [0.0, 0],
    [HEM, 0],
    [HEM * 0.93, H * 0.12],
    [HEM * 0.72, H * 0.42],
    [HEM * 0.6, H * 0.6],
    [HEM * 0.66, H * 0.68], // the hood's rim
    [HEM * 0.6, H * 0.8],
    [HEM * 0.36, H * 0.93],
    [0.0, H],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(pts, 9);
}

export function createUnitMesh(provider: Provider, role: string): UnitMesh {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  // the cloak, lit by the scene's fixed light; the base colour is chosen so its left side is the mockup's cloak colour
  const cloakHex = PROVIDER_COLOR[provider];
  const base = new THREE.Color(cloakHex).multiplyScalar(1 / 0.82).getHexString();
  const cloak = new THREE.Mesh(shadeGeometry(cloakGeometry(), `#${base}`), bakedMaterial());
  body.add(cloak);

  // the role band round the cloak
  const band = new THREE.Mesh(new THREE.CylinderGeometry(HEM * 0.8, HEM * 0.86, 0.035, 9, 1, true), new THREE.MeshBasicMaterial({ color: roleColor(role) }));
  band.position.y = UNIT_HEIGHT * 0.3;
  body.add(band);

  // the face in the hood's opening, and the visor across it (it faces +x+z, towards the camera, at rest)
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.105, 10, 8), new THREE.MeshBasicMaterial({ color: '#1a1c28' }));
  face.scale.set(1, 1, 0.55);
  face.position.set(0, UNIT_HEIGHT * 0.75, 0.085);
  body.add(face);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.045, 0.02), new THREE.MeshBasicMaterial({ color: '#3ee6ff' }));
  visor.position.set(0, UNIT_HEIGHT * 0.78, 0.15);
  body.add(visor);

  // a soft shadow and the state ring on the ground
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.3, 20), new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.35, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.006;
  root.add(shadow);
  const ringMat = new THREE.MeshBasicMaterial({ color: '#3ee6ff', transparent: true, opacity: 0.95, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.31, 0.345, 40), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.01;
  ring.renderOrder = 3;
  root.add(ring);
  const ringGlow = new THREE.Mesh(new THREE.RingGeometry(0.27, 0.42, 40), new THREE.MeshBasicMaterial({ color: '#3ee6ff', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  ringGlow.rotation.x = -Math.PI / 2;
  ringGlow.position.y = 0.011;
  ringGlow.renderOrder = 3;
  root.add(ringGlow);

  // an invisible, generous target for clicks
  const hitbox = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, UNIT_HEIGHT + 0.3, 8), new THREE.MeshBasicMaterial({ visible: false }));
  hitbox.position.y = (UNIT_HEIGHT + 0.3) / 2;
  root.add(hitbox);

  let selected = false;
  return {
    root,
    body,
    ring,
    ringGlow,
    visor,
    hitbox,
    setStateColor(hex) {
      ring.visible = hex !== null;
      ringGlow.visible = hex !== null;
      if (hex !== null) {
        ringMat.color.set(hex);
        (ringGlow.material as THREE.MeshBasicMaterial).color.set(hex);
      }
      // no shown state: a dim visor in the palette's #3a3c4c, the same colour Art's asset kit uses (#25, #28)
      (visor.material as THREE.MeshBasicMaterial).color.set(hex ?? PALETTE.stoneAlt);
    },
    setSelected(on) {
      if (on === selected) return;
      selected = on;
      ring.geometry.dispose();
      ring.geometry = on ? new THREE.RingGeometry(0.3, 0.37, 40) : new THREE.RingGeometry(0.31, 0.345, 40);
      (ringGlow.material as THREE.MeshBasicMaterial).opacity = on ? 0.45 : 0;
    },
  };
}
