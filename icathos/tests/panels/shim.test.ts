// The owner's rule: the panels consume icathos/api/ and never redefine it. #21 is on main, so the
// temporary shim (panels/contract.ts) is gone and the panels import the contract's own types. These
// tests hold that: no shim, no panel type that redeclares an API name, and nothing from the API but
// its types, its two display helpers, the track stream's own thread rule (`threadWith`), its
// media-URL rule (`isMediaUrl`) and the rundown's own composer (`composeRundown`).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const icathos = path.resolve(import.meta.dirname, '../..');
const panels = path.join(icathos, 'panels');

// panels/tray/ (#31) is a self-contained module with its own tsconfig and tests, like board/; it is
// checked there, so these tests cover the HUD panels' own files only.
const OWN_MODULES = new Set([path.join(panels, 'tray')]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    if (OWN_MODULES.has(p)) return [];
    return statSync(p).isDirectory() ? sources(p) : e.endsWith('.ts') ? [p] : [];
  });
}
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const code = (f: string) => read(f).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const rel = (f: string) => path.relative(icathos, f).replace(/\\/g, '/');

test('the temporary shim is gone', () => {
  assert.ok(!readdirSync(panels).includes('contract.ts'), 'panels/contract.ts is deleted');
  const still = sources(panels).filter((f) => /from '[^']*contract\.js'/.test(read(f)));
  assert.deepEqual(still.map(rel), []);
});

test('no panel redeclares a type the API exports', () => {
  const apiNames = new Set(
    sources(path.join(icathos, 'api')).flatMap((f) => [...read(f).matchAll(/^export (?:type|interface|class) (\w+)/gm)].map((m) => m[1])),
  );
  assert.ok(apiNames.has('Snapshot') && apiNames.has('ProviderUsage') && apiNames.has('Command'), 'found the API names');
  const clashes = sources(panels).flatMap((f) =>
    [...code(f).matchAll(/^\s*(?:export\s+)?(?:type|interface) (\w+)\b/gm)].filter((m) => apiNames.has(m[1])).map((m) => `${rel(f)}: ${m[1]}`),
  );
  assert.deepEqual(clashes, []);
});

test('from the API the panels take only types, plus describeWindow, describeToday, threadWith, isMediaUrl and composeRundown', () => {
  const values: string[] = [];
  for (const f of sources(panels)) {
    for (const m of code(f).matchAll(/^import (?!type )\{([^}]*)\} from '((?:\.\.\/)+api\/[\w-]+\.js)'/gm)) {
      const names = m[1].split(',').map((s) => s.trim()).filter((s) => s && !s.startsWith('type '));
      for (const n of names) values.push(`${rel(f)}: ${n} from ${m[2]}`);
    }
  }
  // threadWith: the contract's own rule for the owner's thread with a unit or a district.
  // isMediaUrl: the contract's own rule for which media files may be loaded (only same-origin media paths).
  // composeRundown: the contract composes the briefing.
  assert.deepEqual(values.sort(), [
    'panels/media-view.ts: isMediaUrl from ../api/track.js',
    'panels/panels.ts: composeRundown from ../api/rundown.js',
    'panels/talk-view.ts: threadWith from ../api/track.js',
    'panels/usage-view.ts: describeToday from ../api/usage.js',
    'panels/usage-view.ts: describeWindow from ../api/usage.js',
  ]);
});
