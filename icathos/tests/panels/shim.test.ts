// The owner's rule for the temporary contract shim (panels/contract.ts): consume icathos/api/ and
// never redefine it. Until #21 merges, the shim may only be minimal (just the fields the panels read),
// clearly marked TEMPORARY, and free of logic. These tests hold it to that.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const panels = path.resolve(import.meta.dirname, '../../panels');
const shim = readFileSync(path.join(panels, 'contract.ts'), 'utf8').replace(/\r\n/g, '\n');
const code = shim.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('the shim is marked TEMPORARY and says to delete it when #21 merges', () => {
  assert.equal(shim.split('\n')[0], '// TEMPORARY: mirrors icathos/api (#21), delete when #21 merges.');
});

test('the shim has no logic: only exported types and interfaces', () => {
  assert.doesNotMatch(code, /\bfunction\b|=>|\bclass\b|\b(const|let|var)\s/, 'no functions, classes or values');
  for (const stmt of code.split('\n').filter((l) => /^\S/.test(l) && l.trim() !== '}')) {
    assert.match(stmt, /^export (type|interface) /, `top-level statement is a type: ${stmt}`);
  }
});

test('the shim is minimal: every field it declares is read by the panels', () => {
  const fields = [...code.matchAll(/^\s+readonly (\w+)\??:/gm)].map((m) => m[1]);
  assert.ok(fields.length > 20, 'found the fields');
  const others = readdirSync(panels)
    .filter((f) => f.endsWith('.ts') && f !== 'contract.ts' && f !== 'fixture-snapshot.ts')
    .map((f) => readFileSync(path.join(panels, f), 'utf8'))
    .join('\n');
  const unread = [...new Set(fields)].filter((f) => !new RegExp(`\\.${f}\\b|\\b${f}:|\\{[^}]*\\b${f}\\b[^}]*\\}\\s*=`).test(others));
  assert.deepEqual(unread, [], 'fields declared but never read');
});

test('nothing in the panels imports a value from the shim (types only)', () => {
  const bad = readdirSync(panels)
    .filter((f) => f.endsWith('.ts') && f !== 'contract.ts')
    .filter((f) => /import\s+\{[^}]*\}\s+from\s+'\.\/contract\.js'/.test(readFileSync(path.join(panels, f), 'utf8').replace(/import type \{[^}]*\}/g, '')));
  assert.deepEqual(bad, []);
});
