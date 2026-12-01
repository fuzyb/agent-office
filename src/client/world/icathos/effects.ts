import * as THREE from 'three';
import type { MapPlan, PropConfig } from '../../../shared/maps';
import { ICATHOS_SIZE } from '../../../shared/maps/icathos-props';
import { effectsMode, type EffectsMode } from './motion';

/*
 * Icathos's ambient effects (I7), after Sky's visual targets: a night sky with drifting nebula wisps,
 * mist drifting slowly under the islands, a soft rim light down each island's edge and a glow beneath
 * it, a halo round the obelisk's crystal (it bobs with the crystal), and energy pulses at the pylons:
 * a halo at each tip and a ring spreading out from each base.
 *
 * Each is one draw call however many islands or pylons there are (instanced, or one mesh): eight in
 * all, and none of them in the toon outline's pass or the shadows'. No post-processing. They're all
 * placed from the map's props, so they sit right whichever shapes or models the islands and pylons
 * are drawn with (world/icathos/assets.ts).
 *
 * The modes (./motion.ts, effectsMode): with reduced motion there are none; in Icathos lite only the
 * still ones are drawn (the sky and the rim light), and they hold still; otherwise all of them, moving.
 */

const CYAN = new THREE.Color('#2fd3e8');
/** How far below the islands' ground the two mist layers drift. */
const MIST_Y = [-17, -27];
/** The sky's radius: inside every camera's far plane (the walk's 320 m, the Commander view's, 120 m back). */
const SKY_RADIUS = 170;

/** An effect's material: drawn without the toon outline (see core/outline.ts), lit by nothing. */
function fxMaterial(params: THREE.ShaderMaterialParameters): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, ...params });
  m.userData.outlineParameters = { visible: false };
  return m;
}

const NOISE = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int k = 0; k < 4; k++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
    return v;
  }
`;

/** One instanced mesh, every copy placed by `at`, with a per-copy phase (`aPhase`) for its shader. */
function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, at: THREE.Matrix4[], name: string): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, at.length));
  at.forEach((mx, i) => m.setMatrixAt(i, mx));
  m.count = at.length;
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(Float32Array.from(at, (_, i) => (i * 2.399) % (Math.PI * 2)), 1));
  // Its copies are spread over the map and some of them move: it's never culled as a whole.
  m.frustumCulled = false;
  m.name = `icathos-fx:${name}`;
  return m;
}

const at = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));

/** The sky: navy deepening downward, with slow blue nebula wisps. A sphere round the map, drawn first. */
function sky(time: THREE.IUniform<number>, centre: THREE.Vector3): THREE.Mesh {
  const mat = fxMaterial({
    side: THREE.BackSide,
    transparent: false,
    depthTest: false,
    uniforms: { uTime: time },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vDir;
      ${NOISE}
      void main() {
        float up = vDir.y * 0.5 + 0.5;
        vec3 col = mix(vec3(0.016, 0.027, 0.06), vec3(0.075, 0.106, 0.19), smoothstep(0.0, 1.0, up));
        vec2 p = vec2(atan(vDir.z, vDir.x) * 2.2, vDir.y * 3.0) + vec2(uTime * 0.004, 0.0);
        float wisp = smoothstep(0.48, 0.9, fbm(p * 1.7)) * smoothstep(0.0, 0.6, 1.0 - abs(vDir.y - 0.1));
        col += vec3(0.08, 0.22, 0.45) * wisp * 1.25;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 16), mat);
  mesh.position.copy(centre);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  mesh.name = 'icathos-fx:sky';
  return mesh;
}

/** A layer of mist under the islands: soft drifting noise, fading out toward its edges. */
function mist(time: THREE.IUniform<number>, centre: THREE.Vector3, y: number, size: number, scale: number, drift: THREE.Vector2): THREE.Mesh {
  const mat = fxMaterial({
    uniforms: { uTime: time, uScale: { value: scale }, uDrift: { value: drift }, uColor: { value: new THREE.Color('#7fb4d6') } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec2 vWorld;
      void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xz; gl_Position = projectionMatrix * viewMatrix * w; }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uScale; uniform vec2 uDrift; uniform vec3 uColor;
      varying vec2 vUv; varying vec2 vWorld;
      ${NOISE}
      void main() {
        float n = fbm(vWorld * uScale + uDrift * uTime);
        float edge = smoothstep(0.5, 0.25, length(vUv - 0.5));
        gl_FragColor = vec4(uColor, smoothstep(0.36, 0.8, n) * 0.5 * edge);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), mat);
  mesh.position.set(centre.x, y, centre.z);
  mesh.name = 'icathos-fx:mist';
  return mesh;
}

/** The islands' rim light: a cyan glow hanging from each island's edge, brightest at the top. One instanced box frame. */
function rims(time: THREE.IUniform<number>, islands: THREE.Matrix4[]): THREE.InstancedMesh {
  // A frame round the 2 by 2 square (the islands' frame), 3 m deep, open top and bottom.
  const geo = new THREE.CylinderGeometry(Math.SQRT2 * 1.006, Math.SQRT2 * 0.96, 3, 4, 1, true).rotateY(Math.PI / 4).translate(0, -1.5, 0);
  const mat = fxMaterial({
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: time, uColor: { value: CYAN } },
    vertexShader: /* glsl */ `
      attribute float aPhase; uniform float uTime;
      varying float vDown; varying float vPulse;
      void main() {
        vDown = 1.0 - uv.y;
        vPulse = 0.75 + 0.25 * sin(uTime * 0.8 + aPhase);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying float vDown; varying float vPulse;
      void main() { gl_FragColor = vec4(uColor, pow(1.0 - vDown, 1.6) * 0.75 * vPulse); }
    `,
  });
  return instanced(geo, mat, islands, 'rim');
}

/** The glow beneath each island: a soft cyan pool of light under its rock. */
function underGlow(time: THREE.IUniform<number>, islands: THREE.Matrix4[]): THREE.InstancedMesh {
  const geo = new THREE.PlaneGeometry(3.6, 3.6).rotateX(-Math.PI / 2).translate(0, -9, 0);
  const mat = fxMaterial({
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: time, uColor: { value: CYAN } },
    vertexShader: /* glsl */ `
      attribute float aPhase; uniform float uTime;
      varying vec2 vUv; varying float vPulse;
      void main() { vUv = uv; vPulse = 0.8 + 0.2 * sin(uTime * 0.5 + aPhase); gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying vec2 vUv; varying float vPulse;
      void main() { float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(uColor, pow(max(0.0, 1.0 - r), 1.8) * 0.45 * vPulse); }
    `,
  });
  return instanced(geo, mat, islands, 'under-glow');
}

/**
 * A camera-facing halo at each of `at`, `size` across, pulsing at its own phase. One instanced quad.
 * It's cut away with what it glows on (the Commander view's cutaway clips the scene above a height):
 * the only effect that stands that high.
 */
function halos(time: THREE.IUniform<number>, at: THREE.Matrix4[], size: number, rate: number, name: string): THREE.InstancedMesh {
  const mat = fxMaterial({
    blending: THREE.AdditiveBlending,
    clipping: true,
    uniforms: { uTime: time, uColor: { value: CYAN }, uSize: { value: size }, uRate: { value: rate } },
    vertexShader: /* glsl */ `
      attribute float aPhase; uniform float uTime; uniform float uSize; uniform float uRate;
      varying vec2 vUv; varying float vPulse;
      #include <clipping_planes_pars_vertex>
      void main() {
        vPulse = 0.65 + 0.35 * sin(uTime * uRate + aPhase);
        // Clipped where its middle is, so a halo goes with its tip whole, not sliced across.
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #include <clipping_planes_vertex>
        vec4 centre = mvPosition;
        centre.xy += position.xy * uSize * (0.9 + 0.15 * vPulse);
        vUv = uv;
        gl_Position = projectionMatrix * centre;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying vec2 vUv; varying float vPulse;
      #include <clipping_planes_pars_fragment>
      void main() {
        #include <clipping_planes_fragment>
        float r = length(vUv - 0.5) * 2.0;
        gl_FragColor = vec4(uColor, pow(max(0.0, 1.0 - r), 2.0) * 0.8 * vPulse);
      }
    `,
  });
  return instanced(new THREE.PlaneGeometry(1, 1), mat, at, name);
}

/** A ring of light spreading out from the foot of each pylon and fading, over and over, each at its own phase. */
function pulseRings(time: THREE.IUniform<number>, at: THREE.Matrix4[]): THREE.InstancedMesh {
  const geo = new THREE.RingGeometry(0.86, 1, 40).rotateX(-Math.PI / 2).translate(0, 0.04, 0);
  const mat = fxMaterial({
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: time, uColor: { value: CYAN } },
    vertexShader: /* glsl */ `
      attribute float aPhase; uniform float uTime;
      varying float vAge;
      void main() {
        vAge = fract(uTime * 0.28 + aPhase / 6.2832);
        vec3 p = position;
        p.xz *= mix(0.6, 3.2, vAge);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying float vAge;
      void main() { gl_FragColor = vec4(uColor, (1.0 - vAge) * (1.0 - vAge) * 0.7); }
    `,
  });
  return instanced(geo, mat, at, 'pylon-ring');
}

export interface Effects {
  group: THREE.Group;
  /** Moves them on (and shows what the mode allows): `t` is the map's clock, in seconds. */
  update(t: number): void;
}

/**
 * Puts up the effects for `plan`'s islands and pylons, and a halo on the obelisk's crystal (`gem`,
 * which it rides with as it bobs), into the map's `group`. Their materials go in `owned`, freed with
 * the map (their geometry is, with everything else in the group).
 */
export function icathosEffects(plan: MapPlan, group: THREE.Group, gem: THREE.Object3D | null, owned: THREE.Material[]): Effects {
  const props = (plan.config?.props ?? []) as PropConfig[];
  const b = plan.bounds;
  const centre = new THREE.Vector3((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
  const time: THREE.IUniform<number> = { value: 0 };
  // Each island across the hall as it stands (its width along x and length along z), whatever way it's turned.
  const islands = props.filter((p) => p.kind === 'island').map((p) => at(p.x, 0, p.z, (p.width ?? 10) / 2, 1, (p.length ?? 10) / 2));
  const pylons = props.filter((p) => p.kind === 'pylon');
  const tips = pylons.map((p) => at(p.x, ICATHOS_SIZE.pylon.height * (p.scale ?? 1) - 0.3, p.z));
  const feet = pylons.map((p) => at(p.x, 0, p.z, ICATHOS_SIZE.pylon.radius * (p.scale ?? 1)));
  const mistSize = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 2.4;

  const fx = new THREE.Group();
  fx.name = 'icathos-fx';
  // The still ones (lite draws only these), then the moving ones.
  const still = [sky(time, centre), rims(time, islands)];
  const moving: THREE.Object3D[] = [
    mist(time, centre, MIST_Y[0], mistSize, 0.045, new THREE.Vector2(0.06, 0.035)),
    mist(time, centre, MIST_Y[1], mistSize * 1.2, 0.028, new THREE.Vector2(-0.04, 0.05)),
    underGlow(time, islands),
    halos(time, tips, 2.4, 2.1, 'pylon-halo'),
    pulseRings(time, feet),
  ];
  fx.add(...still, ...moving);
  // The crystal's halo rides on the crystal itself, so it bobs with it (and doesn't turn: it faces you).
  let crystalHalo: THREE.InstancedMesh | null = null;
  if (gem) {
    crystalHalo = halos(time, [new THREE.Matrix4()], 3.2, 1.3, 'crystal-halo');
    gem.add(crystalHalo);
    moving.push(crystalHalo);
  }
  for (const o of [...still, ...moving]) {
    o.castShadow = false;
    o.receiveShadow = false;
    // Nothing to click on: a click goes through them (the sky most of all) to what's behind.
    o.raycast = () => {};
    owned.push((o as THREE.Mesh).material as THREE.Material);
  }
  group.add(fx);

  let mode: EffectsMode | null = null;
  return {
    group: fx,
    update(t) {
      const now = effectsMode();
      if (now !== mode) {
        mode = now;
        fx.visible = now !== 'off';
        if (crystalHalo) crystalHalo.visible = now === 'full';
        for (const o of moving) o.visible = now === 'full';
      }
      // In lite the still ones hold still: the clock stops.
      if (now === 'full') time.value = t;
    },
  };
}
