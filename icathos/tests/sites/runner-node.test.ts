// S4-D2: the runner's real file effects, in a throwaway folder: the per-site lock, the run record and the atomic
// state write. No wrangler, npm, deploy or network here; the one program run is `git --version`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeRunnerDeps } from '../../sites/runner-node.js';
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

test('a program runs with an argument list and the clean environment only', async () => {
  const deps = nodeRunnerDeps();
  const r = await deps.exec('git', ['--version'], { repo: dir, cwd: dir, env: cleanEnv(process.env), timeoutMs: 15_000 });
  assert.equal(r.code, 0);
  assert.match(r.out, /git version/);
  const missing = await deps.exec('wrangler', ['--version'], { repo: dir, cwd: dir, env: cleanEnv(process.env), timeoutMs: 15_000 });
  assert.equal(missing.code, -1, 'no wrangler in the throwaway folder: said, never looked up on PATH');
  assert.match(missing.out, /not found/);
});
