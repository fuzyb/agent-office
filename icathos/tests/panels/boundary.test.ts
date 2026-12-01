// The panels are part of the new app: they import nothing from the old office client (src/client),
// nothing from outside icathos/ except packages, no UI framework, and they never write the
// contract's folder (icathos/api/ is the Backend desk's). Text never goes in through innerHTML.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const icathos = path.resolve(import.meta.dirname, '../..');
const LANES = ['panels', 'board'];

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) return e === 'node_modules' || e === 'dist' ? [] : sources(p);
    return /\.(ts|mts|cts|js|mjs|html|css)$/.test(e) ? [p] : [];
  });
}

function specifiers(src: string): string[] {
  const out: string[] = [];
  const res = [
    /\bimport\s+(?:type\s+)?(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?[^'";]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /@import\s+(?:url\()?['"]([^'"]+)['"]/g,
    /<script[^>]*\ssrc=["']([^"']+)["']/g,
  ];
  for (const re of res) for (const m of src.matchAll(re)) out.push(m[1]);
  return out;
}

const files = LANES.flatMap((l) => sources(path.join(icathos, l)));

test('the panels import nothing from src/client, nothing outside icathos/, and only allowed packages', () => {
  assert.ok(files.length >= 8, 'found the sources');
  // Packages the panels may use: Vite (preview config) and Node built-ins (config, tests). No React, no lit.
  const allowedBare = /^(vite|node:.*)$/;
  const bad: string[] = [];
  for (const f of files) {
    for (const s of specifiers(readFileSync(f, 'utf8'))) {
      const rel = path.relative(icathos, f);
      if (/src[\\/]client/.test(s)) bad.push(`${rel} -> ${s}`);
      if (s.startsWith('.')) {
        const target = path.resolve(path.dirname(f), s);
        if (!target.startsWith(icathos + path.sep)) bad.push(`${rel} -> ${s} (outside icathos/)`);
      } else if (!allowedBare.test(s)) {
        bad.push(`${rel} -> ${s} (package not allowed in the panels)`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('no innerHTML or insertAdjacentHTML: data reaches the DOM as text only', () => {
  const bad = files.filter((f) => f.endsWith('.ts') && /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad.map((f) => path.relative(icathos, f)), []);
});

test('the boundary check itself catches a bad import', () => {
  assert.deepEqual(specifiers(`import { x } from '../../src/client/world/x.js';\nimport('react');`), ['../../src/client/world/x.js', 'react']);
});
