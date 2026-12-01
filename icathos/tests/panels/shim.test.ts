// The owner's rule for the temporary contract shim (panels/contract.ts): consume icathos/api/ and
// never redefine it. Until #21 merges, the shim may only be a minimal, read-only mirror of #21 at
// 07de8e8 (just the fields the panels read), clearly marked TEMPORARY, with no logic beyond reading.
// These tests hold it to that.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const panels = path.resolve(import.meta.dirname, '../../panels');
const shim = readFileSync(path.join(panels, 'contract.ts'), 'utf8').replace(/\r\n/g, '\n');
const code = shim.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('the shim is marked as a temporary read-only mirror of #21 at 07de8e8, deleted when #21 merges', () => {
  assert.equal(shim.split('\n')[0], '// TEMPORARY read-only mirror of icathos/api (#21) at 07de8e8; deleted when #21 merges.');
  assert.match(shim, /07de8e8e48307628f16c8d834ecd77b652f6370b/, 'names the full head it mirrors');
});

test('the shim is read-only: every field and array it declares is readonly', () => {
  const members = code.split('\n').filter((l) => /^\s+\w+\??:/.test(l) || /^\s+readonly\s/.test(l));
  assert.ok(members.length > 20, 'found the members');
  assert.deepEqual(members.filter((l) => !/^\s+readonly\s/.test(l)), [], 'every member is readonly');
  assert.doesNotMatch(code, /:\s*(?!readonly)\w+\[\]/, 'every array is a readonly array');
  for (const m of code.matchAll(/\{([^{}]*)\}/g)) {
    for (const f of m[1].split(';').map((s) => s.trim()).filter((s) => /^\w+\??:/.test(s))) assert.fail(`inline object field not readonly: ${f}`);
  }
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
