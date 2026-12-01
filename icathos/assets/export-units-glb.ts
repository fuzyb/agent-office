// Writes every units catalogue asset as icathos/assets/glb/<id>.glb.
//
//   node --import tsx icathos/assets/export-units-glb.ts [out-dir]
//
// The committed files are this script's output; a test regenerates them and checks they still match.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UNITS_CATALOG } from './catalog-units.js';
import { exportGlb } from './glb.js';

export const GLB_DIR = resolve(import.meta.dirname, 'glb');

export async function exportUnits(out = GLB_DIR): Promise<{ id: string; bytes: number }[]> {
  mkdirSync(out, { recursive: true });
  const written: { id: string; bytes: number }[] = [];
  for (const e of UNITS_CATALOG.filter((x) => x.glb !== false)) {
    const bytes = await exportGlb(e.create());
    writeFileSync(resolve(out, `${e.id}.glb`), new Uint8Array(bytes));
    written.push({ id: e.id, bytes: bytes.byteLength });
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  for (const w of await exportUnits(process.argv[2] ? resolve(process.argv[2]) : GLB_DIR)) console.log(`${w.id}.glb  ${w.bytes} bytes`);
}
