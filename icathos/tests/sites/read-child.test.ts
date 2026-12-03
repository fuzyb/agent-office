import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleRead, type ReadChildDeps } from '../../sites/read-child.js';
import { FIXTURE_GALEXII } from '../../sites/fixture.js';
const MESSAGE = { t: 'read-sites', dataDir: join(import.meta.dirname, 'data'), appRoot: join(import.meta.dirname, 'app') };
function world() {
  let settings = 0, reads = 0;
  const deps: ReadChildDeps = { settings: async () => { settings++; return { repoPath: '/site', stateFile: '/state.json' }; }, read: async () => { reads++; return FIXTURE_GALEXII; }, effects: { now: () => Date.UTC(2026, 11, 2) } as never };
  return { deps, calls: () => [settings, reads] };
}
test('a fixed IPC request reads the reviewed site and exposes only projected public status', async () => {
  const w = world(); const answer = await handleRead(MESSAGE, w.deps);
  assert.deepEqual(w.calls(), [1, 1]); assert.equal(answer?.sites[0].origin.kind, 'live');
  assert.equal(JSON.stringify(answer).includes('/site'), false);
});
test('invalid IPC, caller selectors, paths inside the app, and relative folders read nothing', async () => {
  for (const message of [null, {}, { ...MESSAGE, t: 'deploy' }, { ...MESSAGE, siteId: 'galexii' }, { ...MESSAGE, path: '/private' }, { ...MESSAGE, dataDir: '.' }, { ...MESSAGE, appRoot: '.' }, { ...MESSAGE, dataDir: join(MESSAGE.appRoot, 'data') }]) {
    const w = world(); assert.equal(await handleRead(message, w.deps), null); assert.deepEqual(w.calls(), [0, 0]);
  }
});
test('missing settings or read failures give safe unknown readings, never a raw exception', async () => {
  for (const failAt of ['settings', 'read'] as const) {
    const w = world(); w.deps[failAt] = async () => { throw Error('postgresql://secret@db.internal.example F:/private'); };
    const answer = await handleRead(MESSAGE, w.deps);
    assert.equal(answer?.sites[0].main.kind, 'unknown');
    assert.doesNotMatch(JSON.stringify(answer), /db.internal|F:\/private|postgresql/);
  }
});
test('the worker contains no write, deploy, rollback, wrangler, or git-fetch implementation', () => {
  const src = readFileSync(join(import.meta.dirname, '../../sites/read-child.ts'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /writeFile|appendFile|mkdir|unlink|rename|console\.|process\.env|from ['"].*(?:deploy|rollback|runner)|wrangler|\bfetch\s*\(/);
  const reader = readFileSync(join(import.meta.dirname, '../../sites/read.ts'), 'utf8');
  assert.doesNotMatch(reader, /args:\s*\[\s*['"](?:fetch|pull|checkout|reset)/);
});
