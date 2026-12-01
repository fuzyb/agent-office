// The preview pages' shared machinery: one WebGL canvas behind the page, each panel drawn through a scissor at
// the scene's fixed isometric angle (orthographic, 45 degrees round, 30 up), turntables for single assets, a
// fixed hero view, and a manual clock for deterministic screenshots (window.__icathosAssets).
import * as THREE from 'three';
import { drawCalls, triangleCount } from './geometry.js';
import { createIsoLights, material, sharedMaterials } from './materials.js';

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

/** From the camera's target towards the camera: 45 degrees round, 30 degrees up (the mockup's 2:1 tiles). */
export const VIEW_DIR = new THREE.Vector3(Math.cos(Math.PI / 6) / Math.SQRT2, Math.sin(Math.PI / 6), Math.cos(Math.PI / 6) / Math.SQRT2);

export interface PreviewEntry {
  id: string;
  label: string;
  note: string;
  create: () => THREE.Object3D;
}

interface View {
  el: HTMLElement;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  subject: THREE.Object3D;
  turntable: boolean;
  extent: { x0: number; x1: number; y0: number; y1: number };
  pad: [number, number, number, number];
}

/** The subject's extent seen along VIEW_DIR: every vertex for a fixed view, the swept cylinder for a turntable. */
export function measure(subject: THREE.Object3D, turntable: boolean): View['extent'] {
  const cam = new THREE.OrthographicCamera();
  cam.position.copy(VIEW_DIR).multiplyScalar(100);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  subject.updateMatrixWorld(true);
  const pts: THREE.Vector3[] = [];
  const local = new THREE.Matrix4();
  const world = new THREE.Matrix4();
  subject.traverse((c) => {
    const m = c as THREE.InstancedMesh;
    if (!m.isMesh || m.userData.decal) return; // ground glows spill past the frame, as light does
    const pos = m.geometry.getAttribute('position');
    const count = m.isInstancedMesh ? m.count : 1;
    for (let k = 0; k < count; k++) {
      if (m.isInstancedMesh) world.multiplyMatrices(m.matrixWorld, (m.getMatrixAt(k, local), local));
      else world.copy(m.matrixWorld);
      for (let n = 0; n < pos.count; n++) pts.push(new THREE.Vector3().fromBufferAttribute(pos, n).applyMatrix4(world));
    }
  });
  if (turntable) {
    let r = 0;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of pts) {
      r = Math.max(r, Math.hypot(p.x, p.z));
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    pts.length = 0;
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      for (const y of [y0, y1]) pts.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
    }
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

function frame(v: View, w: number, h: number): void {
  const [pt, pr, pb, pl] = v.pad;
  const aw = Math.max(10, w - pl - pr);
  const ah = Math.max(10, h - pt - pb);
  const s = Math.min(aw / (v.extent.x1 - v.extent.x0), ah / (v.extent.y1 - v.extent.y0));
  const cx = (v.extent.x0 + v.extent.x1) / 2;
  const cy = (v.extent.y0 + v.extent.y1) / 2;
  const c = v.camera;
  c.left = cx - (pl + aw / 2) / s;
  c.right = c.left + w / s;
  c.top = cy + (pt + ah / 2) / s;
  c.bottom = c.top - h / s;
  c.updateProjectionMatrix();
}

/** A dark turntable disc with a faint cyan rim, sized to the subject. */
function plate(subject: THREE.Object3D): THREE.Object3D {
  const box = new THREE.Box3();
  subject.traverse((c) => {
    if ((c as THREE.Mesh).isMesh && !c.userData.decal) box.expandByObject(c);
  });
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

function labelHtml(entry: PreviewEntry, o: THREE.Object3D): string {
  const mats = new Set<THREE.Material>();
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) mats.add(m.material as THREE.Material);
  });
  return `<div class="label"><div class="name">${entry.label}</div><div class="note">${entry.note}</div>
    <div class="nums"><span><b>${triangleCount(o)}</b> tris</span><span><b>${drawCalls(o)}</b> draws</span><span><b>${mats.size}</b> materials</span></div></div>
    <span class="id">${entry.id}</span>`;
}

export interface PreviewOptions {
  entries: PreviewEntry[];
  hero: { el: HTMLElement; subject: THREE.Object3D };
  grid: HTMLElement;
  /** Extra panels after the assets (palette, notes). */
  extraCells?: HTMLElement[];
  /** Animate the hero and the turntable subjects at time `seconds`. */
  update?: (seconds: number, subjects: THREE.Object3D[]) => void;
  /** Header stats element. */
  stats?: HTMLElement;
}

export function startPreview(o: PreviewOptions): void {
  const query = new URLSearchParams(location.search);
  const manual = query.get('clock') === 'manual';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let spin = query.get('spin') !== '0' && !reduced;
  const speed = Number(query.get('speed') ?? 0.45);

  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: manual });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.setScissorTest(true);
  renderer.info.autoReset = false;

  const views: View[] = [makeView(o.hero.el, o.hero.subject, false, [70, 24, 30, 24])];
  const subjects: THREE.Object3D[] = [];
  let total = 0;
  for (const entry of o.entries) {
    const el = document.createElement('div');
    el.className = 'cell';
    const subject = entry.create();
    total += triangleCount(subject);
    subjects.push(subject);
    el.innerHTML = labelHtml(entry, subject);
    o.grid.append(el);
    views.push(makeView(el, subject, true, [26, 16, 76, 16]));
  }
  for (const c of o.extraCells ?? []) o.grid.append(c);
  if (o.stats) {
    o.stats.innerHTML = `<span><b>${o.entries.length}</b> assets</span><span><b>${total.toLocaleString()}</b> triangles in all</span><span><b>${sharedMaterials().length}</b> shared materials</span><span>palette colours only</span>`;
  }

  let lastDraws = 0;
  const spinBtn = document.getElementById('spin');
  const isoBtn = document.getElementById('iso');
  const render = (): void => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pr = renderer.getPixelRatio();
    if (canvas.width !== Math.floor(w * pr) || canvas.height !== Math.floor(h * pr)) renderer.setSize(w, h, false);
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
  };
  const setSpin = (on: boolean) => {
    spin = on;
    spinBtn?.setAttribute('aria-pressed', String(on));
    isoBtn?.setAttribute('aria-pressed', String(!on));
    if (!on) for (const v of views) if (v.turntable) v.subject.rotation.y = 0;
    if (manual) render();
  };
  spinBtn?.addEventListener('click', () => setSpin(true));
  isoBtn?.addEventListener('click', () => setSpin(false));
  setSpin(spin);

  let t = 0;
  const step = (ms: number) => {
    t += ms / 1000;
    if (spin) for (const v of views) if (v.turntable) v.subject.rotation.y = t * speed;
    o.update?.(reduced ? 0 : t, subjects);
  };
  step(0);

  window.__icathosAssets = {
    ready: true,
    advance: (ms: number) => {
      step(ms);
      render();
    },
    setSpin,
    stats: () => ({ drawCalls: lastDraws, triangles: renderer.info.render.triangles, materials: sharedMaterials().length, assets: o.entries.length }),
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
