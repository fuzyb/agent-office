// The fixed isometric camera. Orthographic, 45 degrees round and 30 degrees down, framed exactly like the
// mockup's artboard. It never moves: no walking, no orbit, no zoom.
import * as THREE from 'three';
import { cameraDirection, cameraTarget, frustumFor } from './iso.js';

const DISTANCE = 60;

export function createCamera(width: number, height: number): THREE.OrthographicCamera {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  const [tx, ty, tz] = cameraTarget();
  const [dx, dy, dz] = cameraDirection();
  cam.position.set(tx + dx * DISTANCE, ty + dy * DISTANCE, tz + dz * DISTANCE);
  cam.up.set(0, 1, 0);
  cam.lookAt(tx, ty, tz);
  cam.updateMatrixWorld(); // project() reads the world matrix, which lookAt alone does not update
  fitCamera(cam, width, height);
  return cam;
}

/** Fit the frustum to a viewport (the mockup's "slice" framing: the artboard covers it, centred). */
export function fitCamera(cam: THREE.OrthographicCamera, width: number, height: number): void {
  const f = frustumFor(Math.max(1, width), Math.max(1, height));
  cam.left = f.left;
  cam.right = f.right;
  cam.top = f.top;
  cam.bottom = f.bottom;
  cam.updateProjectionMatrix();
}
