// Decision K: the owner's site.deploy wired to the deploy runner (src/server/icathos-deploy.ts, through the route
// in routes/icathos.ts). The migrations confirmation and the one-step password, who reaches the runner, what crosses
// to the child process and what never does. A stand-in office and a stand-in fork: no deploy, wrangler, npm or git.
// One test forks the real child with a throwaway data folder that has no site settings, so it refuses before
// anything runs.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import { confirmRefusal, migrateConfirmText, NOT_WIRED, OneStepPassword, parseOwnerCommand } from '../src/server/http/routes/icathos-owner.js';
import { answerOf, appRootOf, CHILD_ENV_ALLOWED, childEnv, DEPLOY_CHILD, siteDeployer, type DeployAnswer, type DeployClick, type SiteDeploys } from '../src/server/icathos-deploy.js';
import type { OwnerState } from '../src/server/accounts.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';

const DATA = mkdtempSync(path.join(tmpdir(), 'ao-deploy-'));
const PROOF = createDesktopProof(DATA);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(DATA, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const OWNER = 'owner-acct';
const SHA = 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4';
// A made-up value that only stands for "what the owner typed in the masked field".
const TYPED = 'dummy-db-pass-1';
const DEPLOY = { type: 'site.deploy', siteId: 'galexii', scope: 'all', commit: SHA, confirm: 'galexii f1c2a3b' };
const WITH_MIGRATIONS = { ...DEPLOY, migrations: { confirm: migrateConfirmText('galexii'), password: TYPED } };

interface Seen { click: DeployClick; password: string | null; heldAfter?: boolean; holder: OneStepPassword | null }

function office(owner: OwnerState = { kind: 'named', id: OWNER }, answer: Partial<DeployAnswer> = {}) {
  const seen: Seen[] = [];
  const siteDeploys: SiteDeploys = {
    async run(click, password) {
      seen.push({ click, password: password?.held ? password.take() : null, holder: password });
      return { ok: true, code: 'deployed', message: 'Galexii went live.', deploy: null, ...answer };
    },
  };
  const ctx: IcathosCtx = {
    cfg: { trustProxy: false } as IcathosCtx['cfg'],
    accounts: { owner },
    desktopProof: PROOF,
    workerFloor: () => undefined,
    floors: new Map(),
    siteDeploys,
  };
  return { ctx, seen };
}

let n = 0;
async function call(ctx: IcathosCtx, body: unknown, o: { account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string>; method?: string; raw?: string; now?: () => number } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN, host: 'office.test:4800', 'content-type': 'application/json', 'x-icathos': '1', ...(o.desktop ? { [DESKTOP_PROOF_HEADER]: KEY } : {}), ...o.headers };
  const req = Object.assign(Readable.from([Buffer.from(o.raw ?? JSON.stringify(body))]), { method: o.method ?? 'POST', headers, socket: { remoteAddress: o.remote ?? '127.0.0.1' } }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const id = o.account === null ? undefined : o.account ?? `other-${++n}`;
  const session = id ? { account: { id, name: id === OWNER ? 'Sky' : 'Someone' } } : {};
  const logged: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
  try {
    await handleIcathosCommand(ctx, { req, res, url: new URL(`http://x${ICATHOS_COMMAND_PATH}`), path: ICATHOS_COMMAND_PATH, session } as never, o.now ?? (() => Date.now() + ++n * 61_000));
  } finally {
    console.log = log;
  }
  return { status: out.status, text: out.text, json: out.text ? JSON.parse(out.text) : undefined, logged };
}

// ── Parsing ──────────────────────────────────────────────────────────────────────

test('site.deploy takes an optional migrations field: the second confirmation and the password, exactly', () => {
  const plain = parseOwnerCommand(DEPLOY);
  assert.ok(plain && plain.type === 'site.deploy');
  assert.equal(plain.migrations, null);
  const m = parseOwnerCommand(WITH_MIGRATIONS);
  assert.ok(m && m.type === 'site.deploy' && m.migrations);
  assert.equal(m.migrations.confirm, 'migrate galexii database');
  assert.ok(m.migrations.password instanceof OneStepPassword);
  for (const bad of [
    { ...DEPLOY, migrations: { confirm: 'migrate galexii database' } },
    { ...DEPLOY, migrations: { password: TYPED } },
    { ...DEPLOY, migrations: { confirm: 'migrate galexii database', password: TYPED, keep: true } },
    { ...DEPLOY, migrations: { confirm: 'migrate galexii database', password: '' } },
    { ...DEPLOY, migrations: { confirm: 'migrate galexii database', password: 'x'.repeat(201) } },
    { ...DEPLOY, migrations: { confirm: 'migrate galexii database', password: 'line\nbreak' } },
    { ...DEPLOY, migrations: { confirm: 'migrate galexii database', password: 7 } },
    { ...DEPLOY, migrations: 'yes' },
    { ...DEPLOY, password: TYPED },
  ]) assert.equal(parseOwnerCommand(bad), null, JSON.stringify(Object.keys(bad)));
});

test('the one-step password never prints, and is handed on once', () => {
  const p = new OneStepPassword(TYPED);
  for (const shown of [String(p), `${p}`, JSON.stringify({ p }), inspect(p), inspect({ p }, { depth: 5 })]) assert.equal(shown.includes(TYPED), false, shown);
  assert.equal(p.take(), TYPED);
  assert.equal(p.held, false);
  assert.throws(() => p.take());
  const q = new OneStepPassword(TYPED);
  q.drop();
  assert.equal(q.held, false);
});

test('the migrations confirmation: exactly "migrate <site> database", spaces and case aside', () => {
  const c = (typed: string) => confirmRefusal(parseOwnerCommand({ ...DEPLOY, migrations: { confirm: typed, password: TYPED } })!);
  assert.equal(c('migrate galexii database'), null);
  assert.equal(c('  Migrate  GALEXII database '), null);
  for (const typed of ['yes', 'migrate', 'galexii', 'migrate other database', 'galexii f1c2a3b']) {
    const no = c(typed);
    assert.equal(no?.code, 'confirm-mismatch', typed);
    assert.match(no!.message, /no button rolls them back/);
  }
});

// ── The route ────────────────────────────────────────────────────────────────────

test('the owner, on the desktop, with both confirmations: the runner gets the click and the password once', async () => {
  const o = office();
  const r = await call(o.ctx, WITH_MIGRATIONS, { account: OWNER, desktop: true });
  assert.deepEqual([r.status, r.json.code, r.json.ok], [200, 'deployed', true]);
  assert.equal(o.seen.length, 1);
  const s = o.seen[0];
  assert.deepEqual(s.click, { siteId: 'galexii', scope: 'all', commit: SHA, confirm: 'galexii f1c2a3b', by: { id: OWNER, name: 'Sky' }, migrationsConfirmed: true, network: true, proof: KEY });
  assert.equal(s.password, TYPED);
  assert.equal(s.holder?.held, false, 'nothing of it is left in the route');
  for (const t of [r.text, ...r.logged]) {
    assert.equal(t.includes(TYPED), false, 'the password is never answered or logged');
    assert.equal(t.includes(KEY), false, 'nor the proof');
  }
  assert.deepEqual(r.logged, ['  icathos: Sky asked site.deploy: deployed']);
});

test('a plain deploy (no migrations field) reaches the runner with no password', async () => {
  const o = office();
  const r = await call(o.ctx, { ...DEPLOY, scope: 'web' }, { account: OWNER, desktop: true });
  assert.equal(r.json.code, 'deployed');
  assert.equal(o.seen[0].password, null);
  assert.equal(o.seen[0].click.migrationsConfirmed, false);
  assert.equal(o.seen[0].click.scope, 'web');
});

test('nothing reaches the runner without the owner, the desktop, the proof or both confirmations; a refused password is dropped', async () => {
  const cases: [string, ReturnType<typeof office>, unknown, Parameters<typeof call>[2], string][] = [
    ['another account', office(), WITH_MIGRATIONS, { account: 'someone', desktop: true }, 'not-owner'],
    ['a shared-password guest', office(), WITH_MIGRATIONS, { account: null, desktop: true }, 'not-owner'],
    ['no owner named', office({ kind: 'none' }), WITH_MIGRATIONS, { account: OWNER, desktop: true }, 'not-owner'],
    ['the owner revoked', office({ kind: 'missing', id: OWNER }), WITH_MIGRATIONS, { account: OWNER, desktop: true }, 'not-owner'],
    ['no proof', office(), WITH_MIGRATIONS, { account: OWNER }, 'desktop-only'],
    ['a wrong proof', office(), WITH_MIGRATIONS, { account: OWNER, headers: { [DESKTOP_PROOF_HEADER]: 'guess' } }, 'desktop-only'],
    ['from another machine', office(), WITH_MIGRATIONS, { account: OWNER, desktop: true, remote: '192.168.1.20' }, 'desktop-only'],
    ['through a proxy', office(), WITH_MIGRATIONS, { account: OWNER, desktop: true, headers: { 'x-forwarded-for': '10.0.0.9' } }, 'desktop-only'],
    ['a wrong site confirmation', office(), { ...WITH_MIGRATIONS, confirm: 'galexii' }, { account: OWNER, desktop: true }, 'confirm-mismatch'],
    ['a wrong migrations confirmation', office(), { ...DEPLOY, migrations: { confirm: 'yes', password: TYPED } }, { account: OWNER, desktop: true }, 'confirm-mismatch'],
  ];
  for (const [why, o, body, over, code] of cases) {
    const r = await call(o.ctx, body, over);
    assert.equal(r.json.code, code, why);
    assert.equal(o.seen.length, 0, `${why}: the runner was not started`);
    for (const t of [r.text, ...r.logged]) assert.equal(t.includes(TYPED), false, `${why}: never answered or logged`);
  }
});

test('an office without the runner still answers not-available, and the other owner commands are unchanged', async () => {
  const o = office();
  delete o.ctx.siteDeploys;
  const r = await call(o.ctx, WITH_MIGRATIONS, { account: OWNER, desktop: true });
  assert.deepEqual(r.json, { ok: false, code: 'not-available', message: NOT_WIRED['site.deploy'] });
  const rb = await call(office().ctx, { type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' }, { account: OWNER, desktop: true });
  assert.equal(rb.json.code, 'not-available');
});

test('a runner that throws answers failed, never a stack or a value', async () => {
  const o = office();
  o.ctx.siteDeploys = { run: async () => { throw new Error(`boom ${TYPED}`); } };
  const r = await call(o.ctx, WITH_MIGRATIONS, { account: OWNER, desktop: true });
  assert.equal(r.json.code, 'failed');
  assert.equal(r.text.includes(TYPED), false);
});

test('the route asks the gate and starts the runner with nothing awaited between them', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'http', 'routes', 'icathos.ts'), 'utf8');
  const gate = src.indexOf('const no = ownerGate(owned.type');
  const run = src.indexOf('await ctx.siteDeploys.run(');
  assert.ok(gate > 0 && run > gate);
  assert.equal(/\bawait\b/.test(src.slice(gate, run)), false, 'no await between the gate and the start of the run');
});

// ── The child process ────────────────────────────────────────────────────────────

class FakeChild extends EventEmitter {
  sent: unknown[] = [];
  send(m: unknown, cb?: (e: Error | null) => void) {
    this.sent.push(JSON.parse(JSON.stringify(m)));
    cb?.(null);
    return true;
  }
}

const CLICK: DeployClick = { siteId: 'galexii', scope: 'all', commit: SHA, confirm: 'galexii f1c2a3b', by: { id: OWNER, name: 'Sky' }, migrationsConfirmed: true, network: true, proof: 'presented-proof' };
const SECRET_ENV = { PATH: '/bin', HOME: '/home/x', GH_TOKEN: 'gh-x', CLOUDFLARE_API_TOKEN: 'cf-x', AGENT_OFFICE_PASSWORD: 'ao-x', NODE_OPTIONS: '--inspect', DB_PASSWORD: 'db-x', HQ_SECRET: 'hq-x' };

test('the child: forked under tsx with IPC and no shell, the allow-listed environment only, the password once over IPC', async () => {
  let child!: FakeChild;
  const forks: { file: string; args: readonly string[]; o: Record<string, unknown> }[] = [];
  const d = siteDeployer('/app', '/data', ((file: string, args: readonly string[], o: Record<string, unknown>) => {
    forks.push({ file, args, o });
    child = new FakeChild();
    return child;
  }) as never, SECRET_ENV);
  const password = new OneStepPassword(TYPED);
  const pending = d.run(CLICK, password);
  assert.equal(password.held, false, 'the office keeps no copy once it is sent');
  assert.equal(forks.length, 1);
  const f = forks[0];
  assert.equal(f.file, path.join('/app', DEPLOY_CHILD));
  assert.deepEqual(f.args, []);
  assert.deepEqual(f.o.execArgv, ['--import', 'tsx']);
  assert.deepEqual(f.o.stdio, ['ignore', 'ignore', 'inherit', 'ipc']);
  assert.equal(f.o.shell, undefined);
  assert.deepEqual(f.o.env, { PATH: '/bin', HOME: '/home/x' }, 'no token, secret, password or office variable');
  assert.equal(JSON.stringify(f).includes(TYPED), false, 'never in argv or the environment');
  assert.equal(child.sent.length, 1);
  assert.deepEqual(child.sent[0], { t: 'start', ...CLICK, dataDir: '/data', appRoot: '/app', password: TYPED });
  child.emit('message', { t: 'result', result: { ok: false, code: 'check-failed', message: 'The web check failed.', runId: 'galexii-1', deployed: [{ part: 'web', commit: 'f1c2a3b', versionId: null }], rollbackPoints: [{ part: 'web', versionId: 'v1' }], checks: [], rollbackOffered: true, migrated: null, recordComplete: true, extra: 'dropped' } });
  const a = await pending;
  assert.equal(a.code, 'check-failed');
  assert.equal(a.deploy?.rollbackOffered, true);
  assert.equal(JSON.stringify(a).includes('dropped'), false, 'only the known fields pass');
});

test('the child: no answer, a start failure or an unreadable answer is failed, and a deploy without migrations sends no password', async () => {
  const make = (on: (c: FakeChild) => void) => siteDeployer('/app', '/data', (() => {
    const c = new FakeChild();
    setImmediate(() => on(c));
    return c;
  }) as never, SECRET_ENV);
  assert.equal((await make((c) => c.emit('exit', 1)).run(CLICK, null)).code, 'failed');
  assert.equal((await make((c) => c.emit('error', new Error('ENOENT'))).run(CLICK, null)).code, 'failed');
  assert.equal((await make((c) => c.emit('message', { t: 'result', result: 'nope' })).run(CLICK, null)).code, 'failed');
  let sent: unknown;
  await make((c) => { sent = c.sent[0]; c.emit('exit', 0); }).run({ ...CLICK, migrationsConfirmed: false }, null);
  assert.equal((sent as { password: unknown }).password, null);
  const throws = siteDeployer('/app', '/data', (() => { throw new Error('spawn failed'); }) as never, SECRET_ENV);
  const p = new OneStepPassword(TYPED);
  assert.equal((await throws.run(CLICK, p)).code, 'failed');
  assert.equal(p.held, false, 'dropped when nothing started');
});

test('childEnv and answerOf on their own', () => {
  assert.deepEqual(childEnv(SECRET_ENV), { PATH: '/bin', HOME: '/home/x' });
  for (const k of CHILD_ENV_ALLOWED) assert.doesNotMatch(k, /TOKEN|SECRET|PASSWORD|KEY|^GH_|^AGENT_OFFICE_|^HQ_|NODE_OPTIONS/i);
  assert.equal(answerOf(null), null);
  assert.equal(answerOf({ ok: 'yes', code: 'x', message: 'm' }), null);
  assert.equal(answerOf({ ok: true, code: 'deployed', message: 'x'.repeat(5000) })!.message.length, 2000);
});

test('appRootOf finds this checkout (the folder holding icathos/sites/deploy-child.ts), and null where there is none', () => {
  const root = path.join(import.meta.dirname, '..');
  assert.equal(appRootOf(path.join(root, 'src', 'server')), root);
  assert.equal(appRootOf(DATA), null);
});

test('the real child, forked: with no site settings on this PC it refuses before anything runs, and answers over IPC', async () => {
  const root = appRootOf(path.join(import.meta.dirname, '..', 'src', 'server'))!;
  const d = siteDeployer(root, DATA);
  const password = new OneStepPassword(TYPED);
  const a = await d.run({ ...CLICK, proof: KEY }, password);
  assert.equal(a.ok, false);
  assert.equal(a.code, 'refused');
  assert.match(a.message, /no readable settings for galexii/);
  assert.match(a.message, /Nothing was deployed/);
  assert.equal(JSON.stringify(a).includes(TYPED), false);
  assert.equal(password.held, false);
});


const RB = { type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' };
function rollbackOffice() {
  const o = office();
  const calls: unknown[] = [];
  o.ctx.siteDeploys!.rollback = async (click) => {
    calls.push(click);
    return { ok: true, code: 'rolled-back', message: 'Restored.', deploy: null };
  };
  return { ...o, calls };
}

test('site.rollback reaches only the rollback bridge after the owner, desktop, proof and typed id checks', async () => {
  const o = rollbackOffice();
  const r = await call(o.ctx, { ...RB, confirm: ' GALEXII ' }, { account: OWNER, desktop: true });
  assert.deepEqual([r.status, r.json.code, r.json.ok], [200, 'rolled-back', true]);
  assert.deepEqual(o.calls, [{ siteId: 'galexii', confirm: ' GALEXII ', by: { id: OWNER, name: 'Sky' }, network: true, proof: KEY }]);
  assert.equal(o.seen.length, 0, 'no deploy');
  assert.equal(r.text.includes(KEY), false);
  assert.deepEqual(r.logged, ['  icathos: Sky asked site.rollback: rolled-back']);
});

test('site.rollback: every route refusal prevents any child start', async () => {
  const cases: [string, unknown, Parameters<typeof call>[2], string | number][] = [
    ['other account', RB, { account: 'other', desktop: true }, 'not-owner'],
    ['guest', RB, { account: null, desktop: true }, 'not-owner'],
    ['no proof', RB, { account: OWNER }, 'desktop-only'],
    ['wrong proof', RB, { account: OWNER, headers: { [DESKTOP_PROOF_HEADER]: 'wrong' } }, 'desktop-only'],
    ['remote peer', RB, { account: OWNER, desktop: true, remote: '192.168.1.2' }, 'desktop-only'],
    ['proxy', RB, { account: OWNER, desktop: true, headers: { forwarded: 'for=127.0.0.1' } }, 'desktop-only'],
    ['wrong typed id', { ...RB, confirm: 'yes' }, { account: OWNER, desktop: true }, 'confirm-mismatch'],
    ['missing typed id', { type: 'site.rollback', siteId: 'galexii' }, { account: OWNER, desktop: true }, 400],
    ['extra fields', { ...RB, password: TYPED }, { account: OWNER, desktop: true }, 400],
    ['cross origin', RB, { account: OWNER, desktop: true, headers: { origin: 'http://evil.test' } }, 403],
    ['no origin', RB, { account: OWNER, desktop: true, headers: { origin: '' } }, 403],
    ['wrong content type', RB, { account: OWNER, desktop: true, headers: { 'content-type': 'text/plain' } }, 415],
    ['no icathos header', RB, { account: OWNER, desktop: true, headers: { 'x-icathos': '' } }, 403],
  ];
  for (const [why, body, options, expected] of cases) {
    const o = rollbackOffice();
    const r = await call(o.ctx, body, options);
    assert.equal(typeof expected === 'number' ? r.status : r.json.code, expected, why);
    assert.equal(o.calls.length, 0, why);
    assert.equal(o.seen.length, 0, why);
  }
  for (const owner of [{ kind: 'none' }, { kind: 'missing', id: OWNER }] as const) {
    const o = rollbackOffice();
    o.ctx.accounts = { owner };
    assert.equal((await call(o.ctx, RB, { account: OWNER, desktop: true })).json.code, 'not-owner');
    assert.equal(o.calls.length, 0);
  }
  const proxy = rollbackOffice(); proxy.ctx.cfg = { trustProxy: true } as IcathosCtx['cfg'];
  assert.equal((await call(proxy.ctx, RB, { account: OWNER, desktop: true })).json.code, 'desktop-only');
  assert.equal(proxy.calls.length, 0);
});

test('rollback child transport uses the same entry and allow-listed environment, and no deploy password or fields', async () => {
  let child!: FakeChild;
  let file = '';
  const d = siteDeployer('/app', '/data', ((f: string, args: unknown[], options: Record<string, unknown>) => {
    file = f;
    assert.deepEqual(args, []);
    assert.deepEqual(options.env, { PATH: '/bin', HOME: '/home/x' });
    assert.deepEqual(options.execArgv, ['--import', 'tsx']);
    child = new FakeChild(); return child;
  }) as never, SECRET_ENV);
  const click = { siteId: 'galexii', confirm: 'galexii', by: CLICK.by, network: true, proof: CLICK.proof };
  const pending = d.rollback!(click);
  assert.equal(file, path.join('/app', DEPLOY_CHILD));
  assert.deepEqual(child.sent, [{ t: 'rollback', ...click, dataDir: '/data', appRoot: '/app' }]);
  child.emit('message', { t: 'result', result: { ok: true, code: 'rolled-back', message: 'Restored.', runId: 'rb-1', forRunId: 'r-1', rolledBack: [{ part: 'web', versionId: 'v1', already: false, extra: 'drop' }], checks: [{ id: 'app', state: 'up' }, { id: 'app-bundle', state: 'not-applicable', detail: 'not applicable (rollback)' }], migrated: '0042', recordComplete: true, extra: TYPED } });
  const a = await pending;
  assert.equal(a.code, 'rolled-back');
  assert.equal(a.deploy, null);
  assert.equal(a.rollback?.forRunId, 'r-1');
  assert.deepEqual(a.rollback?.rolledBack, [{ part: 'web', versionId: 'v1', already: false }]);
  assert.equal(a.rollback?.checks[1].state, 'not-applicable');
  assert.equal(JSON.stringify(a).includes(TYPED), false);
  assert.equal(JSON.stringify(a).includes('extra'), false);
});

test('rollback bridge failures are bounded and the real child refuses missing settings before any engine', async () => {
  const click = { siteId: 'galexii', confirm: 'galexii', by: CLICK.by, network: true, proof: KEY };
  for (const event of ['exit', 'error', 'message']) {
    const d = siteDeployer('/app', '/data', (() => { const c = new FakeChild(); setImmediate(() => event === 'message' ? c.emit(event, { t: 'result', result: null }) : c.emit(event, event === 'error' ? Error(TYPED) : 1)); return c; }) as never);
    assert.equal((await d.rollback!(click)).code, 'failed');
  }
  const o = rollbackOffice();
  o.ctx.siteDeploys!.rollback = async () => { throw Error(TYPED); };
  const r = await call(o.ctx, RB, { account: OWNER, desktop: true });
  assert.equal(r.json.code, 'failed'); assert.equal(r.text.includes(TYPED), false);
  const root = appRootOf(path.join(import.meta.dirname, '..', 'src', 'server'))!;
  const a = await siteDeployer(root, DATA).rollback!(click);
  assert.equal(a.code, 'refused'); assert.match(a.message, /no readable settings/);
});


test('rollback HTTP method, body limit, malformed JSON, and rate limit all prevent child entry', async () => {
  for (const [options, status] of [[{ method: 'GET' }, 405], [{ raw: '{' }, 400], [{ raw: 'x'.repeat(9000) }, 413]] as const) {
    const o = rollbackOffice();
    assert.equal((await call(o.ctx, RB, { account: OWNER, desktop: true, ...options })).status, status);
    assert.equal(o.calls.length, 0);
  }
  const o = rollbackOffice();
  const fixedNow = Date.now() + 10_000_000_000;
  const rateOwner = 'rollback-rate-owner';
  o.ctx.accounts = { owner: { kind: 'named', id: rateOwner } };
  for (let i = 0; i < 20; i++) assert.equal((await call(o.ctx, RB, { account: rateOwner, desktop: true, now: () => fixedNow })).status, 200);
  assert.equal((await call(o.ctx, RB, { account: rateOwner, desktop: true, now: () => fixedNow })).status, 429);
  assert.equal(o.calls.length, 20, 'the rate-limited request never starts a child');
});

test('rollback passes from the gated HTTP route through the shared IPC bridge into the engine with recheck', async () => {
  const { handleRollbackStart, RECIPES } = await import('../icathos/sites/deploy-child.js');
  let engineCalls = 0;
  const childDeps = {
    recipes: RECIPES,
    run: async () => { throw Error('deploy must not run'); },
    rollback: async (_recipe: unknown, _local: unknown, req: { siteId: string; confirm: string; by: { id: string; name: string }; recheck(): unknown }) => {
      engineCalls++;
      assert.deepEqual([req.siteId, req.confirm, req.by], ['galexii', 'galexii', { id: OWNER, name: 'Sky' }]);
      assert.equal(req.recheck(), null);
      return { ok: true, code: 'rolled-back' as const, message: 'Restored.', runId: 'rb-2', forRunId: 'deploy-1', rolledBack: [], checks: [], migrated: null, recordComplete: true };
    },
    runnerDeps: () => ({}) as never,
    connected: () => true,
    owner: () => () => ({ kind: 'named' as const, id: OWNER }),
    proofNow: () => KEY,
    read: () => JSON.stringify({ repoPath: path.join(DATA, 'site'), stateFile: path.join(DATA, 'state.json'), cloudflareAccountId: 'a'.repeat(32) }),
  };
  class Bridge extends FakeChild {
    override send(m: unknown, cb?: (e: Error | null) => void) {
      super.send(m, cb);
      void handleRollbackStart(m, childDeps).then((result) => this.emit('message', { t: 'result', result }));
      return true;
    }
  }
  const o = rollbackOffice();
  o.ctx.siteDeploys = siteDeployer(path.join(DATA, 'app'), DATA, (() => new Bridge()) as never);
  const r = await call(o.ctx, RB, { account: OWNER, desktop: true });
  assert.equal(r.json.code, 'rolled-back');
  assert.equal(r.json.rollback.forRunId, 'deploy-1');
  assert.equal(engineCalls, 1);
});


test('rollback transport refuses fork and send failures without leaking error values', async () => {
  const click = { siteId: 'galexii', confirm: 'galexii', by: CLICK.by, network: true, proof: KEY };
  for (const mode of ['fork', 'send', 'callback']) {
    const d = siteDeployer('/app', '/data', (() => {
      if (mode === 'fork') throw Error(TYPED);
      class BrokenChild extends FakeChild {
        override send(_m: unknown, cb?: (e: Error | null) => void) {
          if (mode === 'send') throw Error(TYPED);
          cb?.(Error(TYPED)); return false;
        }
      }
      return new BrokenChild();
    }) as never);
    const a = await d.rollback!(click);
    assert.equal(a.code, 'failed', mode);
    assert.equal(JSON.stringify(a).includes(TYPED), false, mode);
    assert.match(a.message, /rollback/);
  }
});
