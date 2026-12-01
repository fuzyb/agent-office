// The Icathos models lab, for checking the generated models by eye and by the numbers (Vite dev only, it
// isn't built: http://localhost:5173/lab/icathos-models.html). Each model is shown on a 1 m grid,
// lit like the office, beside a 1.8 m figure for scale. Query params:
//   dir=<path>       where the .glb files are, under src/client (default models/icathos)
//   names=a,b        which ones (default island,desk,arch,pylon)
//   view=<radians>   where the camera looks from, round the row (default from the south-east, as the iso view)
//   iso=1            an orthographic 2:1 isometric camera, like the Commander view
// Once it has drawn, window.__ready holds each model's triangles, bounds and textures.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ready, stage } from './stage';

const q = new URLSearchParams(location.search);
const dir = q.get('dir') ?? 'models/icathos';
const names = (q.get('names') ?? 'island,desk,arch,pylon').split(',');
const s = stage(document.getElementById('c') as HTMLCanvasElement);
s.scene.background = new THREE.Color('#1c1b29');
s.floor.visible = false;
Object.assign(s.sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 120 });
s.sun.position.set(-20, 40, 25);

const facts: Record<string, unknown> = {};
const loader = new GLTFLoader();
let x = 0;
const row = new THREE.Group();
s.scene.add(row);
for (const name of names) {
  const gltf = await loader.loadAsync(`/${dir}/${name}.glb`);
  const root = gltf.scene;
  let tris = 0;
  const textures: string[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
    const map = (m.material as THREE.MeshStandardMaterial).map;
    const img = map?.image as { width: number; height: number } | undefined;
    if (img) textures.push(`${img.width}x${img.height}`);
    // Shaded flat, as the map shades them (they come without normals).
    (m.material as THREE.MeshStandardMaterial).flatShading = true;
    m.castShadow = m.receiveShadow = true;
  });
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  root.position.x = x - box.min.x;
  x += size.x + 1.5;
  row.add(root);
  facts[name] = { triangles: tris, min: box.min.toArray().map((v) => +v.toFixed(3)), max: box.max.toArray().map((v) => +v.toFixed(3)), size: size.toArray().map((v) => +v.toFixed(3)), textures };
}
// The frame is the models'; then a person for scale (1.8 m) beside them, unless person=0.
const box = new THREE.Box3().setFromObject(row);
if (q.get('person') !== '0') {
  const person = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 1.3, 4, 8), new THREE.MeshStandardMaterial({ color: '#d0d0d0' }));
  person.position.set(-1, 0.9, 0);
  row.add(person);
}
const mid = box.getCenter(new THREE.Vector3());
const span = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, 2);
const view = Number(q.get('view') ?? Math.PI / 4);
let camera: THREE.Camera = s.camera;
if (q.get('iso') === '1') {
  const aspect = innerWidth / innerHeight;
  const h = span * 0.8;
  const o = new THREE.OrthographicCamera((-h * aspect) / 2, (h * aspect) / 2, h / 2, -h / 2, 0.1, 500);
  const pitch = Math.atan(0.5);
  o.position.copy(mid).add(new THREE.Vector3(Math.sin(view) * Math.cos(pitch), Math.sin(pitch), Math.cos(view) * Math.cos(pitch)).multiplyScalar(100));
  o.lookAt(mid);
  camera = o;
} else {
  s.camera.position.copy(mid).add(new THREE.Vector3(Math.sin(view), 0.55, Math.cos(view)).multiplyScalar(span * (Number(q.get('dist') ?? 1.6))));
  s.camera.lookAt(mid);
}
s.effect.render(s.scene, camera);
ready(facts);
