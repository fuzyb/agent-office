// Fits a model generated elsewhere (Meshy, through Higgsfield) to the office's budgets, without Blender:
// fewer triangles (meshoptimizer's attribute-aware simplifier, which keeps UV seams and the outline), no
// tangents (no normal map uses them), and its texture scaled down and re-encoded as a JPEG (by a headless
// Chrome's canvas, the one image codec to hand). The skin, its joints and weights, and the animations are
// copied as they are. Everything else in the file is repacked as it was.
//
//   node blender/scripts/prep_meshy_glb.mjs <in.glb> <out.glb> [--tris 4900] [--texture 1024] [--quality 0.86]
//        [--chrome "C:/Program Files/Google/Chrome/Application/chrome.exe"]
//
// meshoptimizer and playwright-core are already in node_modules (dev only; nothing the office loads uses
// them). See src/client/models/icathos/README.md for what was run on which model.
import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const [input, output] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!input || !output) throw new Error('usage: prep_meshy_glb.mjs <in.glb> <out.glb> [--tris n] [--texture px] [--quality q] [--chrome path]');
const TRIS = Number(opt('tris', 4900));
const TEXTURE = Number(opt('texture', 1024));
const QUALITY = Number(opt('quality', 0.86));
const CHROME = opt('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');

// ---- Read the .glb: its JSON, and the bytes of each buffer view ----------------------------------------
const glb = readFileSync(input);
if (glb.toString('ascii', 0, 4) !== 'glTF') throw new Error(`${input} is not a .glb`);
const jsonLen = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.toString('utf8', 20, 20 + jsonLen));
const binStart = 20 + jsonLen + 8;
const viewBytes = (gltf.bufferViews ?? []).map((v) => glb.subarray(binStart + (v.byteOffset ?? 0), binStart + (v.byteOffset ?? 0) + v.byteLength));
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ARRAYS = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };

/** An accessor's values, tightly packed (whatever the view's stride). */
function read(index) {
  const a = gltf.accessors[index];
  const v = gltf.bufferViews[a.bufferView];
  const Arr = ARRAYS[a.componentType];
  const n = SIZES[a.type];
  const stride = v.byteStride ?? n * Arr.BYTES_PER_ELEMENT;
  const bytes = viewBytes[a.bufferView];
  const out = new Arr(a.count * n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < a.count; i++) {
    for (let c = 0; c < n; c++) {
      const at = (a.byteOffset ?? 0) + i * stride + c * Arr.BYTES_PER_ELEMENT;
      out[i * n + c] = Arr === Float32Array ? dv.getFloat32(at, true) : Arr === Uint32Array ? dv.getUint32(at, true) : Arr === Uint16Array ? dv.getUint16(at, true) : dv.getUint8(at);
    }
  }
  return out;
}

const report = { input, before: { bytes: glb.length, triangles: 0 }, after: {} };
const replaced = new Map(); // view index -> new bytes

// ---- Fewer triangles ----------------------------------------------------------------------------------
await MeshoptSimplifier.ready;
for (const mesh of gltf.meshes) {
  for (const prim of mesh.primitives) {
    const idxAcc = gltf.accessors[prim.indices];
    const indices = Uint32Array.from(read(prim.indices));
    report.before.triangles += indices.length / 3;
    delete prim.attributes.TANGENT;
    if (indices.length / 3 <= TRIS) continue;
    const pos = read(prim.attributes.POSITION);
    const nrm = read(prim.attributes.NORMAL);
    const uv = read(prim.attributes.TEXCOORD_0);
    const count = pos.length / 3;
    const attrs = new Float32Array(count * 5);
    for (let i = 0; i < count; i++) attrs.set([nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2], uv[i * 2], uv[i * 2 + 1]], i * 5);
    const [kept, error] = MeshoptSimplifier.simplifyWithAttributes(indices, pos, 3, attrs, 5, [0.5, 0.5, 0.5, 1, 1], null, TRIS * 3, 0.02, ['LockBorder']);
    report.simplifyError = error;
    const Arr = ARRAYS[idxAcc.componentType];
    const out = Arr.from(kept);
    replaced.set(idxAcc.bufferView, Buffer.from(out.buffer, out.byteOffset, out.byteLength));
    idxAcc.count = out.length;
    delete idxAcc.byteOffset;
  }
}

// ---- A smaller texture --------------------------------------------------------------------------------
if (gltf.images?.length) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage();
    for (const image of gltf.images) {
      const src = viewBytes[image.bufferView];
      const b64 = await page.evaluate(
        async ({ data, mime, size, quality }) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
          const w = Math.min(size, bmp.width);
          const h = Math.round((bmp.height / bmp.width) * w);
          const canvas = new OffscreenCanvas(w, h);
          const g = canvas.getContext('2d');
          g.imageSmoothingQuality = 'high';
          g.drawImage(bmp, 0, 0, w, h);
          const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
          const buf = new Uint8Array(await blob.arrayBuffer());
          let s = '';
          for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          return btoa(s);
        },
        { data: src.toString('base64'), mime: image.mimeType, size: TEXTURE, quality: QUALITY },
      );
      replaced.set(image.bufferView, Buffer.from(b64, 'base64'));
      image.mimeType = 'image/jpeg';
    }
  } finally {
    await browser.close();
  }
}

// ---- Only what's still used, repacked ------------------------------------------------------------------
const usedAcc = new Set();
for (const m of gltf.meshes) for (const p of m.primitives) {
  if (p.indices !== undefined) usedAcc.add(p.indices);
  for (const a of Object.values(p.attributes)) usedAcc.add(a);
  for (const t of p.targets ?? []) for (const a of Object.values(t)) usedAcc.add(a);
}
for (const s of gltf.skins ?? []) if (s.inverseBindMatrices !== undefined) usedAcc.add(s.inverseBindMatrices);
for (const an of gltf.animations ?? []) for (const s of an.samplers) usedAcc.add(s.input).add(s.output);
const accMap = new Map();
const accessors = [];
gltf.accessors.forEach((a, i) => {
  if (!usedAcc.has(i)) return;
  accMap.set(i, accessors.length);
  accessors.push(a);
});
const remapAcc = (i) => accMap.get(i);
for (const m of gltf.meshes) for (const p of m.primitives) {
  if (p.indices !== undefined) p.indices = remapAcc(p.indices);
  for (const k of Object.keys(p.attributes)) p.attributes[k] = remapAcc(p.attributes[k]);
  for (const t of p.targets ?? []) for (const k of Object.keys(t)) t[k] = remapAcc(t[k]);
}
for (const s of gltf.skins ?? []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = remapAcc(s.inverseBindMatrices);
for (const an of gltf.animations ?? []) for (const s of an.samplers) {
  s.input = remapAcc(s.input);
  s.output = remapAcc(s.output);
}
gltf.accessors = accessors;

const usedViews = new Set([...accessors.map((a) => a.bufferView), ...(gltf.images ?? []).map((im) => im.bufferView)].filter((v) => v !== undefined));
const views = [];
const viewMap = new Map();
const chunks = [];
let offset = 0;
gltf.bufferViews.forEach((v, i) => {
  if (!usedViews.has(i)) return;
  const bytes = replaced.get(i) ?? viewBytes[i];
  const pad = (4 - (offset % 4)) % 4;
  if (pad) chunks.push(Buffer.alloc(pad));
  offset += pad;
  viewMap.set(i, views.length);
  views.push({ ...v, buffer: 0, byteOffset: offset, byteLength: bytes.length });
  chunks.push(bytes);
  offset += bytes.length;
});
for (const a of accessors) a.bufferView = viewMap.get(a.bufferView);
for (const im of gltf.images ?? []) im.bufferView = viewMap.get(im.bufferView);
gltf.bufferViews = views;
const bin = Buffer.concat([...chunks, Buffer.alloc((4 - (offset % 4)) % 4)]);
gltf.buffers = [{ byteLength: bin.length }];

let json = Buffer.from(JSON.stringify(gltf), 'utf8');
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const header = Buffer.alloc(12);
header.write('glTF', 0, 'ascii');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
const chunkHead = (len, type) => {
  const b = Buffer.alloc(8);
  b.writeUInt32LE(len, 0);
  b.write(type, 4, 'ascii');
  return b;
};
const out = Buffer.concat([header, chunkHead(json.length, 'JSON'), json, chunkHead(bin.length, 'BIN\0'), bin]);
writeFileSync(output, out);
report.after = { bytes: out.length, triangles: gltf.meshes.reduce((n, m) => n + m.primitives.reduce((k, p) => k + gltf.accessors[p.indices].count / 3, 0), 0), texture: TEXTURE };
console.log(JSON.stringify(report, null, 1));
