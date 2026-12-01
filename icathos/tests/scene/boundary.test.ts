// Icathos is a new app: its renderer and shell import nothing from the old office client (src/client),
// or from anywhere outside icathos/ except packages.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const icathos = path.resolve(import.meta.dirname, '../..');
const LANES = ['scene', 'board', 'shell'];

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) return e === 'node_modules' || e === 'dist' ? [] : sources(p);
    return /\.(ts|mts|cts|js|mjs|html|css)$/.test(e) ? [p] : [];
  });
}

/** Every module specifier a file imports (static, dynamic, re-exports, CSS @import, HTML script src). */
function specifiers(src: string): string[] {
  const out: string[] = [];
  const res = [
    /\bimport\s+(?:type\s+)?(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?[^'";]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
    /@import\s+(?:url\()?['"]([^'"]+)['"]/g,
    /<script[^>]*\ssrc=["']([^"']+)["']/g,
  ];
  for (const re of res) for (const m of src.matchAll(re)) out.push(m[1]);
  return out;
}

test('the renderer and shell import nothing from src/client, nor anything outside icathos/ but packages', () => {
  const files = LANES.flatMap((l) => sources(path.join(icathos, l)));
  assert.ok(files.length > 5, 'found the sources');
  const bad: string[] = [];
  for (const f of files) {
    for (const s of specifiers(readFileSync(f, 'utf8'))) {
      if (/src[\\/]client/.test(s)) bad.push(`${path.relative(icathos, f)} -> ${s}`);
      if (s.startsWith('.')) {
        const target = path.resolve(path.dirname(f), s);
        if (!target.startsWith(icathos + path.sep)) bad.push(`${path.relative(icathos, f)} -> ${s} (outside icathos/)`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("the scene uses the Panels desk's panels only through their public entry, and the board not at all", () => {
  const files = sources(path.join(icathos, 'scene'));
  const panelsDir = path.join(icathos, 'panels');
  const boardDir = path.join(icathos, 'board');
  const rel = (p: string) => path.relative(icathos, p).split(path.sep).join('/');
  const used: string[] = [];
  for (const f of files) {
    for (const s of specifiers(readFileSync(f, 'utf8'))) {
      if (!s.startsWith('.')) continue;
      const target = path.resolve(path.dirname(f), s);
      if (target.startsWith(panelsDir + path.sep) || target.startsWith(boardDir + path.sep)) used.push(`${rel(f)} -> ${rel(target)}`);
    }
  }
  assert.deepEqual(used.sort(), ['scene/app.ts -> panels/index.js', 'scene/connect.ts -> panels/index.js']);
});

test('the boundary check itself catches an old-client import', () => {
  assert.deepEqual(specifiers(`import { x } from '../../src/client/world/x.js';\nimport('../src/client/y');`), ['../../src/client/world/x.js', '../src/client/y']);
  assert.deepEqual(specifiers(`import type { A } from "three";\nexport { b } from './b.js';`), ['three', './b.js']);
});
