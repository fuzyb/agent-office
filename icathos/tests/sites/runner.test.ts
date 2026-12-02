// S4-D2: the deploy runner, against a STUB world only: a stub git, npm and wrangler, a stub network, and files in
// memory. No real wrangler, npm, deploy, network or secret is used anywhere in these tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { GALEXII } from '../../sites/recipes/galexii.js';
import type { Exe } from '../../sites/recipes/recipe.js';
import { GIT_SAFE } from '../../sites/read.js';
import {
  cleanEnv, confirmOk, deploy, DeployPassword, liveVersion, parseRunnerLocal,
  type DeployRequest, type ExecResult, type RunEvent, type RunnerDeps, type RunnerLocal,
} from '../../sites/runner.js';
import { programFor } from '../../sites/runner-node.js';

// ── The stub world ───────────────────────────────────────────────────────────

const HEAD = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
const SHORT = HEAD.slice(0, 7);
const LAST_API = '1111111';
const LAST_WEB = '2222222';
const ACCOUNT = 'abcdef0123456789abcdef0123456789'; // a made-up 32-hex id, only in this test
const V = { apiBefore: '0a0a0a0a-1111-4111-8111-111111111111', apiAfter: '0b0b0b0b-2222-4222-8222-222222222222', webBefore: '0c0c0c0c-3333-4333-8333-333333333333', webAfter: '0d0d0d0d-4444-4444-8444-444444444444' };
// A made-up password, used only by these tests, with characters that need URL encoding.
const DUMMY_PASSWORD = 'stub-Pa55:w/rd@%"x';

const status = (id: string) => `Created:  2026-12-01T12:00:00.000Z\nAuthor:   someone@example.com\nSource:   Upload\nVersion(s):  (100%) ${id}\n                 Created:  2026-12-01T12:00:00.000Z\n`;

interface Call { exe: Exe; args: string[]; cwd: string; env: Record<string, string> }

function world(over: Partial<{
  dirty: string; pull: number; head: string; apiChanged: boolean; webChanged: boolean; lockChanged: boolean; migrations: string[]; lastMigration: string;
  whoami: ExecResult; apiStatus: ExecResult[]; webStatus: ExecResult[]; fail: (exe: Exe, args: string[]) => ExecResult | undefined;
  holders: { pid: number; name: string }[] | null; lockHeld: boolean; appendFails: (line: string) => boolean;
  get: (url: string) => { status: number; body: string | null }; migrateEcho: boolean; baseEnv: Record<string, string>;
}> = {}) {
  const calls: Call[] = [];
  const records: string[] = [];
  const writes: { path: string; text: string }[] = [];
  const gets: string[] = [];
  const sleeps: number[] = [];
  let clock = Date.parse('2026-12-02T15:00:00.000Z');
  let stateText = JSON.stringify({ lastApiCommit: LAST_API, lastWebCommit: LAST_WEB, lastMigration: over.lastMigration ?? '0041', lockHash: 'keep-me', updatedAt: '2026-12-01T10:00:00Z' });
  const apiStatus = over.apiStatus ?? [{ code: 0, out: status(V.apiBefore) }, { code: 0, out: status(V.apiAfter) }];
  const webStatus = over.webStatus ?? [{ code: 0, out: status(V.webBefore) }, { code: 0, out: status(V.webAfter) }];
  let locked = over.lockHeld ?? false;
  const deps: RunnerDeps = {
    async exec(exe, args, o) {
      const a = [...args];
      calls.push({ exe, args: a, cwd: o.cwd, env: { ...o.env } });
      const failed = over.fail?.(exe, a);
      if (failed) return failed;
      clock += 1000;
      if (exe === 'git') {
        const g = a.slice(GIT_SAFE.length);
        const s = g.join(' ');
        if (s === 'status --porcelain') return { code: 0, out: over.dirty ?? '' };
        if (s === 'switch main') return { code: 0, out: "Already on 'main'" };
        if (s === 'pull --ff-only') return { code: over.pull ?? 0, out: over.pull ? 'fatal: Not possible to fast-forward' : 'Updating' };
        if (s === 'rev-parse --short HEAD') return { code: 0, out: (over.head ?? HEAD).slice(0, 7) };
        if (s === 'rev-parse HEAD') return { code: 0, out: `${over.head ?? HEAD}\n` };
        if (g[0] === 'ls-tree') return { code: 0, out: (over.migrations ?? ['0040_a.sql', '0041_b.sql']).map((n) => `apps/api/src/db/migrations/${n}`).join('\n') };
        if (g[0] === 'diff') {
          const paths = g.slice(g.indexOf('--') + 1).join(' ');
          if (paths === 'package-lock.json') return { code: 0, out: over.lockChanged ? 'package-lock.json' : '' };
          if (paths === 'apps/api packages') return { code: 0, out: over.apiChanged === false ? '' : 'apps/api/src/x.ts' };
          return { code: 0, out: over.webChanged === false ? '' : 'apps/web-host/src/y.ts' };
        }
        if (g[0] === 'log') return { code: 0, out: `${SHORT} Add a thing\nabc1234 token=ghp_ABCDEFGHIJKLMNOPQRSTUVWX fix` };
        return { code: 0, out: '' };
      }
      if (exe === 'npm') {
        if (a[0] === 'ci') return { code: 0, out: 'added 10 packages' };
        if (a[1] === 'db:migrate') {
          const url = o.env.DATABASE_URL ?? '';
          // A careless migration tool that prints the URL and the bare password, even on a line the filter keeps.
          const echo = over.migrateEcho ? `\nconnecting to ${url}\npassword is ${DUMMY_PASSWORD}\nRoles: login as postgres with ${DUMMY_PASSWORD} and ${encodeURIComponent(DUMMY_PASSWORD)}` : '';
          return { code: 0, out: `> migrate${echo}\nTarget: production\nApplied 0042_c\nsome debug line` };
        }
        if (a[1] === 'build:production') return { code: 0, out: 'built' };
      }
      if (exe === 'wrangler') {
        if (a[0] === 'whoami') return over.whoami ?? { code: 0, out: `You are logged in with an OAuth Token, associated with the email someone@example.com.\n| Office | ${ACCOUNT} |` };
        if (a[0] === 'deployments') return (o.cwd.endsWith('api') ? apiStatus : webStatus).shift() ?? { code: 1, out: 'no more' };
        if (a[0] === 'deploy') return { code: 0, out: 'Uploaded. Deployed.' };
      }
      return { code: 99, out: `the stub has no ${exe} ${a.join(' ')}` };
    },
    async readText() {
      return stateText;
    },
    async writeTextAtomic(path, text) {
      writes.push({ path, text });
      stateText = text;
    },
    async append(_path, line) {
      if (over.appendFails?.(line)) throw new Error('disk full');
      records.push(line);
    },
    async lock() {
      if (locked) return null;
      locked = true;
      return async () => {
        locked = false;
      };
    },
    async holders() {
      return over.holders === undefined ? [] : over.holders;
    },
    async get(url) {
      gets.push(url);
      return over.get ? over.get(url) : url.endsWith('/health') ? { status: 200, body: '{"ok":true}' } : url.endsWith('/db') ? { status: 200, body: '{"db":"up"}' } : { status: 200, body: '<html></html>' };
    },
    baseEnv: () => over.baseEnv ?? { PATH: '/bin', USERPROFILE: '/home/owner', APPDATA: '/home/owner/AppData' },
    now: () => clock,
    async sleep(ms) {
      sleeps.push(ms);
      clock += ms;
    },
  };
  return { deps, calls, records, writes, gets, sleeps, state: () => stateText };
}

const LOCAL: RunnerLocal = {
  repoPath: '/sites/galexii', stateFile: '/sites/galexii-deploy.local.json', cloudflareAccountId: ACCOUNT,
  database: { ref: 'stubref123', pooler: 'pooler.example.test', caFile: '/sites/ca.pem' }, recordDir: '/icathos/sites',
};

const req = (over: Partial<DeployRequest> = {}): DeployRequest => ({
  siteId: 'galexii', scope: 'all', commit: SHORT, confirm: `galexii ${SHORT}`, by: { id: 'acc-owner', name: 'Sky' }, migrations: null, ...over,
});

const ran = (w: ReturnType<typeof world>) => w.calls.map((c) => `${c.exe} ${(c.exe === 'git' ? c.args.slice(GIT_SAFE.length) : c.args).join(' ')}`);
const kinds = (w: ReturnType<typeof world>) => w.records.map((l) => JSON.parse(l).kind as string);
const deploys = (w: ReturnType<typeof world>) => ran(w).filter((c) => /^wrangler deploy\b/.test(c) || /db:migrate|build:production/.test(c));

// ── Tests ────────────────────────────────────────────────────────────────────

test('a full deploy: rollback points first, then the steps (with --keep-vars), then the live checks, then the record', async () => {
  const w = world({ migrations: ['0041_b.sql'] });
  const events: RunEvent[] = [];
  const r = await deploy(GALEXII, LOCAL, req(), w.deps, (e) => events.push(e));
  assert.equal(r.code, 'deployed', r.message);
  assert.equal(r.ok, true);
  assert.deepEqual(r.rollbackPoints, [{ part: 'api', versionId: V.apiBefore }, { part: 'web', versionId: V.webBefore }]);
  assert.deepEqual(r.deployed, [{ part: 'api', commit: SHORT, versionId: V.apiAfter }, { part: 'web', commit: SHORT, versionId: V.webAfter }]);
  const order = ran(w).filter((c) => c.startsWith('wrangler') || c.startsWith('npm'));
  assert.deepEqual(order, [
    'wrangler whoami',
    'wrangler deployments status --env production', // the API's rollback point
    'wrangler deployments status', // the web app's rollback point, also before anything changes
    'wrangler deploy --env production --keep-vars',
    'wrangler deployments status --env production', // the new version, read after
    'npm run build:production -w @ao-hq/web-host',
    'wrangler deploy',
    'wrangler deployments status',
  ]);
  // Every git call carries the safe options, and only main moves, fast-forward.
  for (const c of w.calls.filter((x) => x.exe === 'git')) assert.deepEqual(c.args.slice(0, GIT_SAFE.length), [...GIT_SAFE]);
  assert.ok(ran(w).includes('git pull --ff-only'));
  // The live checks: all four, up.
  assert.deepEqual(r.checks.map((c) => [c.id, c.state]), [['api-health', 'up'], ['db-health', 'up'], ['app', 'up'], ['workers-dev', 'up']]);
  // The state file: both commits, other keys kept.
  const st = JSON.parse(w.state());
  assert.equal(st.lastApiCommit, SHORT);
  assert.equal(st.lastWebCommit, SHORT);
  assert.equal(st.lockHash, 'keep-me');
  // The record: clicked, plan, the rollback points before the first deploy, and finished.
  const k = kinds(w);
  assert.equal(k[0], 'deploy-clicked');
  assert.ok(k.indexOf('rollback-point') < k.indexOf('deployed'));
  assert.equal(k.filter((x) => x === 'rollback-point').length, 2);
  assert.equal(k[k.length - 1], 'finished');
  for (const line of w.records) assert.equal(JSON.parse(line).byId ?? 'acc-owner', 'acc-owner');
  // Commit titles are redacted in the record.
  assert.doesNotMatch(w.records.join('\n'), /ghp_ABCDEF/);
  assert.ok(events.some((e) => e.t === 'step' && e.id === 'api-deploy' && e.state === 'done'));
});

test('it never runs without the owner\'s typed confirmation, and there is no timer or schedule', async () => {
  for (const bad of ['', 'galexii', `galexii ${HEAD.slice(1, 8)}`, `other ${SHORT}`, `galexii ${SHORT} now`]) {
    const w = world();
    const r = await deploy(GALEXII, LOCAL, req({ confirm: bad }), w.deps);
    assert.equal(r.code, 'refused', bad);
    assert.equal(w.calls.length, 0, `nothing ran for "${bad}"`);
  }
  assert.ok(confirmOk('galexii', HEAD, `  Galexii   ${SHORT.toUpperCase()} `), 'the route\'s rule: spaces and case aside');
  for (const bad of [{ by: { id: '', name: 'Sky' } }, { siteId: 'other' }, { commit: 'main' }, { scope: 'api' as never }]) {
    const w = world();
    assert.equal((await deploy(GALEXII, LOCAL, req(bad), w.deps)).code, 'refused');
    assert.equal(w.calls.length, 0);
  }
  for (const f of ['runner.ts', 'runner-node.ts']) {
    const src = readFileSync(join(import.meta.dirname, '../../sites', f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /setInterval|cron|schedule\(|\.unref\(/i, `${f}: no timer or schedule`);
  }
});

test('D-2: no rollback point, no deploy (status fails, a split deployment, or the record can\'t be written)', async () => {
  const cases: Parameters<typeof world>[0][] = [
    { apiStatus: [{ code: 1, out: 'Authentication error' }] },
    { apiStatus: [{ code: 0, out: 'Version(s):  (60%) 0a0a0a0a-1111-4111-8111-111111111111\n             (40%) 0b0b0b0b-2222-4222-8222-222222222222' }] },
    { webStatus: [{ code: 0, out: 'nothing here' }] },
    { appendFails: (l) => l.includes('"rollback-point"') },
  ];
  for (const c of cases) {
    const w = world({ migrations: ['0041_b.sql', '0042_c.sql'], ...c });
    const r = await deploy(GALEXII, LOCAL, req({ migrations: { confirmed: true, password: new DeployPassword(DUMMY_PASSWORD) } }), w.deps);
    assert.equal(r.code, 'refused', r.message);
    assert.match(r.message, /rollback point/);
    assert.deepEqual(deploys(w), [], 'no migration, build or deploy ran');
    assert.equal(r.rollbackOffered, false);
  }
});

test('D-6: not signed in, or another Cloudflare account, refuses; what whoami says is never kept', async () => {
  for (const whoami of [{ code: 1, out: 'You are not authenticated.' }, { code: 0, out: 'associated with the email someone@example.com | Other | ffffffffffffffffffffffffffffffff |' }]) {
    const w = world({ whoami });
    const events: RunEvent[] = [];
    const r = await deploy(GALEXII, LOCAL, req(), w.deps, (e) => events.push(e));
    assert.equal(r.code, 'refused');
    assert.deepEqual(deploys(w), []);
    assert.ok(!ran(w).some((c) => c.includes('deployments')), 'no rollback point read either');
    const all = JSON.stringify(events) + w.records.join('\n') + JSON.stringify(r);
    assert.doesNotMatch(all, /someone@example\.com|ffffffff/);
  }
});

test('D-1: uncommitted changes, a pull that isn\'t fast-forward, or main moved since the owner looked: refused before any tool', async () => {
  const cases: [Parameters<typeof world>[0], RegExp][] = [
    [{ dirty: ' M apps/web-host/x.ts\n?? junk.txt' }, /2 uncommitted changes/],
    [{ pull: 1 }, /fast-forward/],
    [{ head: 'aaaaaaa5b4a39281706f5e4d3c2b1a098765432a' }, /main moved since you looked: it's at aaaaaaa/],
  ];
  for (const [c, re] of cases) {
    const w = world(c);
    const r = await deploy(GALEXII, LOCAL, req(), w.deps);
    assert.equal(r.code, 'refused');
    assert.match(r.message, re);
    assert.ok(!w.calls.some((x) => x.exe !== 'git'), 'no npm or wrangler ran');
  }
});

test('D-7: preview servers holding the folder are named and never stopped; one run per site at a time', async () => {
  const w = world({ holders: [{ pid: 4321, name: 'node.exe' }] });
  const r = await deploy(GALEXII, LOCAL, req(), w.deps);
  assert.equal(r.code, 'refused');
  assert.match(r.message, /node\.exe 4321.*never stops processes/);
  assert.equal(w.calls.length, 0);
  const unknown = world({ holders: null });
  assert.equal((await deploy(GALEXII, LOCAL, req(), unknown.deps)).code, 'refused');

  const busy = world({ lockHeld: true });
  const b = await deploy(GALEXII, LOCAL, req(), busy.deps);
  assert.equal(b.code, 'busy');
  assert.equal(busy.calls.length, 0);

  // Two clicks at once: one runs, the other is busy.
  const both = world();
  const [x, y] = await Promise.all([deploy(GALEXII, LOCAL, req(), both.deps), deploy(GALEXII, LOCAL, req(), both.deps)]);
  assert.deepEqual([x.code, y.code].sort(), ['busy', 'deployed']);

  for (const f of ['runner.ts', 'runner-node.ts']) {
    const src = readFileSync(join(import.meta.dirname, '../../sites', f), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(src, /process\.kill|taskkill|Stop-Process|\.kill\(|killSignal/, `${f} stops no process`);
    assert.doesNotMatch(src, /shell:\s*true/, `${f} never uses a shell`);
  }
});

test('Decision 17 (a): the password is only in the migration step\'s environment, for that one step, and nowhere else', async () => {
  const pw = new DeployPassword(DUMMY_PASSWORD);
  const w = world({ migrations: ['0041_b.sql', '0042_c.sql'], migrateEcho: true });
  const events: RunEvent[] = [];
  const r = await deploy(GALEXII, LOCAL, req({ migrations: { confirmed: true, password: pw } }), w.deps, (e) => events.push(e));
  assert.equal(r.code, 'deployed', r.message);
  const enc = encodeURIComponent(DUMMY_PASSWORD);
  const migrate = w.calls.filter((c) => c.args.includes('db:migrate'));
  assert.equal(migrate.length, 1);
  assert.equal(migrate[0].env.DATABASE_URL, `postgresql://postgres.stubref123:${enc}@pooler.example.test:5432/postgres`);
  assert.equal(migrate[0].env.DATABASE_CA_FILE, '/sites/ca.pem');
  for (const c of w.calls.filter((x) => !x.args.includes('db:migrate'))) {
    assert.equal(c.env.DATABASE_URL, undefined, `${c.exe} ${c.args.join(' ')} has no DATABASE_URL`);
    assert.doesNotMatch(JSON.stringify(c.env), new RegExp(enc.replace(/[%]/g, '%')));
  }
  // Even though the stub migration echoed it, it is in no record, event, result or file written.
  const everything = [w.records.join('\n'), JSON.stringify(events), JSON.stringify(r), w.writes.map((x) => x.text).join('\n')].join('\n');
  for (const form of [DUMMY_PASSWORD, enc, JSON.stringify(DUMMY_PASSWORD).slice(1, -1), 'Pa55']) assert.ok(!everything.includes(form), `no "${form}" anywhere`);
  // Only the script's own migration lines are shown and kept.
  const shown = events.filter((e) => e.t === 'line' && e.step === 'migrate').map((e) => (e as { text: string }).text);
  assert.deepEqual(shown, ['Roles: login as postgres with [hidden] and [hidden]', 'Target: production', 'Applied 0042_c']);
  // Gone after the run, and it never prints.
  assert.equal(pw.held, false);
  assert.throws(() => pw.take());
  const pw2 = new DeployPassword(DUMMY_PASSWORD);
  assert.equal(String(pw2), '[hidden]');
  assert.equal(JSON.stringify({ pw2 }), '{"pw2":"[hidden]"}');
  assert.equal(inspect(pw2), 'DeployPassword [hidden]');
  assert.equal(inspect(req({ migrations: { confirmed: true, password: pw2 } })).includes('Pa55'), false);
  assert.equal(JSON.parse(w.state()).lastMigration, '0042');
  for (const bad of ['', 'x'.repeat(201), 'a\nb']) assert.throws(() => new DeployPassword(bad));
});

test('migrations need the second confirmation and the password before anything changes; a web-only deploy drops the password unused', async () => {
  for (const m of [null, { confirmed: false, password: new DeployPassword(DUMMY_PASSWORD) }]) {
    const w = world({ migrations: ['0041_b.sql', '0042_c.sql'] });
    const r = await deploy(GALEXII, LOCAL, req({ migrations: m }), w.deps);
    assert.equal(r.code, 'refused');
    assert.match(r.message, /migration/);
    assert.deepEqual(deploys(w), []);
    assert.ok(!ran(w).some((c) => c.includes('deployments')));
    if (m) assert.equal(m.password.held, false, 'dropped on refusal');
  }
  const noDb = world({ migrations: ['0041_b.sql', '0042_c.sql'] });
  assert.equal((await deploy(GALEXII, { ...LOCAL, database: null }, req({ migrations: { confirmed: true, password: new DeployPassword(DUMMY_PASSWORD) } }), noDb.deps)).code, 'refused');

  const pw = new DeployPassword(DUMMY_PASSWORD);
  const web = world({ migrations: ['0041_b.sql', '0042_c.sql'] });
  const r = await deploy(GALEXII, LOCAL, req({ scope: 'web', migrations: { confirmed: true, password: pw } }), web.deps);
  assert.equal(r.code, 'deployed', r.message);
  assert.deepEqual(r.deployed.map((d) => d.part), ['web']);
  assert.ok(!ran(web).some((c) => c.includes('db:migrate') || c.includes('--env production')), 'no API or migration step');
  assert.equal(pw.held, false);
  assert.ok(web.calls.every((c) => c.env.DATABASE_URL === undefined));
});

test('a failed migration or deploy stops the run; what deployed is kept and Roll back is offered, never run', async () => {
  const mig = world({ migrations: ['0041_b.sql', '0042_c.sql'], fail: (_e, a) => (a.includes('db:migrate') ? { code: 1, out: 'Failed: relation exists' } : undefined) });
  const m = await deploy(GALEXII, LOCAL, req({ migrations: { confirmed: true, password: new DeployPassword(DUMMY_PASSWORD) } }), mig.deps);
  assert.equal(m.code, 'failed');
  assert.match(m.message, /partly migrated/);
  assert.ok(!ran(mig).some((c) => /^wrangler deploy\b/.test(c)), 'no Worker deploy after a failed migration');
  assert.equal(JSON.parse(mig.state()).lastMigration, '0041');
  assert.equal(m.rollbackOffered, false, 'nothing deployed, nothing to roll back');

  const web = world({ fail: (e, a) => (e === 'wrangler' && a[0] === 'deploy' && a.length === 1 ? { code: 1, out: 'Error: upload failed' } : undefined) });
  const r = await deploy(GALEXII, LOCAL, req(), web.deps);
  assert.equal(r.code, 'failed');
  assert.deepEqual(r.deployed.map((d) => d.part), ['api']);
  assert.equal(r.rollbackOffered, true);
  assert.ok(!ran(web).some((c) => c.includes('rollback')), 'it never rolls back by itself');
});

test('Decision 19: a live check that stays down is waited for, then offers Roll back; nothing rolls back by itself', async () => {
  const w = world({ get: (url) => (url.endsWith('/db') ? { status: 200, body: '{"db":"down"}' } : url.endsWith('/health') ? { status: 200, body: '{"ok":true}' } : { status: 200, body: '' }) });
  const r = await deploy(GALEXII, LOCAL, req(), w.deps);
  assert.equal(r.code, 'check-failed');
  assert.equal(r.ok, false);
  assert.equal(r.rollbackOffered, true);
  assert.match(r.message, /Database.*Nothing was rolled back/);
  assert.ok(!ran(w).some((c) => c.includes('rollback')));
  assert.ok(!ran(w).some((c) => c === 'wrangler deploy'), 'the web app is not deployed after the API failed its check');
  assert.equal(w.sleeps.reduce((a, b) => a + b, 0) >= 120_000, true, 'it waited the check\'s full 120 s');
  assert.ok(w.gets.filter((u) => u.endsWith('/db')).length > 2, 'asked again while waiting');
});

test('nothing new to deploy: no rollback point, no tool, no state change', async () => {
  const w = world({ apiChanged: false, webChanged: false, migrations: ['0041_b.sql'] });
  const r = await deploy(GALEXII, LOCAL, req(), w.deps);
  assert.equal(r.code, 'nothing-to-deploy');
  assert.equal(r.ok, true);
  assert.ok(!w.calls.some((c) => c.exe !== 'git'));
  assert.equal(w.writes.length, 0);
});

test('npm ci runs only when the package lock changed', async () => {
  const same = world();
  await deploy(GALEXII, LOCAL, req(), same.deps);
  assert.ok(!ran(same).includes('npm ci'));
  const changed = world({ lockChanged: true });
  await deploy(GALEXII, LOCAL, req(), changed.deps);
  assert.ok(ran(changed).includes('npm ci'));
});

test('a clean environment: no office, GitHub, Cloudflare, database, Expo or secret variable reaches a program', async () => {
  const base = {
    PATH: '/bin', USERPROFILE: '/home/owner', APPDATA: '/a', GH_TOKEN: 'x', GITHUB_TOKEN: 'x', CLOUDFLARE_API_TOKEN: 'x', AGENT_OFFICE_HOOK_TOKEN: 'x',
    HQ_ROOT: 'x', DATABASE_URL: 'x', EXPO_PUBLIC_API_URL: 'x', API_LOGIN_PASSWORD: 'x', MY_SECRET: 'x', NODE_OPTIONS: '--require x', NPM_TOKEN: 'x',
    // Harmless-looking but not on the allow-list: an allow-list, not a deny-list.
    ICATHOS_HOME: '/x', SOME_SETTING: 'x', npm_config_registry: 'https://example.test/',
  };
  const w = world({ baseEnv: base });
  await deploy(GALEXII, LOCAL, req(), w.deps);
  assert.ok(w.calls.length > 5);
  for (const c of w.calls) {
    assert.deepEqual(Object.keys(c.env).filter((k) => base[k as keyof typeof base] !== undefined).sort(), ['APPDATA', 'PATH', 'USERPROFILE']);
  }
  assert.equal(cleanEnv(base).GIT_TERMINAL_PROMPT, '0');
});

test('the run record never holds the account id, an email, or a token-shaped value', async () => {
  const w = world({ migrations: ['0041_b.sql'], fail: (e, a) => (e === 'wrangler' && a[0] === 'deploy' && a.length === 1 ? { code: 0, out: `Deployed to account ${ACCOUNT} by someone@example.com with ghp_ABCDEFGHIJKLMNOPQRSTUVWX` } : undefined) });
  const events: RunEvent[] = [];
  await deploy(GALEXII, LOCAL, req(), w.deps, (e) => events.push(e));
  const all = w.records.join('\n') + JSON.stringify(events);
  assert.doesNotMatch(all, new RegExp(ACCOUNT));
  assert.doesNotMatch(all, /someone@example\.com|ghp_ABCDEF/);
  assert.match(all, /\[office account\]/);
});

test('the record must be writable before anything runs', async () => {
  const w = world({ appendFails: (l) => l.includes('deploy-clicked') });
  const r = await deploy(GALEXII, LOCAL, req(), w.deps);
  assert.equal(r.code, 'refused');
  assert.equal(w.calls.length, 0);
});

test('liveVersion reads the one version at 100%, and nothing else', () => {
  assert.equal(liveVersion(status(V.apiBefore)), V.apiBefore);
  assert.equal(liveVersion('Version(s):  (100%) 0A0A0A0A-1111-4111-8111-111111111111'), V.apiBefore);
  assert.equal(liveVersion('Version(s):  (90%) 0a0a0a0a-1111-4111-8111-111111111111\n (10%) 0b0b0b0b-2222-4222-8222-222222222222'), null);
  assert.equal(liveVersion('no deployments'), null);
  assert.equal(liveVersion(`${status(V.apiBefore)}${status(V.apiAfter)}`), null, 'two at 100% is not one');
});

test('parseRunnerLocal takes only absolute paths, a 32-hex account id and a plain database host', () => {
  const ok = { repoPath: 'F:/sites/galexii', stateFile: 'F:/HQ/state.json', recordDir: 'F:/icathos/sites', cloudflareAccountId: ACCOUNT.toUpperCase(), database: { ref: 'stubref123', pooler: 'pooler.example.test', caFile: 'F:/ca.pem' } };
  assert.equal(parseRunnerLocal(ok)?.cloudflareAccountId, ACCOUNT);
  assert.deepEqual(parseRunnerLocal({ ...ok, database: null })?.database, null);
  for (const bad of [
    { ...ok, repoPath: 'sites/galexii' }, { ...ok, cloudflareAccountId: 'abc' }, { ...ok, database: { ...ok.database, pooler: 'evil host' } },
    { ...ok, database: { ...ok.database, ref: 'BAD REF' } }, { ...ok, stateFile: 'F:/x\nstate' }, null, [],
  ]) assert.equal(parseRunnerLocal(bad), null, JSON.stringify(bad));
});

test('programFor: no shell and no .cmd; npm is Node\'s own npm-cli.js, wrangler the site\'s own wrangler.js', () => {
  const has = (...paths: string[]) => (p: string) => paths.some((x) => p.replace(/\\/g, '/').endsWith(x));
  const node = 'C:/node/node.exe';
  assert.deepEqual(programFor('git', '/r', 'win32', node, () => false), { file: 'git', pre: [] });
  const npm = programFor('npm', '/r', 'win32', node, has('node_modules/npm/bin/npm-cli.js'));
  assert.equal(npm?.file, node);
  assert.match(npm!.pre[0].replace(/\\/g, '/'), /node_modules\/npm\/bin\/npm-cli\.js$/);
  const wr = programFor('wrangler', '/sites/galexii', 'win32', node, has('/sites/galexii/node_modules/wrangler/bin/wrangler.js'));
  assert.equal(wr?.file, node);
  assert.equal(programFor('wrangler', '/sites/galexii', 'win32', node, () => false), null, 'not installed is said, never looked up on PATH');
  assert.equal(programFor('npm', '/r', 'win32', node, () => false), null);
});
