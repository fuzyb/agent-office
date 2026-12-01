// glTF binary (.glb) export of any asset, with three's own GLTFExporter (three/examples, no extra package).
// Works in the browser and in Node (a small FileReader stand-in covers the one browser API it needs).
//
// glTF has no Lambert material, so lit materials are exported as metal-free, fully rough PBR materials of
// the same palette colour, and glows as unlit (KHR_materials_unlit) ones. Normals are flat already.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

/** Node has Blob but no FileReader; GLTFExporter only reads Blobs into ArrayBuffers or data URLs. */
function ensureFileReader(): void {
  const g = globalThis as { FileReader?: unknown };
  if (g.FileReader) return;
  class NodeFileReader {
    result: ArrayBuffer | string | null = null;
    onloadend: (() => void) | null = null;
    readAsArrayBuffer(blob: Blob): void {
      void blob.arrayBuffer().then((b) => {
        this.result = b;
        this.onloadend?.();
      });
    }
    readAsDataURL(blob: Blob): void {
      void blob.arrayBuffer().then((b) => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(b).toString('base64')}`;
        this.onloadend?.();
      });
    }
  }
  g.FileReader = NodeFileReader;
}

/** A copy of the material that glTF can carry, same colour, name and palette key. */
function exportable(m: THREE.Material): THREE.Material {
  if ((m as THREE.MeshBasicMaterial).isMeshBasicMaterial || (m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m;
  const src = m as THREE.MeshLambertMaterial;
  const out = new THREE.MeshStandardMaterial({ color: src.color, emissive: src.emissive, roughness: 1, metalness: 0, flatShading: true });
  out.name = m.name;
  out.userData = { ...m.userData };
  return out;
}

/** The asset as a .glb file's bytes. The asset itself is not changed. */
export async function exportGlb(object: THREE.Object3D): Promise<ArrayBuffer> {
  ensureFileReader();
  const copy = object.clone(true);
  const swapped = new Map<THREE.Material, THREE.Material>();
  copy.traverse((c) => {
    const mesh = c as THREE.Mesh;
    if (!mesh.isMesh) return;
    const m = mesh.material as THREE.Material;
    let e = swapped.get(m);
    if (!e) swapped.set(m, (e = exportable(m)));
    mesh.material = e;
  });
  copy.updateMatrixWorld(true);
  const result = await new GLTFExporter().parseAsync(copy, { binary: true, onlyVisible: true });
  for (const [src, e] of swapped) if (src !== e) e.dispose();
  if (!(result instanceof ArrayBuffer)) throw new Error('icathos/assets: GLTFExporter did not return binary data');
  return result;
}
