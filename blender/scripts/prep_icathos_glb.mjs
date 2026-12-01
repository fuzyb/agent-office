// Fits a generated Icathos model (Higgsfield SAM 3D, exported by trimesh: one mesh, positions and UVs, one
// PNG texture) to the office's budgets and conventions, without Blender (none is installed here):
//
// - fewer triangles: meshoptimizer's simplifier, weighing the UVs so the texture stays put;
// - its texture scaled down and re-encoded as a JPEG (a headless Chrome's canvas: the codec to hand);
// - turned (`--turn` degrees about +y), scaled uniformly so one axis is `--fit axis=metres`, centred on
//   x and z, and its pivot at its base (`--base`, the lowest point at y = 0) or at its ground (`--ground`,
//   the largest flat area facing up at y = 0: an island's walkable top);
// - `--analyze`: says, after the fitting, where its flat areas facing up are (height, extent and area), and
//   its bounds, so the builder can place what stands on it.
//
//   node blender/scripts/prep_icathos_glb.mjs <in.glb> <out.glb> --tris 3000 --fit x=1.6 --base [--turn 0]
//        [--texture 1024] [--quality 0.85] [--chrome "C:/Program Files/Google/Chrome/Application/chrome.exe"] [--analyze]
//
// meshoptimizer and playwright-core are already in node_modules (dev only; the office never loads them).
// src/client/models/icathos/README.md says what was run on which model.
import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const VALUED = new Set(['tris', 'fit', 'turn', 'texture', 'quality', 'chrome', 'error', 'flatten']);
const files = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.has(args[i - 1].slice(2))));
const [input, output] = files;
if (!input || !output) throw new Error('usage: prep_icathos_glb.mjs <in.glb> <out.glb> --tris n --fit axis=m (--base|--ground) [--turn deg] [--texture px] [--quality q] [--analyze]');
const TRIS = Number(opt('tris', 3000));
const TEXTURE = Number(opt('texture', 1024));
const QUALITY = Number(opt('quality', 0.85));
const ERROR = Number(opt('error', 0.05));
const TURN = (Number(opt('turn', 0)) * Math.PI) / 180;
const [fitAxis, fitSize] = (opt('fit', 'y=1') ?? 'y=1').split('=');
const CHROME = opt('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');

// ---- Read the .glb -------------------------------------------------------------------------------------
const glb = readFileSync(input);
if (glb.toString('ascii', 0, 4) !== 'glTF') throw new Error(`${input} is not a .glb`);
const jsonLen = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.toString('utf8', 20, 20 + jsonLen));
const binStart = 20 + jsonLen + 8;
const viewBytes = (gltf.bufferViews ?? []).map((v) => glb.subarray(binStart + (v.byteOffset ?? 0), binStart + (v.byteOffset ?? 0) + v.byteLength));
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
function read(index) {
  const a = gltf.accessors[index];
  const v = gltf.bufferViews[a.bufferView];
  const Arr = ARRAYS[a.componentType];
  const n = SIZES[a.type];
  const stride = v.byteStride ?? n * Arr.BYTES_PER_ELEMENT;
  const bytes = viewBytes[a.bufferView];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Arr(a.count * n);
  for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) {
    const at = (a.byteOffset ?? 0) + i * stride + c * Arr.BYTES_PER_ELEMENT;
    out[i * n + c] = Arr === Float32Array ? dv.getFloat32(at, true) : Arr === Uint32Array ? dv.getUint32(at, true) : Arr === Uint16Array ? dv.getUint16(at, true) : dv.getUint8(at);
  }
  return out;
}
if (gltf.meshes.length !== 1 || gltf.meshes[0].primitives.length !== 1) throw new Error('expected one mesh with one primitive (a trimesh export)');
const prim = gltf.meshes[0].primitives[0];
const pos = read(prim.attributes.POSITION);
const uv = read(prim.attributes.TEXCOORD_0);
let indices = prim.indices !== undefined ? Uint32Array.from(read(prim.indices)) : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
const report = { input, before: { bytes: glb.length, triangles: indices.length / 3 } };

// ---- Fewer triangles ----------------------------------------------------------------------------------
await MeshoptSimplifier.ready;
if (indices.length / 3 > TRIS) {
  const [kept, error] = MeshoptSimplifier.simplifyWithAttributes(indices, pos, 3, uv, 2, [1, 1], null, TRIS * 3, ERROR, []);
  indices = kept;
  report.simplifyError = +error.toFixed(4);
}

// ---- Turned, scaled, centred, its pivot at its base or its ground ---------------------------------------
const count = pos.length / 3;
const c = Math.cos(TURN);
const s = Math.sin(TURN);
// Only the vertices still used count for the bounds.
const used = new Uint8Array(count);
for (const i of indices) used[i] = 1;
for (let i = 0; i < count; i++) {
  const x = pos[i * 3];
  const z = pos[i * 3 + 2];
  // Turned about +y, as three.js turns an object by rotation.y.
  pos[i * 3] = x * c + z * s;
  pos[i * 3 + 2] = -x * s + z * c;
}
const bounds = () => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) if (used[i]) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], pos[i * 3 + k]);
    max[k] = Math.max(max[k], pos[i * 3 + k]);
  }
  return { min, max };
};
let b = bounds();
const axis = { x: 0, y: 1, z: 2 }[fitAxis];
const scale = Number(fitSize) / (b.max[axis] - b.min[axis]);
for (let i = 0; i < pos.length; i++) pos[i] *= scale;
b = bounds();

/** The flat areas facing up: area by height (in 1 cm steps), and each height's extent. */
function flats() {
  const by = new Map();
  for (let t = 0; t < indices.length; t += 3) {
    const [a, bb, cc] = [indices[t], indices[t + 1], indices[t + 2]].map((i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]);
    const u = [bb[0] - a[0], bb[1] - a[1], bb[2] - a[2]];
    const v = [cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n);
    if (!len || Math.abs(n[1]) / len < 0.95) continue;
    const y = Math.round(((a[1] + bb[1] + cc[1]) / 3) * 100) / 100;
    const e = by.get(y) ?? { y, area: 0, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    e.area += len / 2;
    for (const p of [a, bb, cc]) {
      e.minX = Math.min(e.minX, p[0]);
      e.maxX = Math.max(e.maxX, p[0]);
      e.minZ = Math.min(e.minZ, p[2]);
      e.maxZ = Math.max(e.maxZ, p[2]);
    }
    by.set(y, e);
  }
  return [...by.values()].sort((p, q) => q.area - p.area);
}

let lift = -b.min[1];
if (flag('ground')) lift = -flats()[0].y;
const cx = (b.min[0] + b.max[0]) / 2;
const cz = (b.min[2] + b.max[2]) / 2;
for (let i = 0; i < count; i++) {
  pos[i * 3] -= cx;
  pos[i * 3 + 1] += lift;
  pos[i * 3 + 2] -= cz;
}
// `--flatten lo,hi`: every vertex between those heights over the ground's own extent goes to y = 0, so an
// island's walkable top is level (its paving's relief stays in the texture). For --ground only.
if (flag('flatten')) {
  const [lo, hi] = opt('flatten', '').split(',').map(Number);
  const top = flats()[0];
  let moved = 0;
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    if (y >= lo && y <= hi && y !== 0 && x >= top.minX && x <= top.maxX && z >= top.minZ && z <= top.maxZ) {
      pos[i * 3 + 1] = 0;
      moved++;
    }
  }
  report.flattened = { band: [lo, hi], vertices: moved };
}
b = bounds();
report.fit = { turn: Number(opt('turn', 0)), scale: +scale.toFixed(4), pivot: flag('ground') ? 'ground' : 'base', min: b.min.map((v) => +v.toFixed(3)), max: b.max.map((v) => +v.toFixed(3)) };
if (flag('analyze')) {
  report.flats = flats()
    .slice(0, 8)
    .map((f) => ({ y: f.y, area: +f.area.toFixed(3), x: [+f.minX.toFixed(2), +f.maxX.toFixed(2)], z: [+f.minZ.toFixed(2), +f.maxZ.toFixed(2)] }));
}

// ---- Write the new positions and indices; the accessors' min and max with them --------------------------
const posAcc = gltf.accessors[prim.attributes.POSITION];
posAcc.min = b.min;
posAcc.max = b.max;
delete posAcc.byteOffset;
const posBytes = Buffer.from(pos.buffer, pos.byteOffset, pos.byteLength);
const idxOut = count < 65536 ? Uint16Array.from(indices) : Uint32Array.from(indices);
let idxView;
if (prim.indices === undefined) {
  gltf.accessors.push({ bufferView: -1, componentType: 0, count: 0, type: 'SCALAR' });
  prim.indices = gltf.accessors.length - 1;
}
const idxAcc = gltf.accessors[prim.indices];
idxAcc.componentType = idxOut instanceof Uint16Array ? 5123 : 5125;
idxAcc.count = idxOut.length;
delete idxAcc.byteOffset;
delete idxAcc.min;
delete idxAcc.max;

// ---- A smaller texture --------------------------------------------------------------------------------
const images = new Map();
if (gltf.images?.length) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage();
    for (const [i, image] of gltf.images.entries()) {
      const b64 = await page.evaluate(
        async ({ data, mime, size, quality }) => {
          const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
          const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
          const w = Math.min(size, bmp.width);
          const h = Math.round((bmp.height / bmp.width) * w);
          const canvas = new OffscreenCanvas(w, h);
          const g = canvas.getContext('2d');
          g.imageSmoothingQuality = 'high';
          g.drawImage(bmp, 0, 0, w, h);
          const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
          const buf = new Uint8Array(await blob.arrayBuffer());
          let out = '';
          for (let k = 0; k < buf.length; k += 0x8000) out += String.fromCharCode(...buf.subarray(k, k + 0x8000));
          return btoa(out);
        },
        { data: viewBytes[image.bufferView].toString('base64'), mime: image.mimeType, size: TEXTURE, quality: QUALITY },
      );
      images.set(i, Buffer.from(b64, 'base64'));
      image.mimeType = 'image/jpeg';
    }
  } finally {
    await browser.close();
  }
}

// ---- Repacked: positions, UVs, indices and the images, nothing else -----------------------------------
const chunks = [];
const views = [];
let offset = 0;
const put = (bytes, extra = {}) => {
  const pad = (4 - (offset % 4)) % 4;
  if (pad) chunks.push(Buffer.alloc(pad));
  offset += pad;
  views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, ...extra });
  chunks.push(bytes);
  offset += bytes.length;
  return views.length - 1;
};
const uvBytes = Buffer.from(uv.buffer, uv.byteOffset, uv.byteLength);
posAcc.bufferView = put(posBytes, { target: 34962 });
const uvAcc = gltf.accessors[prim.attributes.TEXCOORD_0];
uvAcc.bufferView = put(uvBytes, { target: 34962 });
delete uvAcc.byteOffset;
idxAcc.bufferView = put(Buffer.from(idxOut.buffer, idxOut.byteOffset, idxOut.byteLength), { target: 34963 });
for (const [i, image] of (gltf.images ?? []).entries()) image.bufferView = put(images.get(i) ?? viewBytes[image.bufferView]);
const keep = [prim.attributes.POSITION, prim.attributes.TEXCOORD_0, prim.indices];
const remap = new Map(keep.map((old, i) => [old, i]));
gltf.accessors = keep.map((i) => gltf.accessors[i]);
prim.attributes = { POSITION: remap.get(prim.attributes.POSITION), TEXCOORD_0: remap.get(prim.attributes.TEXCOORD_0) };
prim.indices = remap.get(prim.indices);
gltf.bufferViews = views;
const bin = Buffer.concat([...chunks, Buffer.alloc((4 - (offset % 4)) % 4)]);
gltf.buffers = [{ byteLength: bin.length }];
gltf.asset = { ...gltf.asset, generator: `${gltf.asset?.generator ?? 'unknown'} + agent-office prep_icathos_glb.mjs` };
let json = Buffer.from(JSON.stringify(gltf), 'utf8');
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const header = Buffer.alloc(12);
header.write('glTF', 0, 'ascii');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
const chunkHead = (len, type) => {
  const h = Buffer.alloc(8);
  h.writeUInt32LE(len, 0);
  h.write(type, 4, 'ascii');
  return h;
};
const outBuf = Buffer.concat([header, chunkHead(json.length, 'JSON'), json, chunkHead(bin.length, 'BIN\0'), bin]);
writeFileSync(output, outBuf);
report.after = { bytes: outBuf.length, triangles: idxOut.length / 3, texture: TEXTURE };
console.log(JSON.stringify(report, null, 1));
