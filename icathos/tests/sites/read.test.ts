// S4-D1: reading a site's status, read-only. A throwaway git repository stands in for the site's
// folder (cloned, so it has origin/main), and a local HTTP server on a free loopback port stands
// in for the live URLs. Nothing touches the real site, its folder, wrangler or the network.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GALEXII } from '../../sites/recipes/galexii.js';
import { nodeDeps, parseSiteLocal, readSite, type ReadDeps } from '../../sites/read.js';
import { BUNDLE_ONLY_IN_DEPLOY, judgeCheck, parseDeployState, redact, VERSION_UNKNOWN, whereOf } from '../../sites/status.js';

let root = '';
let site = '';
let stateFile = '';
const shas: Record<string, string> = {};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}
function put(repo: string, file: string, text: string): void {
  mkdirSync(join(repo, file, '..'), { recursive: true });
  writeFileSync(join(repo, file), text);
}
function commit(repo: string, name: string, title: string): void {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', title);
  shas[name] = git(repo, 'rev-parse', 'HEAD');
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'icathos-sites-'));
  const src = join(root, 'src');
  mkdirSync(src);
  git(src, 'init', '-q', '-b', 'main');
  put(src, 'package-lock.json', '{"v":1}\n');
  put(src, 'apps/api/src/db/migrations/0044_first.sql', 'select 1;\n');
  put(src, 'apps/api/src/db/migrations/index.ts', 'export {};\n');
  put(src, 'apps/api/src/index.ts', 'export const a = 1;\n');
  put(src, 'apps/web-host/index.html', '<p>1</p>\n');
  commit(src, 'base', 'Base');
  put(src, 'apps/web-host/index.html', '<p>2</p>\n');
  commit(src, 'web', 'Web: glass cards');
  put(src, 'apps/api/src/index.ts', 'export const a = 2;\n');
  put(src, 'apps/api/src/db/migrations/0045_second.sql', 'select 2;\n');
  commit(src, 'api', 'API: payouts by month');
  put(src, 'apps/web-host/index.html', '<p>3</p>\n');
  commit(src, 'leak', 'Docs: call it with ?token=abc123secret and password=hunter2');
  site = join(root, 'site');
  git(root, 'clone', '-q', src, site);
  git(site, 'fetch', '-q'); // a fresh clone has no FETCH_HEAD; the owner's copy has one from its last fetch
  stateFile = join(root, 'galexii-deploy.local.json');
  writeFileSync(stateFile, JSON.stringify({ lastApiCommit: shas.base.slice(0, 7), lastWebCommit: shas.base.slice(0, 7), lastMigration: '0044', lockHash: 'ABC', updatedAt: '2026-11-30T21:04:12', extra: 'ignored' }));
});

after(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** The real reader's effects, except GETs answered from a table, with every git call recorded. */
function deps(answers: Record<string, { status: number; body: string | null } | 'timeout'> = {}): ReadDeps & { gitCalls: string[][]; gets: string[] } {
  const real = nodeDeps();
  const gitCalls: string[][] = [];
  const gets: string[] = [];
  return {
    ...real,
    gitCalls,
    gets,
    async git(repo, args) {
      gitCalls.push([...args]);
      return real.git(repo, args);
    },
    async get(url) {
      gets.push(url);
      const a = answers[url];
      if (a === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      return a ?? { status: 200, body: '' };
    },
  };
}

const API = 'https://ao-hq-001-api.ao-hq-api.workers.dev';

test('readSite: the live version, what waits for each part, migrations, packages and health', async () => {
  const d = deps({
    [`${API}/health`]: { status: 200, body: '{"ok":true}' },
    [`${API}/v1/health/db`]: { status: 200, body: '{"db":"down"}' },
    'https://app.galexii.com/': { status: 200, body: null },
    'https://galexii-web.ao-hq-api.workers.dev/': 'timeout',
  });
  const s = await readSite(GALEXII, { repoPath: site, stateFile }, d);
  assert.equal(s.origin.kind, 'live');
  assert.deepEqual(s.main.kind === 'known' && s.main.sha, shas.leak);
  assert.ok(s.main.kind === 'known' && s.main.fetchedAt !== null, 'the clone has a FETCH_HEAD time');
  assert.deepEqual(s.state, { kind: 'known', updatedAt: '2026-11-30T21:04:12' });
  const [api, web] = s.parts;
  assert.deepEqual(api.deployed, { kind: 'known', sha: shas.base.slice(0, 7) });
  assert.deepEqual(api.version, { kind: 'unknown', reason: VERSION_UNKNOWN });
  // The API waits only for commits touching apps/api or packages.
  assert.ok(api.waiting.kind === 'known');
  assert.deepEqual(api.waiting.commits.map((c) => c.title), ['API: payouts by month']);
  assert.ok(web.waiting.kind === 'known');
  assert.equal(web.waiting.more, false);
  const full = [shas.leak, shas.api, shas.web];
  assert.equal(web.waiting.commits.length, 3);
  web.waiting.commits.forEach((c, i) => assert.ok(full[i].startsWith(c.sha) && c.sha.length >= 7, `${c.sha} is ${full[i]}`));
  // A secret-shaped commit title is hidden.
  assert.equal(web.waiting.commits[0].title, 'Docs: call it with ?token=[hidden] and password=[hidden]');
  assert.deepEqual(s.migrations, { kind: 'known', last: '0044', pending: ['0045_second'] });
  assert.deepEqual(s.packages, { kind: 'known', changed: false });
  assert.deepEqual(s.health.map((h) => [h.id, h.state, h.detail]), [
    ['api-health', 'up', null],
    ['db-health', 'down', 'The database answered "down".'],
    // A bundle check, read without a run: judged as a 200, and it says the bundle is checked only during a deploy.
    ['app', 'up', 'It answers. Whether it loads the newest bundle is checked only during a deploy.'],
    ['workers-dev', 'unknown', 'No answer in 10 s.'],
  ]);
  assert.deepEqual(s.health.map((h) => h.where), ['ao-hq-001-api.ao-hq-api.workers.dev/health', 'ao-hq-001-api.ao-hq-api.workers.dev/v1/health/db', 'app.galexii.com', 'galexii-web.ao-hq-api.workers.dev']);
  // Only the recipe's URLs are requested.
  assert.deepEqual(d.gets, GALEXII.checks.map((c) => c.url));
  // Only read-only git: rev-parse, log, ls-tree and diff --name-only. Never fetch, pull, switch, status or anything that writes.
  const subcommands = new Set(d.gitCalls.map((a) => a[0]));
  assert.deepEqual([...subcommands].sort(), ['diff', 'log', 'ls-tree', 'rev-parse']);
  for (const a of d.gitCalls.filter((x) => x[0] === 'diff')) assert.ok(a.includes('--name-only') && a.includes('--no-ext-diff') && a.includes('--no-textconv'));
});

test('readSite: package changes are seen; nothing in the site folder changes', async () => {
  const before = git(site, 'status', '--porcelain=v1', '--branch');
  const headBefore = git(site, 'rev-parse', 'HEAD');
  writeFileSync(stateFile, JSON.stringify({ lastApiCommit: shas.api.slice(0, 7), lastWebCommit: shas.api.slice(0, 7), lastMigration: '0045' }));
  try {
    const src = join(root, 'src');
    put(src, 'package-lock.json', '{"v":2}\n');
    commit(src, 'lock', 'Bump a package');
    git(site, 'fetch', '-q');
    const s = await readSite(GALEXII, { repoPath: site, stateFile }, deps());
    assert.deepEqual(s.packages, { kind: 'known', changed: true });
    assert.deepEqual(s.migrations, { kind: 'known', last: '0045', pending: [] });
    assert.ok(s.parts[0].waiting.kind === 'known' && s.parts[0].waiting.commits.length === 0, 'no API change since the API deploy');
    assert.equal(git(site, 'rev-parse', 'HEAD'), headBefore, 'the checkout did not move');
    assert.equal(git(site, 'status', '--porcelain=v1', '--branch').split('\n').slice(1).join('\n'), before.split('\n').slice(1).join('\n'), 'the working tree is unchanged');
  } finally {
    writeFileSync(stateFile, JSON.stringify({ lastApiCommit: shas.base.slice(0, 7), lastWebCommit: shas.base.slice(0, 7), lastMigration: '0044', updatedAt: '2026-11-30T21:04:12' }));
  }
});

test('readSite: whatever cannot be read is unknown, with its reason, and it never throws', async () => {
  const missing = await readSite(GALEXII, { repoPath: join(root, 'nope'), stateFile: join(root, 'nope.json') }, deps());
  assert.equal(missing.state.kind, 'unknown');
  assert.equal(missing.main.kind, 'unknown');
  for (const p of missing.parts) {
    assert.equal(p.deployed.kind, 'unknown');
    assert.equal(p.waiting.kind, 'unknown');
    assert.equal(p.version.kind, 'unknown');
  }
  assert.equal(missing.migrations?.kind, 'unknown');
  assert.equal(missing.packages?.kind, 'unknown');

  // A deployed commit this PC's copy doesn't have.
  writeFileSync(stateFile, JSON.stringify({ lastApiCommit: 'abcdef1', lastWebCommit: shas.base.slice(0, 7), lastMigration: '0044' }));
  try {
    const s = await readSite(GALEXII, { repoPath: site, stateFile }, deps());
    assert.deepEqual(s.parts[0].waiting, { kind: 'unknown', reason: "Its last deployed commit abcdef1 is not in this PC's copy." });
    assert.equal(s.parts[1].waiting.kind, 'known');
  } finally {
    writeFileSync(stateFile, JSON.stringify({ lastApiCommit: shas.base.slice(0, 7), lastWebCommit: shas.base.slice(0, 7), lastMigration: '0044', updatedAt: '2026-11-30T21:04:12' }));
  }

  // State values that aren't what they claim are dropped, never passed to git.
  const d = deps();
  writeFileSync(stateFile, JSON.stringify({ lastApiCommit: '--output=/tmp/x', lastWebCommit: 'HEAD~1', lastMigration: '44; rm' }));
  try {
    const s = await readSite(GALEXII, { repoPath: site, stateFile }, d);
    assert.deepEqual(s.parts.map((p) => p.deployed.kind), ['unknown', 'unknown']);
    assert.equal(s.migrations?.kind, 'unknown');
    assert.ok(!d.gitCalls.flat().some((a) => a.includes('--output') || a.includes('HEAD~1')));
  } finally {
    writeFileSync(stateFile, JSON.stringify({ lastApiCommit: shas.base.slice(0, 7), lastWebCommit: shas.base.slice(0, 7), lastMigration: '0044', updatedAt: '2026-11-30T21:04:12' }));
  }
});

test('parseDeployState reads only the recipe keys, each in its own shape', () => {
  const s = parseDeployState('﻿{"lastApiCommit":"9e8d7c6","lastWebCommit":"NOT A SHA","lastMigration":"0044","lockHash":"x","updatedAt":"2026-11-30T21:04:12","password":"x"}', GALEXII);
  assert.deepEqual(s, { kind: 'known', state: { commits: { lastApiCommit: '9e8d7c6', lastWebCommit: null }, lastMigration: '0044', updatedAt: '2026-11-30T21:04:12' } });
  assert.equal(parseDeployState('nope', GALEXII).kind, 'unknown');
  assert.equal(parseDeployState('[1]', GALEXII).kind, 'unknown');
});

test('parseSiteLocal takes two absolute paths and nothing else', () => {
  const abs = join(root, 'x');
  assert.deepEqual(parseSiteLocal({ repoPath: abs, stateFile: abs, token: 'x' }), { repoPath: abs, stateFile: abs });
  for (const bad of [null, [], {}, { repoPath: 'relative', stateFile: abs }, { repoPath: abs }, { repoPath: abs, stateFile: `${abs}\n` }]) {
    assert.equal(parseSiteLocal(bad), null, JSON.stringify(bad));
  }
});

test('judgeCheck: 200 with the expected body is up; anything else is down, with why', () => {
  const c = (expect: 'json-ok' | 'json-db-up' | 'http-200') => ({ id: 'x', label: 'X', part: 'api', url: 'https://example.com/', expect });
  assert.equal(judgeCheck(c('json-ok'), 200, { ok: true }).state, 'up');
  assert.equal(judgeCheck(c('json-ok'), 200, { ok: 'true' }).state, 'down');
  assert.equal(judgeCheck(c('json-db-up'), 200, { db: 'up' }).state, 'up');
  assert.equal(judgeCheck(c('http-200'), 200, null).state, 'up');
  assert.deepEqual(judgeCheck(c('http-200'), 302, null), { state: 'down', detail: 'It redirects (HTTP 302); redirects are not followed.' });
  assert.deepEqual(judgeCheck(c('http-200'), 503, null), { state: 'down', detail: 'HTTP 503' });
  assert.equal(judgeCheck(c('json-db-up'), 200, { db: 'ghp_' + 'A'.repeat(30) }).detail?.includes('ghp_AAAA'), false);
});

test('judgeCheck for the bundle check: the exact quoted path during a deploy; a 200 with that said without one', () => {
  const c = { id: 'app', label: 'App', part: 'web', url: 'https://example.com/', expect: 'html-references-bundle' as const };
  const ref = '/_expo/static/js/web/entry-0123456789abcdef.js';
  const html = (src: string) => `<html><body><script src="${src}" defer></script></body></html>`;
  assert.deepEqual(judgeCheck(c, 200, html(ref), ref), { state: 'up', detail: null });
  assert.equal(judgeCheck(c, 200, `<script src='${ref}'></script>`, ref).state, 'up');
  // An old bundle, a longer name that merely contains it, the name unquoted in text, no body, a JSON body: not up.
  for (const body of [html('/_expo/static/js/web/entry-fedcba9876543210.js'), html(`${ref}x`), html(`/cdn${ref}`), `see ${ref} here`, null, { ok: true }]) {
    const j = judgeCheck(c, 200, body, ref);
    assert.equal(j.state, 'down', JSON.stringify(body));
    assert.match(j.detail ?? '', /doesn't load this deploy's bundle \(entry-0123456789abcdef\.js\) yet/);
  }
  assert.deepEqual(judgeCheck(c, 503, html(ref), ref), { state: 'down', detail: 'HTTP 503' });
  // The read-only panel has no run: judged as a 200, never claiming the bundle matches.
  assert.deepEqual(judgeCheck(c, 200, null), { state: 'up', detail: BUNDLE_ONLY_IN_DEPLOY });
  assert.equal(judgeCheck(c, 404, null).state, 'down');
});

test('redact hides tokens, keys, passwords and URL credentials; whereOf drops scheme, query and credentials', () => {
  for (const [input, hidden] of [
    ['use ghp_' + 'A'.repeat(36), 'ghp_'],
    ['github_pat_' + 'B'.repeat(30), 'github_pat_'],
    ['key sk-' + 'c'.repeat(30), 'sk-c'],
    ['https://user:pa55@example.com/x', 'pa55'],
    ['?access_token=zzz111', 'zzz111'],
    ['password: hunter2', 'hunter2'],
    ['Authorization: Bearer abcdefghijkl', 'abcdefghijkl'],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'dozjgNryP4J3'],
  ]) assert.ok(!redact(input).includes(hidden), `${input} -> ${redact(input)}`);
  assert.equal(redact('Fix the f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4 regression'), 'Fix the f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4 regression', 'commit SHAs are not secrets');
  assert.equal(redact('x'.repeat(300)).length, 200);
  assert.equal(whereOf('https://u:p@example.com/health?token=x#y'), 'example.com/health');
  assert.equal(whereOf('https://app.galexii.com/'), 'app.galexii.com');
});

test('nodeDeps().get: GET only, redirects not followed, at most 4 KB of a body', async () => {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} cookie=${req.headers.cookie ?? ''} auth=${req.headers.authorization ?? ''}`);
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/elsewhere' });
      res.end();
    } else if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('x'.repeat(100_000));
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  try {
    const get = nodeDeps().get;
    assert.deepEqual(await get(`http://127.0.0.1:${port}/health`, 5000), { status: 200, body: '{"ok":true}' });
    const r = await get(`http://127.0.0.1:${port}/redirect`, 5000);
    assert.equal(r.status, 302);
    assert.equal(r.body, null);
    const big = await get(`http://127.0.0.1:${port}/big`, 5000);
    assert.ok(big.body !== null && big.body.length <= 4096);
    // The deploy's bundle check reads up to 64 KB of a page; a larger one is cut, not failed; nothing asks for more.
    const page = await get(`http://127.0.0.1:${port}/big`, 5000, 64 * 1024);
    assert.equal(page.status, 200);
    assert.equal(page.body?.length, 64 * 1024);
    const over = await get(`http://127.0.0.1:${port}/big`, 5000, 10_000_000);
    assert.equal(over.body?.length, 64 * 1024, 'never more than 64 KB, whatever is asked');
    assert.deepEqual(seen.map((s) => s.split(' ')[0]), ['GET', 'GET', 'GET', 'GET', 'GET']);
    assert.ok(!seen.some((s) => s.includes('/elsewhere')), 'the redirect was not followed');
    assert.ok(seen.every((s) => s.endsWith('cookie= auth=')), 'no cookie or authorization was sent');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
