// S4-D3: Roll back, against a STUB world only: a stub wrangler, a stub network, and the run record and state file in
// memory. No real wrangler, Cloudflare, deploy, network or secret is used anywhere in these tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GALEXII } from '../../sites/recipes/galexii.js';
import type { Exe } from '../../sites/recipes/recipe.js';
import { rollback, rollbackConfirmOk, type RollbackRequest } from '../../sites/rollback.js';
import type { ExecResult, RunEvent, RunnerDeps, RunnerLocal } from '../../sites/runner.js';
import { rollbackOfferOf } from '../../sites/status.js';

const ACCOUNT = 'abcdef0123456789abcdef0123456789'; // made up, only in this test
const V = { apiBefore: '0a0a0a0a-1111-4111-8111-111111111111', apiAfter: '0b0b0b0b-2222-4222-8222-222222222222', webBefore: '0c0c0c0c-3333-4333-8333-333333333333', webAfter: '0d0d0d0d-4444-4444-8444-444444444444' };
const DEPLOYED = '9f8e7d6';
const PREV_API = '1111111';
const PREV_WEB = '2222222';
const status = (id: string) => `Created:  2026-12-01T12:00:00.000Z\nAuthor:   someone@example.com\nVersion(s):  (100%) ${id}\n`;

/** One deploy run, as runner.ts writes it: clicked, both rollback points, the migration, both parts live. */
function deployRun(runId = 'galexii-run1-abc', o: { migrated?: string | null; parts?: ('api' | 'web')[] } = {}): string[] {
  const parts = o.parts ?? ['api', 'web'];
  const l = (kind: string, f: Record<string, unknown> = {}) => JSON.stringify({ at: '2026-12-02T15:00:00.000Z', runId, site: 'galexii', by: 'Sky', byId: 'acct-sky', kind, ...f });
  return [
    l('deploy-clicked', { scope: 'all', commit: DEPLOYED }),
    l('rollback-point', { part: 'api', worker: 'ao-hq-001-api', versionId: V.apiBefore, prevCommit: PREV_API }),
    l('rollback-point', { part: 'web', worker: 'galexii-web', versionId: V.webBefore, prevCommit: PREV_WEB }),
    ...(o.migrated === null ? [] : [l('migrated', { last: o.migrated ?? '0042' })]),
    ...parts.map((p) => l('deployed', { part: p, worker: p === 'api' ? 'ao-hq-001-api' : 'galexii-web', commit: DEPLOYED, versionId: p === 'api' ? V.apiAfter : V.webAfter })),
    l('finished', { code: 'deployed' }),
  ];
}

interface Call { exe: Exe; args: string[]; cwd: string; env: Record<string, string> }

function world(over: Partial<{
  record: string[]; whoami: ExecResult; lockHeld: boolean; appendFails: (line: string) => boolean;
  fail: (exe: Exe, args: string[]) => ExecResult | undefined; get: (url: string) => { status: number; body: string | null };
  /** The live version each part answers; a rollback command moves it to its target unless `stuck`. */
  live: { api: string; web: string }; stuck: boolean;
}> = {}) {
  const calls: Call[] = [];
  const records: string[] = [...(over.record ?? deployRun())];
  let state = JSON.stringify({ lastApiCommit: DEPLOYED, lastWebCommit: DEPLOYED, lastMigration: '0042', lockHash: 'keep-me' });
  const live = { ...(over.live ?? { api: V.apiAfter, web: V.webAfter }) };
  let locked = over.lockHeld ?? false;
  let clock = Date.parse('2026-12-02T16:00:00.000Z');
  const deps: RunnerDeps = {
    async exec(exe, args, o) {
      const a = [...args];
      calls.push({ exe, args: a, cwd: o.cwd, env: { ...o.env } });
      const failed = over.fail?.(exe, a);
      if (failed) return failed;
      const part = o.cwd.endsWith('api') ? 'api' : 'web';
      if (exe === 'wrangler' && a[0] === 'whoami') return over.whoami ?? { code: 0, out: `logged in as someone@example.com | Office | ${ACCOUNT} |` };
      if (exe === 'wrangler' && a[0] === 'deployments') return { code: 0, out: status(live[part]) };
      if (exe === 'wrangler' && a[0] === 'rollback') {
        if (!over.stuck) live[part] = a[1];
        return { code: 0, out: `Rolled back to ${a[1]}` };
      }
      return { code: 99, out: `the stub has no ${exe} ${a.join(' ')}` };
    },
    async readText(path) {
      if (path.endsWith('.jsonl')) return records.join('\n');
      return state;
    },
    async writeTextAtomic(_p, text) {
      state = text;
    },
    async append(_p, line) {
      if (over.appendFails?.(line)) throw new Error('disk full');
      records.push(line);
    },
    async lock() {
      if (locked) return null;
      locked = true;
      return async () => void (locked = false);
    },
    async holders() {
      return [];
    },
    async get(url) {
      return over.get ? over.get(url) : url.endsWith('/health') ? { status: 200, body: '{"ok":true}' } : url.endsWith('/db') ? { status: 200, body: '{"db":"up"}' } : { status: 200, body: '<html></html>' };
    },
    async scanBuilt() {
      throw new Error('rollback must never scan a new build');
    },
    async fileNames() {
      throw new Error('rollback must never read new build files');
    },
    baseEnv: () => ({ PATH: '/bin', USERPROFILE: '/home/owner', GH_TOKEN: 'x', CLOUDFLARE_API_TOKEN: 'x' }),
    now: () => (clock += 1000),
    async sleep(ms) {
      clock += ms;
    },
  };
  const mine = () => records.map((l) => JSON.parse(l)).filter((e) => typeof e.runId === 'string' && e.runId.includes('-rb-'));
  return { deps, calls, records, live, mine, state: () => JSON.parse(state), recordText: () => records.join('\n') };
}

const LOCAL: RunnerLocal = { repoPath: '/sites/galexii', stateFile: '/sites/state.json', cloudflareAccountId: ACCOUNT, database: null, recordDir: '/icathos/sites' };
const ask = (over: Partial<RollbackRequest> = {}): RollbackRequest => ({ siteId: 'galexii', confirm: 'galexii', by: { id: 'acct-sky', name: 'Sky' }, recheck: () => null, ...over });
const ran = (w: ReturnType<typeof world>) => w.calls.map((c) => `${c.exe} ${c.args.join(' ')}`);
const rollbacks = (w: ReturnType<typeof world>) => ran(w).filter((c) => c.startsWith('wrangler rollback'));

// ── What can be rolled back (the run record) ────────────────────────────────────────────────────────────────────────

test('rollbackOfferOf: the last deploy that put something live, with its recorded versions and migration', () => {
  const offer = rollbackOfferOf(deployRun().join('\n'), GALEXII);
  assert.deepEqual(offer, {
    runId: 'galexii-run1-abc', at: '2026-12-02T15:00:00.000Z', migrated: '0042',
    parts: [
      { part: 'api', label: 'API', versionId: V.apiBefore, deployedCommit: DEPLOYED, prevCommit: PREV_API },
      { part: 'web', label: 'Web app', versionId: V.webBefore, deployedCommit: DEPLOYED, prevCommit: PREV_WEB },
    ],
  });
  // The latest run that put something live wins; a later run that deployed nothing doesn't count.
  const later = [...deployRun('galexii-old-1'), ...deployRun('galexii-new-2', { parts: ['web'], migrated: null }), JSON.stringify({ runId: 'galexii-refused-3', site: 'galexii', kind: 'rollback-point', part: 'api', versionId: V.apiAfter })];
  const o2 = rollbackOfferOf(later.join('\n'), GALEXII)!;
  assert.deepEqual([o2.runId, o2.parts.map((p) => p.part), o2.migrated], ['galexii-new-2', ['web'], null]);
  // Rolled back already: nothing more to offer until the next deploy.
  const back = [...deployRun(), JSON.stringify({ runId: 'galexii-rb-x', site: 'galexii', kind: 'rollback-finished', forRunId: 'galexii-run1-abc', code: 'rolled-back' })];
  assert.equal(rollbackOfferOf(back.join('\n'), GALEXII), null);
  // A rollback that didn't finish cleanly leaves it offered.
  const partial = [...deployRun(), JSON.stringify({ runId: 'galexii-rb-x', site: 'galexii', kind: 'rollback-finished', forRunId: 'galexii-run1-abc', code: 'failed' })];
  assert.ok(rollbackOfferOf(partial.join('\n'), GALEXII));
});

test('rollbackOfferOf never guesses: damaged lines, other sites, a version that is not an id, or no record give nothing', () => {
  assert.equal(rollbackOfferOf('', GALEXII), null);
  assert.equal(rollbackOfferOf('{not json\n\n', GALEXII), null);
  const other = deployRun().map((l) => l.replace('"site":"galexii"', '"site":"other"'));
  assert.equal(rollbackOfferOf(other.join('\n'), GALEXII), null);
  const badId = deployRun().map((l) => l.replace(V.apiBefore, 'not-a-version').replace(V.webBefore, 'latest'));
  assert.equal(rollbackOfferOf(badId.join('\n'), GALEXII), null);
  const torn = [...deployRun(), '{"runId":"galexii-zz","site":"galexii","kind":"deployed","part":"api","com'];
  assert.equal(rollbackOfferOf(torn.join('\n'), GALEXII)?.runId, 'galexii-run1-abc', 'a torn last line is skipped');
});

// ── Rolling back ─────────────────────────────────────────────────────────────────────────────────────────────────

test('a rollback: the web app then the API, each to its recorded version, verified, recorded, then the live checks', async () => {
  const w = world();
  const events: RunEvent[] = [];
  const r = await rollback(GALEXII, LOCAL, ask(), w.deps, (e) => events.push(e));
  assert.equal(r.code, 'rolled-back', r.message);
  assert.equal(r.ok, true);
  assert.deepEqual(rollbacks(w), [`wrangler rollback ${V.webBefore}`, `wrangler rollback ${V.apiBefore} --env production`]);
  assert.deepEqual(r.rolledBack, [{ part: 'web', versionId: V.webBefore, already: false }, { part: 'api', versionId: V.apiBefore, already: false }]);
  assert.deepEqual([w.live.api, w.live.web], [V.apiBefore, V.webBefore]);
  assert.deepEqual([w.state().lastApiCommit, w.state().lastWebCommit, w.state().lockHash], [PREV_API, PREV_WEB, 'keep-me'], 'the state file says what is live again');
  assert.deepEqual(r.checks.map((c) => [c.id, c.state, c.detail]), [
    ['api-health', 'up', null], ['db-health', 'up', null],
    ['app', 'up', null], ['app-bundle', 'not-applicable', 'not applicable (rollback)'],
    ['workers-dev', 'up', null], ['workers-dev-bundle', 'not-applicable', 'not applicable (rollback)'],
  ]);
  assert.deepEqual(events.filter((e) => e.t === 'check').map((e) => e.state), ['up', 'up', 'up', 'not-applicable', 'up', 'not-applicable']);
  assert.deepEqual(w.mine().find((e) => e.kind === 'checks').checks, r.checks.map(({ id, state, detail }) => ({ id, state, detail })));
  assert.match(r.message, /The database stays at migration 0042: no button rolls a migration back/);
  const kinds = w.mine().map((e) => e.kind);
  assert.equal(kinds[0], 'rollback-clicked');
  assert.ok(kinds.indexOf('guard') < kinds.indexOf('rolled-back'));
  assert.equal(kinds.at(-1), 'rollback-finished');
  // Nothing more to roll back now.
  assert.equal(rollbackOfferOf(w.recordText(), GALEXII), null);
  // Every program had the clean environment.
  for (const c of w.calls) assert.deepEqual(Object.keys(c.env).filter((k) => /TOKEN/.test(k)), [], `${c.exe} ${c.args[0]}`);
  // What whoami and the status print (the signed-in email) is in no record or event.
  assert.doesNotMatch(w.records.join('\n') + JSON.stringify(events), /someone@example\.com/);
  assert.equal(rollbacks(world()).length, 0, 'a fresh world has run nothing');
});

test("only on the owner's click: a wrong confirmation, another site, no owner or no re-check runs nothing", async () => {
  for (const bad of [{ confirm: '' }, { confirm: 'yes' }, { confirm: 'galexii now' }, { siteId: 'other' }, { by: { id: '', name: 'Sky' } }, { recheck: undefined as never }, { recheck: () => ({ code: 'not-owner', message: 'Only the owner can do this.' }) }]) {
    const w = world();
    const r = await rollback(GALEXII, LOCAL, ask(bad), w.deps);
    assert.equal(r.code, 'refused', JSON.stringify(bad));
    assert.equal(w.calls.length, 0);
    assert.equal(w.mine().length, 0, 'nothing written either');
  }
  assert.ok(rollbackConfirmOk('galexii', '  GALEXII '));
});

test('nothing recorded to roll back to: said, and nothing runs', async () => {
  const w = world({ record: [] });
  const r = await rollback(GALEXII, LOCAL, ask(), w.deps);
  assert.equal(r.code, 'nothing-to-roll-back');
  assert.equal(w.calls.length, 0);
});

test('the owner changes mid-rollback: stopped before the next part; what was rolled back is said', async () => {
  let changed = false;
  const w = world({ fail: (e, a) => { if (e === 'wrangler' && a[0] === 'rollback') changed = true; return undefined; } });
  const r = await rollback(GALEXII, LOCAL, ask({ recheck: () => (changed ? { code: 'not-owner', message: 'Only the owner can do this.' } : null) }), w.deps);
  assert.equal(r.code, 'refused');
  assert.match(r.message, /^Only the owner can do this\. Stopped before rolling back API\..*Already rolled back in this click: web/);
  assert.deepEqual(rollbacks(w), [`wrangler rollback ${V.webBefore}`], 'the API is not rolled back');
});

test('the re-check runs right before each rollback command, after the guard line', async () => {
  const order: string[] = [];
  const w = world();
  const base = w.deps.exec.bind(w.deps);
  w.deps.exec = async (exe, args, o) => (order.push(`${exe} ${args[0]}`), base(exe, args, o));
  await rollback(GALEXII, LOCAL, ask({ recheck: () => (order.push('recheck'), null) }), w.deps);
  for (let i = order.indexOf('wrangler rollback'); i !== -1; i = order.indexOf('wrangler rollback', i + 1)) {
    assert.deepEqual(order.slice(i - 2, i), ['recheck', 'recheck'], 'asked before and after the guard line, then the command');
  }
});

test("one at a time with deploys (the deploy's lock), and only on the office's Cloudflare account", async () => {
  const busy = world({ lockHeld: true });
  assert.equal((await rollback(GALEXII, LOCAL, ask(), busy.deps)).code, 'busy');
  assert.equal(busy.calls.length, 0);
  for (const whoami of [{ code: 1, out: 'not authenticated' }, { code: 0, out: 'another | ffffffffffffffffffffffffffffffff' }]) {
    const w = world({ whoami });
    const r = await rollback(GALEXII, LOCAL, ask(), w.deps);
    assert.equal(r.code, 'refused');
    assert.deepEqual(rollbacks(w), []);
  }
});

test('a failed rollback command, or a live version that is not the recorded one afterwards, stops and says so', async () => {
  const fails = world({ fail: (e, a) => (e === 'wrangler' && a[0] === 'rollback' ? { code: 1, out: 'Error' } : undefined) });
  const f = await rollback(GALEXII, LOCAL, ask(), fails.deps);
  assert.equal(f.code, 'failed');
  assert.match(f.message, /^Rolling back Web app failed \(exit 1\)\./, 'stopped on the failed command itself');
  assert.equal(rollbacks(fails).length, 1, 'stopped at the first part');
  const stuck = world({ stuck: true });
  const s = await rollback(GALEXII, LOCAL, ask(), stuck.deps);
  assert.equal(s.code, 'failed');
  assert.match(s.message, /its live version is .* not the recorded/);
  assert.equal(s.rolledBack.length, 0);
});

test('a part already on its recorded version is not rolled back again', async () => {
  const w = world({ live: { api: V.apiAfter, web: V.webBefore } });
  const r = await rollback(GALEXII, LOCAL, ask(), w.deps);
  assert.equal(r.code, 'rolled-back');
  assert.deepEqual(rollbacks(w), [`wrangler rollback ${V.apiBefore} --env production`]);
  assert.deepEqual(r.rolledBack.map((x) => [x.part, x.already]), [['web', true], ['api', false]]);
});

test('a live check down after the rollback: said, and nothing more runs (no redeploy, no second rollback)', async () => {
  const w = world({ get: (url) => (url.endsWith('/db') ? { status: 200, body: '{"db":"down"}' } : url.endsWith('/health') ? { status: 200, body: '{"ok":true}' } : { status: 200, body: '' }) });
  const r = await rollback(GALEXII, LOCAL, ask(), w.deps);
  assert.equal(r.code, 'check-failed');
  assert.match(r.message, /nothing more was changed/);
  assert.equal(rollbacks(w).length, 2);
  assert.ok(!ran(w).some((c) => /^wrangler deploy\b/.test(c)), 'never a deploy');
});

test('the record must be writable: at the click, and right before each rollback command', async () => {
  const atClick = world({ appendFails: (l) => l.includes('"rollback-clicked"') });
  assert.equal((await rollback(GALEXII, LOCAL, ask(), atClick.deps)).code, 'refused');
  assert.equal(atClick.calls.length, 0);
  const atGuard = world({ appendFails: (l) => l.includes('"guard"') });
  const g = await rollback(GALEXII, LOCAL, ask(), atGuard.deps);
  assert.equal(g.code, 'refused');
  assert.deepEqual(rollbacks(atGuard), []);
});

test('never automatic, never a password: the runner never calls rollback, and rollback has no password, timer or kill', () => {
  const dir = join(import.meta.dirname, '../../sites');
  const runner = readFileSync(join(dir, 'runner.ts'), 'utf8');
  assert.doesNotMatch(runner, /from '\.\/rollback\.js'|rollback\(/, 'the deploy runner never rolls back by itself');
  const src = readFileSync(join(dir, 'rollback.ts'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /DeployPassword|password|DATABASE_URL/i, 'a rollback takes no password');
  assert.doesNotMatch(src, /setInterval|setTimeout|cron|\.kill\(|process\.kill|shell:\s*true|deploy\(/, 'no timer, kill, shell or deploy');
});


test('rollback asks pages for HTTP health, exempts only bundle references, and still requires API checks', async () => {
  for (const failedPath of [null, '/health', '/db']) {
    const w = world();
    const gets: string[] = [];
    const get = w.deps.get;
    w.deps.get = async (url, ...args) => {
      gets.push(url);
      return failedPath && url.endsWith(failedPath) ? { status: 503, body: null } : get(url, ...args);
    };
    const r = await rollback(GALEXII, LOCAL, ask(), w.deps);
    assert.equal(r.code, failedPath ? 'check-failed' : 'rolled-back', r.message);
    assert.equal(r.ok, failedPath === null);
    assert.ok(GALEXII.checks.every((c) => gets.includes(c.url)), 'every API and page URL was asked');
    assert.deepEqual(r.checks.filter((c) => c.state === 'not-applicable').map((c) => [c.id, c.detail]), [
      ['app-bundle', 'not applicable (rollback)'], ['workers-dev-bundle', 'not applicable (rollback)'],
    ]);
  }
});

test('rollback still requires other live checks, including plain HTTP checks', async () => {
  const recipe = { ...GALEXII, checks: [...GALEXII.checks, { id: 'other', label: 'Other health', part: 'web', url: 'https://app.galexii.com/other', expect: 'http-200' as const }] };
  const w = world();
  const get = w.deps.get;
  w.deps.get = async (url, ...args) => url.endsWith('/other') ? { status: 503, body: null } : get(url, ...args);
  const r = await rollback(recipe, LOCAL, ask(), w.deps);
  assert.equal(r.code, 'check-failed', r.message);
  assert.equal(r.checks.find((c) => c.id === 'other')?.state, 'down');
});


test('rollback fails when either page is down, redirects, or cannot be reached; only its bundle reference is exempt', async () => {
  for (const page of GALEXII.checks.filter((c) => c.expect === 'html-references-bundle')) {
    for (const failure of [503, 302, 'unreachable'] as const) {
      const w = world();
      const get = w.deps.get;
      let asks = 0;
      w.deps.get = async (url, ...args) => {
        if (url !== page.url) return get(url, ...args);
        asks++;
        if (failure === 'unreachable') throw new Error('stub network unavailable');
        return { status: failure, body: null };
      };
      const events: RunEvent[] = [];
      const r = await rollback(GALEXII, LOCAL, ask(), w.deps, (e) => events.push(e));
      assert.equal(r.code, 'check-failed', page.id + ': ' + failure);
      assert.equal(r.ok, false);
      assert.ok(asks > 1, 'page health uses the existing retry window');
      const check = r.checks.find((c) => c.id === page.id)!;
      assert.equal(check.state, failure === 'unreachable' ? 'unknown' : 'down');
      assert.match(check.detail!, failure === 'unreachable' ? /could not be reached/ : new RegExp('HTTP ' + failure));
      assert.equal(r.checks.find((c) => c.id === page.id + '-bundle')?.state, 'not-applicable');
      assert.ok(events.some((e) => e.t === 'check' && e.id === page.id && e.state === check.state));
      assert.ok(w.mine().find((e) => e.kind === 'checks').checks.some((c: { id: string; state: string }) => c.id === page.id && c.state === check.state));
    }
  }
});

test('rollback retries page HTTP health and succeeds when it answers 200, without demanding a new bundle', async () => {
  const w = world();
  const get = w.deps.get;
  let asks = 0;
  const page = GALEXII.checks.find((c) => c.id === 'app')!;
  w.deps.get = async (url, ...args) => url === page.url && ++asks <= 2 ? { status: 503, body: null } : get(url, ...args);
  const r = await rollback(GALEXII, LOCAL, ask(), w.deps);
  assert.equal(r.code, 'rolled-back', r.message);
  assert.equal(asks, 3);
  assert.equal(r.checks.find((c) => c.id === 'app')?.state, 'up');
  assert.equal(r.checks.find((c) => c.id === 'app-bundle')?.state, 'not-applicable');
});
