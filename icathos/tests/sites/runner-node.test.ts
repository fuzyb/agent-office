// S4-D2: the runner's real file effects, in a throwaway folder: the per-site lock, the run record and the atomic
// state write. No wrangler, npm, deploy or network here; the one program run is `git --version`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeRunnerDeps, scanBuilt } from '../../sites/runner-node.js';
import { cleanEnv } from '../../sites/runner.js';

const dir = mkdtempSync(join(tmpdir(), 'icathos-runner-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('the lock is exclusive, and its release frees it', async () => {
  const deps = nodeRunnerDeps();
  const file = join(dir, 'sites', 'galexii.lock');
  const release = await deps.lock(file);
  assert.ok(release);
  assert.equal(await deps.lock(file), null, 'a second run of the same site is refused');
  await release!();
  assert.equal(existsSync(file), false);
  const again = await deps.lock(file);
  assert.ok(again);
  await again!();
});

test('the run record is appended line by line, in a folder it makes; the state write is whole or nothing', async () => {
  const deps = nodeRunnerDeps();
  const rec = join(dir, 'home', 'sites', 'galexii.jsonl');
  await deps.append(rec, '{"kind":"a"}');
  await deps.append(rec, '{"kind":"b"}');
  assert.equal(readFileSync(rec, 'utf8'), '{"kind":"a"}\n{"kind":"b"}\n');
  const state = join(dir, 'state.json');
  writeFileSync(state, '{"old":true}');
  await deps.writeTextAtomic(state, '{"new":true}\n');
  assert.equal(readFileSync(state, 'utf8'), '{"new":true}\n');
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'no temporary file left');
  if (process.platform !== 'win32') assert.equal(statSync(rec).mode & 0o777, 0o600);
  assert.equal(await deps.readText(state, 1024), '{"new":true}\n');
  await assert.rejects(deps.readText(state, 3), 'a file over the limit is not read');
});

test('check 1, scanBuilt: finds the address in a *.js file under the build folder, read only, within its bounds', async () => {
  const out = join(dir, 'build', '_expo');
  const js = join(out, 'static', 'js', 'web');
  mkdirSync(js, { recursive: true });
  const API = 'https://api.example.test';
  writeFileSync(join(js, 'entry-0123456789abcdef.js'), 'var a=1;');
  writeFileSync(join(out, 'notes.txt'), API, 'utf8'); // not a .js file: never counts
  assert.deepEqual(await scanBuilt(out, API), { found: false, files: 1 });
  writeFileSync(join(js, 'chunk-1.js'), `fetch("${API}/v1/x")`);
  assert.equal((await scanBuilt(out, API))?.found, true);
  // Its bounds: past them it can't tell (null), never "found".
  assert.equal(await scanBuilt(out, 'absent', { files: 1, bytes: 1e9 }), null);
  assert.equal(await scanBuilt(out, 'absent', { files: 100, bytes: 5 }), null);
  // A missing folder, a file given as the folder, or no needle: can't tell.
  assert.equal(await scanBuilt(join(dir, 'nope'), API), null);
  assert.equal(await scanBuilt(join(js, 'chunk-1.js'), API), null);
  assert.equal(await scanBuilt(out, ''), null);
  // fileNames: names of plain files only.
  const names = await nodeRunnerDeps().fileNames(js);
  assert.deepEqual(names?.sort(), ['chunk-1.js', 'entry-0123456789abcdef.js']);
  assert.equal(await nodeRunnerDeps().fileNames(join(dir, 'nope')), null);
});

test('check 1 never follows a link out of the build folder', async (t) => {
  const out = join(dir, 'linked', 'out');
  const outside = join(dir, 'linked', 'outside');
  mkdirSync(out, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.js'), 'https://api.example.test');
  try {
    // Named like a script, so only "is it a plain file" keeps it out.
    symlinkSync(outside, join(out, 'escape.js'), 'junction');
  } catch {
    t.skip('this machine does not allow links here');
    return;
  }
  assert.deepEqual(await scanBuilt(out, 'https://api.example.test'), { found: false, files: 0 });
  assert.deepEqual(await nodeRunnerDeps().fileNames(out), [], 'a link is not a plain file');
});

test('a program runs with an argument list and the clean environment only', async () => {
  const deps = nodeRunnerDeps();
  const r = await deps.exec('git', ['--version'], { repo: dir, cwd: dir, env: cleanEnv(process.env), timeoutMs: 15_000 });
  assert.equal(r.code, 0);
  assert.match(r.out, /git version/);
  const missing = await deps.exec('wrangler', ['--version'], { repo: dir, cwd: dir, env: cleanEnv(process.env), timeoutMs: 15_000 });
  assert.equal(missing.code, -1, 'no wrangler in the throwaway folder: said, never looked up on PATH');
  assert.match(missing.out, /not found/);
});
