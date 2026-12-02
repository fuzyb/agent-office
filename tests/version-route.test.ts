// S4-U2: GET /api/version, the commit this office runs, for the Icathos launcher's health gate
// (icathos/docs/stage4-plan.md section 3.2, step 6). Public like /api/health; GET only; only the SHA.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pageRoutes } from '../src/server/http/routes/pages.js';
import { appDirOf, commitOf, officeCommit } from '../src/server/version.js';

const root = path.join(import.meta.dirname, '..');

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
}

test('commitOf: the full commit of a checkout; null for a folder that is not one', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ao-version-'));
  try {
    assert.equal(commitOf(dir), null, 'not a git checkout');
    git(dir, 'init', '-q');
    assert.equal(commitOf(dir), null, 'a repository with no commit yet');
    writeFileSync(path.join(dir, 'a.txt'), 'a');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'one');
    const sha = git(dir, 'rev-parse', 'HEAD');
    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.equal(commitOf(dir), sha);
    // A detached checkout of one commit, as a release folder is (git worktree add --detach).
    const wt = path.join(dir, 'release');
    git(dir, 'worktree', 'add', '-q', '--detach', wt, sha);
    assert.equal(commitOf(wt), sha);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appDirOf and officeCommit: this office's own folder and its commit", () => {
  assert.equal(path.resolve(appDirOf(path.join(root, 'src', 'server')) ?? ''), path.resolve(root));
  const sha = officeCommit();
  // This checkout is a git checkout: the answer is its HEAD.
  assert.equal(sha, git(root, 'rev-parse', 'HEAD'));
  assert.equal(officeCommit(), sha, 'read once and kept');
});

async function ask(method: string) {
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const req = { method, headers: {} } as http.IncomingMessage;
  await pageRoutes.version.handle({} as never, { req, res, url: new URL('http://x/api/version'), path: '/api/version' } as never);
  return { status: out.status, json: out.text ? JSON.parse(out.text) : undefined };
}

test('GET /api/version answers {sha} and nothing else; other methods are refused', async () => {
  const r = await ask('GET');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['sha']);
  assert.equal(r.json.sha, officeCommit());
  assert.equal((await ask('POST')).status, 405);
});

test('the commit is read once as the office loads, never on a request (Reviewer D): the first caller cannot stall it', () => {
  const src = readFileSync(path.join(root, 'src', 'server', 'http', 'routes', 'pages.ts'), 'utf8');
  assert.match(src, /^const OFFICE_COMMIT = officeCommit\(\);$/m, 'computed at module load, when the routes are loaded at start-up');
  const route = src.slice(src.indexOf('  version: {'), src.indexOf('\n', src.indexOf('  version: {')));
  assert.match(route, /sha: OFFICE_COMMIT/);
  assert.doesNotMatch(route, /officeCommit\(/, 'the handler never calls git');
});

test('registered as public, right after /api/health, before the sign-in check', async () => {
  assert.deepEqual([pageRoutes.version.path, pageRoutes.version.auth], ['/api/version', 'public']);
  const { routes } = await import('../src/server/http/routes/index.js');
  const i = routes.indexOf(pageRoutes.version);
  assert.equal(i, routes.indexOf(pageRoutes.health) + 1);
  assert.ok(i < routes.findIndex((r: { auth: string }) => r.auth === 'session'));
});
