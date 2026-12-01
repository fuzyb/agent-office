// The asset preview page: every catalogue asset on a turntable at the scene's fixed isometric angle, with its
// triangle and draw-call counts, beside the kit laid out at the mockup's camera.
//
// Query: ?spin=0 starts at the fixed angle, ?clock=manual stops time for screenshots (window.__icathosAssets
// .advance(ms) moves it), ?speed=<rad/s> sets the turntable's speed.
import * as THREE from 'three';
import { CATALOG } from './catalog.js';
import { drawCalls, triangleCount } from './geometry.js';
import { AMBIENT, DIRECT, createIsoLights, faceBrightness, material, sharedMaterials } from './materials.js';
import { PALETTE, type PaletteKey } from './palette.js';
import { createVignette } from './vignette.js';

declare global {
  interface Window {
    __icathosAssets?: {
      ready: boolean;
      advance: (ms: number) => void;
      setSpin: (on: boolean) => void;
      stats: () => { drawCalls: number; triangles: number; materials: number; assets: number };
    };
  }
}

const query = new URLSearchParams(location.search);
const manual = query.get('clock') === 'manual';
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let spin = query.get('spin') !== '0' && !reduced;
const speed = Number(query.get('speed') ?? 0.45);

/** From the camera's target towards the camera: 45 degrees round, 30 degrees up (the mockup's 2:1 tiles). */
const VIEW_DIR = new THREE.Vector3(Math.cos(Math.PI / 6) / Math.SQRT2, Math.sin(Math.PI / 6), Math.cos(Math.PI / 6) / Math.SQRT2);

interface View {
  el: HTMLElement;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  subject: THREE.Object3D;
  turntable: boolean;
  /** View-space extent of the subject (over a whole turn, for turntables). */
  extent: { x0: number; x1: number; y0: number; y1: number };
  /** Pixels kept clear: top, right, bottom, left. */
  pad: [number, number, number, number];
}

/** The subject's extent seen along VIEW_DIR; for a turntable, of the cylinder it sweeps. */
function measure(subject: THREE.Object3D, turntable: boolean): View['extent'] {
  const box = new THREE.Box3().setFromObject(subject);
  const cam = new THREE.OrthographicCamera();
  cam.position.copy(VIEW_DIR).multiplyScalar(100);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const pts: THREE.Vector3[] = [];
  if (turntable) {
    let r = 0;
    for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) r = Math.max(r, Math.hypot(x, z));
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      for (const y of [box.min.y, box.max.y]) pts.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
    }
  } else {
    // Every vertex, through every instance: a tight fit for a fixed view.
    subject.updateMatrixWorld(true);
    const local = new THREE.Matrix4();
    const world = new THREE.Matrix4();
    subject.traverse((c) => {
      const m = c as THREE.InstancedMesh;
      if (!m.isMesh) return;
      const pos = m.geometry.getAttribute('position');
      const count = m.isInstancedMesh ? m.count : 1;
      for (let k = 0; k < count; k++) {
        if (m.isInstancedMesh) world.multiplyMatrices(m.matrixWorld, (m.getMatrixAt(k, local), local));
        else world.copy(m.matrixWorld);
        for (let n = 0; n < pos.count; n++) pts.push(new THREE.Vector3().fromBufferAttribute(pos, n).applyMatrix4(world));
      }
    });
  }
  const e = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const p of pts) {
    p.applyMatrix4(cam.matrixWorldInverse);
    e.x0 = Math.min(e.x0, p.x);
    e.x1 = Math.max(e.x1, p.x);
    e.y0 = Math.min(e.y0, p.y);
    e.y1 = Math.max(e.y1, p.y);
  }
  return e;
}

/** Frames the extent in the element's rectangle, leaving the padding clear, at one scale for x and y. */
function frame(v: View, w: number, h: number): void {
  const [pt, pr, pb, pl] = v.pad;
  const aw = Math.max(10, w - pl - pr);
  const ah = Math.max(10, h - pt - pb);
  const cw = v.extent.x1 - v.extent.x0;
  const ch = v.extent.y1 - v.extent.y0;
  const s = Math.min(aw / cw, ah / ch);
  const cx = (v.extent.x0 + v.extent.x1) / 2;
  const cy = (v.extent.y0 + v.extent.y1) / 2;
  const c = v.camera;
  c.left = cx - (pl + aw / 2) / s;
  c.right = c.left + w / s;
  c.top = cy + (pt + ah / 2) / s;
  c.bottom = c.top - h / s;
  c.updateProjectionMatrix();
}

function makeView(el: HTMLElement, subject: THREE.Object3D, turntable: boolean, pad: View['pad']): View {
  const scene = new THREE.Scene();
  scene.add(createIsoLights());
  if (turntable) scene.add(plate(subject));
  scene.add(subject);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
  camera.position.copy(VIEW_DIR).multiplyScalar(150);
  camera.lookAt(0, 0, 0);
  return { el, scene, camera, subject, turntable, extent: measure(subject, turntable), pad };
}

/** A dark turntable disc with a faint cyan rim, sized to the subject. */
function plate(subject: THREE.Object3D): THREE.Object3D {
  const box = new THREE.Box3().setFromObject(subject);
  const r = Math.max(0.6, Math.hypot(Math.max(-box.min.x, box.max.x), Math.max(-box.min.z, box.max.z)) * 1.08);
  const y = Math.min(0, box.min.y) - 0.02;
  const g = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.97, 0.06, 48), material('tileStroke'));
  disc.position.y = y - 0.03;
  const rim = new THREE.Mesh(new THREE.RingGeometry(r * 0.985, r * 1.02, 64), material('cyan', 'holo'));
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = y + 0.002;
  rim.renderOrder = 2;
  g.add(disc, rim);
  return g;
}

function label(entry: (typeof CATALOG)[number], o: THREE.Object3D): string {
  const mats = new Set<THREE.Material>();
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) mats.add(m.material as THREE.Material);
  });
  return `<div class="label"><div class="name">${entry.label}</div><div class="note">${entry.note}</div>
    <div class="nums"><span><b>${triangleCount(o)}</b> tris</span><span><b>${drawCalls(o)}</b> draws</span><span><b>${mats.size}</b> materials</span></div></div>
    <span class="id">${entry.id}()</span>`;
}

function infoCells(grid: HTMLElement): void {
  const used = new Set(sharedMaterials().map((m) => m.userData.paletteKey as PaletteKey));
  const sw = [...used].map((k) => `<div class="sw"><i style="background:${PALETTE[k]}"></i>${k}<code>${PALETTE[k]}</code></div>`).join('');
  const pal = document.createElement('div');
  pal.className = 'cell info';
  pal.innerHTML = `<h3>Palette in use</h3><div class="swatches">${sw}</div>`;
  const shade = (n: [number, number, number]) => {
    const c = new THREE.Color(PALETTE.stoneTop).multiplyScalar(faceBrightness(...n));
    return `#${c.getHexString()}`;
  };
  const light = document.createElement('div');
  light.className = 'cell info';
  light.innerHTML = `<h3>One light, the mockup's faces</h3>
    <div>Stone coloured ${PALETTE.stoneTop} lit by <code>createIsoLights()</code> (ambient ${AMBIENT}, sun ${DIRECT.map((d) => d.toFixed(2)).join(' / ')}):</div>
    <div class="faces"><div><i style="background:${shade([0, 1, 0])}"></i>top ${shade([0, 1, 0])}</div><div><i style="background:${shade([0, 0, 1])}"></i>left ${shade([0, 0, 1])}</div><div><i style="background:${shade([1, 0, 0])}"></i>right ${shade([1, 0, 0])}</div></div>
    <div>The mockup's pillar: top #5c5f72, left #4b4d5e, right #3a3b4a.</div>`;
  grid.append(pal, light);
}

function main(): void {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: manual });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.setScissorTest(true);
  renderer.info.autoReset = false;

  const grid = document.getElementById('grid')!;
  const views: View[] = [makeView(document.getElementById('hero')!, createVignette(), false, [70, 24, 30, 24])];
  for (const entry of CATALOG) {
    const el = document.createElement('div');
    el.className = 'cell';
    const subject = entry.create();
    el.innerHTML = label(entry, subject);
    grid.append(el);
    views.push(makeView(el, subject, true, [26, 16, 76, 16]));
  }
  infoCells(grid);

  const total = CATALOG.reduce((n, e) => n + triangleCount(e.create()), 0);
  document.getElementById('stats')!.innerHTML = `<span><b>${CATALOG.length}</b> assets</span><span><b>${total.toLocaleString()}</b> triangles in all</span><span><b>${sharedMaterials().length}</b> shared materials</span><span>palette colours only</span>`;

  let lastDraws = 0;
  const spinBtn = document.getElementById('spin')!;
  const isoBtn = document.getElementById('iso')!;
  const setSpin = (on: boolean) => {
    spin = on;
    spinBtn.setAttribute('aria-pressed', String(on));
    isoBtn.setAttribute('aria-pressed', String(!on));
    if (!on) for (const v of views) if (v.turntable) v.subject.rotation.y = 0;
    if (manual) render();
  };
  spinBtn.addEventListener('click', () => setSpin(true));
  isoBtn.addEventListener('click', () => setSpin(false));
  setSpin(spin);

  function render(): void {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.floor(w * renderer.getPixelRatio()) || canvas.height !== Math.floor(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    renderer.info.reset();
    renderer.setScissor(0, 0, w, h);
    renderer.clear();
    for (const v of views) {
      const r = v.el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > h || r.width < 2 || r.height < 2) continue;
      const y = h - r.bottom;
      renderer.setViewport(r.left, y, r.width, r.height);
      renderer.setScissor(r.left, y, r.width, r.height);
      frame(v, r.width, r.height);
      renderer.render(v.scene, v.camera);
    }
    lastDraws = renderer.info.render.calls;
  }

  let t = 0;
  const step = (ms: number) => {
    t += ms / 1000;
    if (spin) for (const v of views) if (v.turntable) v.subject.rotation.y = t * speed;
  };

  window.__icathosAssets = {
    ready: true,
    advance: (ms: number) => {
      step(ms);
      render();
    },
    setSpin,
    stats: () => ({ drawCalls: lastDraws, triangles: renderer.info.render.triangles, materials: sharedMaterials().length, assets: CATALOG.length }),
  };

  if (manual) {
    render();
    addEventListener('resize', render);
    return;
  }
  let prev = performance.now();
  renderer.setAnimationLoop((now) => {
    step(Math.min(100, now - prev));
    prev = now;
    render();
  });
}

main();
