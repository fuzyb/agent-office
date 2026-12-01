// The 3D stage: renderer, fixed camera, the citadel, and a projection helper for the HTML overlays.
import * as THREE from 'three';
import { createCamera, fitCamera } from './camera.js';
import { buildCitadel, type Citadel } from './world/citadel.js';

export interface Stage {
  readonly scene: THREE.Scene;
  readonly camera: THREE.OrthographicCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly citadel: Citadel;
  /** Draw one frame at this time. */
  render(seconds: number, reducedMotion: boolean): void;
  /** Where a world point is on screen, in CSS pixels from the container's top left. */
  toScreen(p: THREE.Vector3): { x: number; y: number };
  /** Called each frame before drawing (units, overlays). */
  onFrame(fn: (seconds: number, reducedMotion: boolean) => void): void;
  readonly size: { width: number; height: number };
  /**
   * Teardown: stop watching the container's size, drop the frame hooks, free the GPU resources of everything in
   * the scene and the renderer itself, and remove the canvas. The objects stay usable: a later renderer uploads
   * any shared geometry or material again (the Art kit shares materials between pieces).
   */
  dispose(): void;
}

export function createStage(container: HTMLElement): Stage {
  const size = { width: container.clientWidth || window.innerWidth, height: container.clientHeight || window.innerHeight };
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(size.width, size.height);
  renderer.setClearColor(0x000000, 0); // the sky is behind, in HTML
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.classList.add('ic-canvas');
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = createCamera(size.width, size.height);
  const citadel = buildCitadel();
  scene.add(citadel.group);

  const hooks: ((s: number, r: boolean) => void)[] = [];
  const v = new THREE.Vector3();

  const resize = () => {
    size.width = container.clientWidth || window.innerWidth;
    size.height = container.clientHeight || window.innerHeight;
    renderer.setSize(size.width, size.height);
    fitCamera(camera, size.width, size.height);
  };
  const watcher = new ResizeObserver(resize);
  watcher.observe(container);

  return {
    scene,
    camera,
    renderer,
    citadel,
    size,
    render(seconds, reducedMotion) {
      for (const fn of hooks) fn(seconds, reducedMotion); // the feed and the units first, so stations show this frame's state
      citadel.update(seconds, reducedMotion);
      for (const s of citadel.stations) s.update(seconds, reducedMotion);
      renderer.render(scene, camera);
    },
    toScreen(p) {
      v.copy(p).project(camera);
      return { x: ((v.x + 1) / 2) * size.width, y: ((1 - v.y) / 2) * size.height };
    },
    onFrame(fn) {
      hooks.push(fn);
    },
    dispose() {
      watcher.disconnect();
      hooks.length = 0;
      const freed = new Set<{ dispose(): void }>();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) freed.add(m.geometry);
        const materials = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of materials) {
          freed.add(mat);
          for (const value of Object.values(mat)) if (value instanceof THREE.Texture) freed.add(value);
        }
      });
      for (const r of freed) r.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
