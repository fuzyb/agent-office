// The maps lab, for checking a built-in map by eye and by the numbers (Vite dev only, it isn't built:
// http://localhost:5173/lab/maps.html). Each map is put up by its style's own builder (world/styles.ts),
// lit by its own mood, with workers seated and laptops open the way features/workers/views.ts does it,
// so what it shows is what the office shows. Query params:
//   map=<id>             castle, station or icathos (the default)
//   workers=<n>          how many workers sit down, at the plan's desks in order (default 20)
//   cam=iso|eye          iso (the default): an orthographic 2:1 isometric camera over the map, like the
//                        Commander view; eye: a perspective camera at head height
//   x=, z=               what the camera looks at (default the middle of the map)
//   size=<m>             iso: how many meters the view is tall (default fits the whole map)
//   rot=<radians>        iso: which way round it looks from (default π/4, from the south-east)
//   yaw=, dist=          eye: which way it looks, and how far back from (x, z) it stands
//   frames=<n>           how many frames to time before it says it's ready (default 240)
//   icathos=lite         Icathos lite (see world/icathos/motion.ts)
//   shadows=0            no shadow pass (to tell its draw calls from the scene's)
//   fx=0                 Icathos without its ambient effects (world/icathos/effects.ts), to tell theirs from the rest
// Once it has timed its frames, window.__ready holds its draw calls, triangles and frame times.

import * as THREE from 'three';
import { OutlineEffect } from 'three/examples/jsm/effects/OutlineEffect.js';
import { floorPalette } from '../../shared/floors';
import { planOf } from '../../shared/maps';
import { noOutline } from '../core/outline';
import { Laptop } from '../features/workers/laptop';
import { Worker } from '../world/character';
import { BUILDERS } from '../world/styles';
import { ready } from './stage';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
const plan = planOf(q.get('map') ?? 'icathos');
const canvas = document.getElementById('c') as HTMLCanvasElement;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = q.get('shadows') !== '0';
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.info.autoReset = false;
const effect = new OutlineEffect(renderer, { defaultThickness: 0.0032, defaultColor: [0.17, 0.18, 0.26] });

const scene = new THREE.Scene();
scene.background = new THREE.Color('#bfe3ff');
scene.fog = new THREE.Fog('#bfe3ff', 80, 300);
const hemi = new THREE.HemisphereLight('#fff5e6', '#c9a27a', 1.5);
const ambient = new THREE.AmbientLight('#ffffff', 0.5);
const sun = new THREE.DirectionalLight('#fff1d6', 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 160 });
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.03;
sun.position.set(-20, 50, 25);
scene.add(hemi, ambient, sun, sun.target);

const world = BUILDERS[plan.style as keyof typeof BUILDERS](plan);
noOutline(world.group);
scene.add(world.group);
world.setLook(floorPalette(0));
world.setProjectName('Icathos HQ');
world.setBeanbags(new Set());

// Workers at their desks, as views.ts seats them.
const seated: { model: Worker; laptop: Laptop; at: THREE.Vector3 }[] = [];
const seats = [...plan.desks, ...plan.overflow].slice(0, num('workers', 20));
if (seats.length > plan.desks.length) world.setBeanbags(new Set(seats.slice(plan.desks.length).map((d) => d.id)));
const COLORS = ['#ff8a5b', '#4f86f7', '#06d6a0', '#ef476f', '#ffd166', '#9d4edd', '#00b4d8', '#f77f00'];
seats.forEach((d, i) => {
  const desk = world.desks.get(d.id)!;
  desk.vacancy.visible = false;
  const model = new Worker(`Worker ${i + 1}`, COLORS[i % COLORS.length]);
  desk.seatAnchor.add(model.root);
  model.setStatus('working', false);
  const laptop = new Laptop(world.device);
  desk.laptopAnchor.add(laptop.root);
  noOutline(desk.group);
  seated.push({ model, laptop, at: new THREE.Vector3(d.x, 0, d.z) });
});

// The camera.
const b = plan.bounds;
const look = new THREE.Vector3(num('x', (b.minX + b.maxX) / 2), 0, num('z', (b.minZ + b.maxZ) / 2));
const aspect = innerWidth / innerHeight;
let camera: THREE.Camera;
if ((q.get('cam') ?? 'iso') === 'iso') {
  // 2:1 isometric: looking down at atan(1/2) from the horizontal, round at `rot`.
  const size = num('size', Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 0.85);
  const ortho = new THREE.OrthographicCamera((-size * aspect) / 2, (size * aspect) / 2, size / 2, -size / 2, 0.1, 600);
  const rot = num('rot', Math.PI / 4);
  const pitch = Math.atan(0.5);
  ortho.position.copy(look).add(new THREE.Vector3(Math.sin(rot) * Math.cos(pitch), Math.sin(pitch), Math.cos(rot) * Math.cos(pitch)).multiplyScalar(200));
  ortho.lookAt(look);
  camera = ortho;
} else {
  const eye = new THREE.PerspectiveCamera(55, aspect, 0.05, 600);
  const yaw = num('yaw', 0);
  const dist = num('dist', 6);
  eye.position.set(look.x + Math.sin(yaw) * dist, 1.7 + dist * 0.25, look.z + Math.cos(yaw) * dist);
  eye.lookAt(look.x, 1, look.z);
  camera = eye;
}
const camPos = new THREE.Vector3();
camera.getWorldPosition(camPos);

const near = world.terminals?.near;
let t = 0;
const lights = { sun, hemi, ambient, scene };
function frame(dt: number) {
  t += dt;
  world.update(t, dt, []);
  if (q.get('fx') === '0') world.group.getObjectByName('icathos-fx')?.removeFromParent();
  world.mood?.(lights, 1, t, camPos);
  for (const s of seated) {
    s.model.update(dt, t);
    // Measured on the ground, as views.ts does.
    const distance = Math.hypot(s.at.x - camPos.x, s.at.z - camPos.z);
    s.laptop.update(dt, undefined, distance, near === undefined || distance < near);
  }
  renderer.info.reset();
  effect.render(scene, camera);
}

// Time it: real frames, as the browser gives them.
const frames = num('frames', 240);
const times: number[] = [];
const cpu: number[] = [];
let last = performance.now();
let calls = 0;
let triangles = 0;
function tick(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const start = performance.now();
  frame(dt);
  cpu.push(performance.now() - start);
  times.push(dt * 1000);
  calls = renderer.info.render.calls;
  triangles = renderer.info.render.triangles;
  if (times.length < frames) requestAnimationFrame(tick);
  else {
    // The first frames compile shaders: they're left out.
    const steady = times.slice(30).sort((a, b) => a - b);
    const work = cpu.slice(30).sort((a, b) => a - b);
    const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    let screens = 0;
    for (const s of seated) s.laptop.root.traverse((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).material instanceof THREE.MeshBasicMaterial && ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).map && o.visible && screens++);
    ready({
      map: plan.id,
      workers: seated.length,
      camera: q.get('cam') ?? 'iso',
      shadows: renderer.shadowMap.enabled,
      drawCalls: calls,
      triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      screensDrawn: screens,
      // The map's own meshes drawn in the main pass, by what they're part of (workers' seats left out).
      mapMeshes: (() => {
        const by: Record<string, number> = {};
        const seatsOf = new Set(seated.map((x) => x.model.root.parent?.parent));
        for (const top of world.group.children) {
          if (!top.visible || seatsOf.has(top)) continue;
          let n = 0;
          top.traverseVisible((o) => {
            const m = o as THREE.Mesh;
            if ((m.isMesh || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) && (Array.isArray(m.material) ? true : m.material?.visible !== false)) n++;
          });
          const key = top.name || top.type;
          if (n) by[key] = (by[key] ?? 0) + n;
        }
        return by;
      })(),
      frameMs: { avg: +avg(steady).toFixed(2), p95: +steady[Math.floor(steady.length * 0.95)].toFixed(2) },
      fps: +(1000 / avg(steady)).toFixed(1),
      cpuMsPerFrame: { avg: +avg(work).toFixed(2), p95: +work[Math.floor(work.length * 0.95)].toFixed(2) },
      gpu: (() => {
        const gl = renderer.getContext();
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      })(),
    });
  }
}
requestAnimationFrame(tick);
