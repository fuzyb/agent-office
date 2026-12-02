// Decision K: the deploy process (icathos/sites/deploy-child.ts). The machine-local settings file, the owner rule
// re-asked from this machine's own files before every change, and one start message to one result. A stand-in
// runner only: nothing here runs git, npm, wrangler or a deploy. Files live in a throwaway folder.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Accounts, type OwnerState } from '../../../src/server/accounts.js';
import { handleStart, handleRollbackStart, parseRollbackStart, loadSettings, parseStart, proofNow, recheckFor, RECIPES, sameKey, settingsFile, type ChildDeps } from '../../sites/deploy-child.js';
import type { DeployRequest } from '../../sites/runner.js';

const ROOT = mkdtempSync(join(tmpdir(), 'icathos-deploy-child-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const APP = join(ROOT, 'app');
const DATA = join(ROOT, 'home', '.agent-office');
mkdirSync(APP, { recursive: true });
mkdirSync(join(DATA, 'sites'), { recursive: true });
const ACCOUNT = 'a'.repeat(32);
const TYPED = 'dummy-db-pass-2';
const SHA = 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4';

const GOOD = { repoPath: join(ROOT, 'galexii'), stateFile: join(ROOT, 'galexii', '.deploy-state.json'), cloudflareAccountId: ACCOUNT, database: { ref: 'abcdef123', pooler: 'pool.example.com', caFile: join(ROOT, 'ca.pem') } };
const write = (v: unknown, data = DATA) => writeFileSync(settingsFile(data, 'galexii'), typeof v === 'string' ? v : JSON.stringify(v));

// ── The settings file ────────────────────────────────────────────────────────────

test('the settings file: <data folder>/sites/<site>.json, outside the app folder, only the known keys, no secret', () => {
  assert.equal(settingsFile(DATA, 'galexii'), join(DATA, 'sites', 'galexii.json'));
  write(GOOD);
  const ok = loadSettings(DATA, APP, 'galexii');
  assert.ok('local' in ok, JSON.stringify(ok));
  assert.deepEqual(ok.local, { ...GOOD, recordDir: join(DATA, 'sites') });
  write({ ...GOOD, database: null });
  assert.ok('local' in loadSettings(DATA, APP, 'galexii'));
  const refusals: [string, unknown, RegExp][] = [
    ['a password key', { ...GOOD, password: TYPED }, /may hold only/],
    ['a token key', { ...GOOD, cloudflareApiToken: 'x' }, /no password, token/],
    ['a password in the database', { ...GOOD, database: { ...GOOD.database, password: TYPED } }, /never the password/],
    ['a relative folder', { ...GOOD, repoPath: 'galexii' }, /isn't usable/],
    ['a bad account id', { ...GOOD, cloudflareAccountId: 'office' }, /isn't usable/],
    ['not JSON', '{nope', /no readable settings/],
    ['an array', [GOOD], /may hold only/],
  ];
  for (const [why, v, expect] of refusals) {
    write(v);
    const r = loadSettings(DATA, APP, 'galexii');
    assert.ok('error' in r, why);
    assert.match(r.error, expect, why);
    assert.equal(r.error.includes(TYPED), false, `${why}: the value is never repeated`);
  }
  assert.match((loadSettings(DATA, APP, 'other') as { error: string }).error, /no readable settings for other/);
});

test('a settings file inside the app folder (the repository) is refused, even when it is valid', () => {
  const inApp = join(APP, '.agent-office');
  mkdirSync(join(inApp, 'sites'), { recursive: true });
  write(GOOD, inApp);
  const r = loadSettings(inApp, APP, 'galexii');
  assert.ok('error' in r);
  assert.match(r.error, /outside the app's own folder/);
});

test('a settings file over 8 KB is not read', () => {
  writeFileSync(settingsFile(DATA, 'galexii'), JSON.stringify(GOOD) + ' '.repeat(9000));
  assert.match((loadSettings(DATA, APP, 'galexii') as { error: string }).error, /no readable settings/);
});

// ── The re-check ─────────────────────────────────────────────────────────────────

test('the re-check: connected, still the named owner, the network facts, and the proof file still holding the key', () => {
  const state: { connected: boolean; owner: OwnerState; proof: string | null; asked: number } = { connected: true, owner: { kind: 'named', id: 'owner' }, proof: 'key-1', asked: 0 };
  const mk = (network = true, byId = 'owner') => recheckFor({
    byId, network, proof: 'key-1', connected: () => state.connected, owner: () => { state.asked++; return state.owner; }, proofNow: () => state.proof,
  });
  const r = mk();
  assert.equal(r(), null);
  assert.equal(r(), null);
  assert.equal(state.asked, 2, 'the owner is asked afresh every time');
  state.proof = 'key-2'; // the office restarted
  assert.equal(r()?.code, 'desktop-only');
  state.proof = null;
  assert.equal(r()?.code, 'desktop-only');
  state.proof = 'key-1';
  assert.equal(mk(false)()?.code, 'desktop-only', 'a request that came through a proxy or from another machine');
  assert.equal(mk(true, 'someone')()?.code, 'not-owner');
  state.owner = { kind: 'named', id: 'new-owner' };
  assert.equal(r()?.code, 'not-owner', 'the owner was changed at the terminal');
  state.owner = { kind: 'missing', id: 'owner' };
  assert.equal(r()?.code, 'not-owner', 'revoked');
  state.owner = { kind: 'none' };
  assert.equal(r()?.code, 'not-owner', 'cleared');
  state.owner = { kind: 'named', id: 'owner' };
  state.connected = false;
  assert.deepEqual(r(), { code: 'office-gone', message: 'The office this deploy came from has stopped, so the run stops here.' });
});

test("the re-check reads the office's real accounts file afresh: a new owner named at the terminal stops the run", () => {
  const dir = join(ROOT, 'accounts-home');
  mkdirSync(dir, { recursive: true });
  const save = (ownerAccountId: string | undefined, pad = '') => writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'owner', name: 'Sky', hash: 'not-a-real-hash' }, { id: 'other', name: 'Ada', hash: 'not-a-real-hash' }], invites: [], ownerAccountId, pad }));
  save('owner');
  writeFileSync(join(dir, 'desktop-proof.key'), 'key-1');
  const accounts = new Accounts(dir);
  const r = recheckFor({ byId: 'owner', network: true, proof: 'key-1', connected: () => true, owner: () => accounts.owner, proofNow: () => proofNow(dir) });
  assert.equal(r(), null);
  save('other', 'changed'); // a different size, so the file's stamp changes whatever the clock's resolution
  assert.equal(r()?.code, 'not-owner');
  save('owner', 'back again');
  assert.equal(r(), null);
  writeFileSync(join(dir, 'desktop-proof.key'), 'key-2');
  assert.equal(r()?.code, 'desktop-only');
});

test('sameKey is exact', () => {
  assert.equal(sameKey('k', 'k'), true);
  for (const [a, b] of [['k', 'K'], ['k', ''], ['', ''], [null, 'k'], ['k ', 'k']] as const) assert.equal(sameKey(a, b), false, `${a}/${b}`);
});

// ── One start message ────────────────────────────────────────────────────────────

const START = { t: 'start', siteId: 'galexii', scope: 'all', commit: SHA, confirm: 'galexii f1c2a3b', by: { id: 'owner', name: 'Sky' }, migrationsConfirmed: true, network: true, proof: 'key-1', dataDir: DATA, appRoot: APP, password: TYPED };

function deps(over: Partial<ChildDeps> = {}) {
  const seen: { req: DeployRequest; value: string | null; heldAfter?: boolean }[] = [];
  const d: ChildDeps = {
    recipes: RECIPES,
    async run(_recipe, _local, req) {
      const value = req.migrations?.password.held ? req.migrations.password.take() : null;
      seen.push({ req, value });
      return { ok: true, code: 'deployed', message: 'ok', runId: 'r', deployed: [], rollbackPoints: [], checks: [], rollbackOffered: false, migrated: null, recordComplete: true };
    },
    runnerDeps: () => ({}) as never,
    connected: () => true,
    owner: () => () => ({ kind: 'named', id: 'owner' }),
    proofNow: () => 'key-1',
    ...over,
  };
  return { d, seen };
}

test('a start message runs the runner once: the password moves into a DeployPassword and leaves the message', async () => {
  write(GOOD);
  const { d, seen } = deps();
  const msg = { ...START };
  const r = await handleStart(msg, d);
  assert.equal(r.code, 'deployed');
  assert.equal(msg.password, null, "the message's copy is cleared");
  assert.equal(seen.length, 1);
  const req = seen[0].req;
  assert.equal(seen[0].value, TYPED);
  assert.deepEqual([req.siteId, req.scope, req.commit, req.confirm, req.by], ['galexii', 'all', SHA, 'galexii f1c2a3b', { id: 'owner', name: 'Sky' }]);
  assert.equal(req.migrations?.confirmed, true);
  assert.equal(JSON.stringify(req).includes(TYPED), false);
  assert.equal(req.recheck(), null, 'the re-check is the live one');
});

test('without the migrations confirmation the password is dropped and never reaches the runner', async () => {
  write(GOOD);
  const { d, seen } = deps();
  await handleStart({ ...START, migrationsConfirmed: false }, d);
  assert.equal(seen[0].req.migrations, null);
  assert.equal(seen[0].value, null);
});

test('refusals before the runner: an unreadable message, an unknown site, no settings; and a runner that throws is failed', async () => {
  write(GOOD);
  const cases: [string, unknown, RegExp][] = [
    ['not a start', { ...START, t: 'go' }, /readable click/],
    ['a relative data folder', { ...START, dataDir: 'home' }, /readable click/],
    ['no proof field', { ...START, proof: 5 }, /readable click/],
    ['an unknown site', { ...START, siteId: 'simply-bliss' }, /no recipe for simply-bliss/],
    ['a prototype key as the site', { ...START, siteId: 'constructor' }, /no recipe/],
  ];
  for (const [why, msg, expect] of cases) {
    const { d, seen } = deps();
    const r = await handleStart(msg, d);
    assert.equal(r.code, 'refused', why);
    assert.match(r.message, expect, why);
    assert.equal(seen.length, 0, `${why}: the runner did not run`);
    assert.equal((msg as { password: unknown }).password, null, `${why}: the password was cleared anyway`);
  }
  rmSync(settingsFile(DATA, 'galexii'));
  const none = deps();
  assert.match((await handleStart({ ...START }, none.d)).message, /no readable settings/);
  assert.equal(none.seen.length, 0);
  write(GOOD);
  const boom = deps({ run: async () => { throw new Error(`boom ${TYPED}`); } });
  const r = await handleStart({ ...START }, boom.d);
  assert.equal(r.code, 'failed');
  assert.equal(r.message.includes(TYPED), false);
});

test('parseStart: exactly the fields, in their shapes', () => {
  assert.ok(parseStart(START));
  assert.equal(parseStart({ ...START, scope: 'api' }), null);
  assert.equal(parseStart({ ...START, by: { id: 'owner' } }), null);
  assert.equal(parseStart({ ...START, network: 'yes' }), null);
  assert.equal(parseStart({ ...START, password: 5 }), null);
  assert.equal(parseStart(null), null);
});

test('the child prints nothing and never names a value in its source: no console, no env reads of secrets', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(join(import.meta.dirname, '..', '..', 'sites', 'deploy-child.ts'), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
  assert.doesNotMatch(src, /console\./);
  assert.doesNotMatch(src, /process\.env/);
  assert.doesNotMatch(src, /writeFile|appendFile/, 'the child writes nothing itself; the record is the runner\'s');
});


const ROLLBACK_START = { t: 'rollback', siteId: 'galexii', confirm: 'galexii', by: { id: 'owner', name: 'Sky' }, network: true, proof: 'key-1', dataDir: DATA, appRoot: APP };
const ROLLED = { ok: true, code: 'rolled-back' as const, message: 'Restored.', runId: 'rb-1', forRunId: 'deploy-1', rolledBack: [], checks: [], migrated: null, recordComplete: true };

test('rollback child: every gate passes before engine entry, and the engine receives a live recheck', async () => {
  write(GOOD);
  let owner: OwnerState = { kind: 'named', id: 'owner' };
  let proof: string | null = 'key-1';
  let connected = true;
  let calls = 0;
  const { d, seen } = deps({ owner: () => () => owner, proofNow: () => proof, connected: () => connected,
    rollback: async (recipe, local, req) => {
      calls++;
      assert.equal(recipe.id, 'galexii');
      assert.equal(local.recordDir, join(DATA, 'sites'));
      assert.deepEqual([req.siteId, req.confirm, req.by], ['galexii', 'galexii', ROLLBACK_START.by]);
      assert.equal('migrations' in req, false);
      assert.equal(req.recheck(), null);
      owner = { kind: 'named', id: 'someone' };
      assert.equal(req.recheck()?.code, 'not-owner');
      owner = { kind: 'none' };
      assert.equal(req.recheck()?.code, 'not-owner');
      owner = { kind: 'missing', id: 'owner' };
      assert.equal(req.recheck()?.code, 'not-owner');
      owner = { kind: 'named', id: 'owner' };
      proof = 'restarted';
      assert.equal(req.recheck()?.code, 'desktop-only');
      proof = null;
      assert.equal(req.recheck()?.code, 'desktop-only');
      proof = 'key-1'; connected = false;
      assert.equal(req.recheck()?.code, 'office-gone');
      return ROLLED;
    },
  });
  assert.equal((await handleRollbackStart(ROLLBACK_START, d)).code, 'rolled-back');
  assert.equal(calls, 1);
  assert.equal(seen.length, 0, 'never the deploy engine');
});

test('rollback child refuses every malformed or unauthorized click before the engine, even if the route was bypassed', async () => {
  write(GOOD);
  const cases: [string, unknown, Partial<ChildDeps>][] = [
    ['wrong message', { ...ROLLBACK_START, t: 'start' }, {}],
    ['no typed id', { ...ROLLBACK_START, confirm: '' }, {}],
    ['wrong typed id', { ...ROLLBACK_START, confirm: 'yes' }, {}],
    ['unknown site', { ...ROLLBACK_START, siteId: 'unknown', confirm: 'unknown' }, {}],
    ['prototype site', { ...ROLLBACK_START, siteId: 'constructor', confirm: 'constructor' }, {}],
    ['bad site path', { ...ROLLBACK_START, siteId: '../galexii' }, {}],
    ['no account', { ...ROLLBACK_START, by: {} }, {}],
    ['different account', { ...ROLLBACK_START, by: { id: 'someone', name: 'Other' } }, {}],
    ['no owner', ROLLBACK_START, { owner: () => () => ({ kind: 'none' }) }],
    ['revoked owner', ROLLBACK_START, { owner: () => () => ({ kind: 'missing', id: 'owner' }) }],
    ['changed owner', ROLLBACK_START, { owner: () => () => ({ kind: 'named', id: 'other' }) }],
    ['remote/proxy', { ...ROLLBACK_START, network: false }, {}],
    ['missing proof', { ...ROLLBACK_START, proof: '' }, {}],
    ['wrong proof', { ...ROLLBACK_START, proof: 'wrong' }, {}],
    ['missing proof file', ROLLBACK_START, { proofNow: () => null }],
    ['closed office channel', ROLLBACK_START, { connected: () => false }],
    ['relative data path', { ...ROLLBACK_START, dataDir: '.' }, {}],
    ['relative app path', { ...ROLLBACK_START, appRoot: '.' }, {}],
    ['password supplied', { ...ROLLBACK_START, password: TYPED }, {}],
    ['deploy fields', { ...ROLLBACK_START, scope: 'all', commit: SHA }, {}],
    ['unknown field', { ...ROLLBACK_START, command: 'anything' }, {}],
    ['extra account field', { ...ROLLBACK_START, by: { ...ROLLBACK_START.by, owner: true } }, {}],
    ['bad settings', ROLLBACK_START, { read: () => '{}' }],
    ['no settings', ROLLBACK_START, { read: () => { throw Error('missing'); } }],
    ['settings inside app', { ...ROLLBACK_START, dataDir: APP }, {}],
  ];
  for (const [why, msg, over] of cases) {
    let calls = 0;
    const { d, seen } = deps({ rollback: async () => { calls++; return ROLLED; }, ...over });
    const result = await handleRollbackStart(msg, d);
    assert.equal(result.ok, false, why);
    assert.equal(result.code, 'refused', why);
    assert.equal(calls, 0, why + ': no engine entry');
    assert.equal(seen.length, 0, why + ': no deploy entry');
    assert.equal(JSON.stringify(result).includes(TYPED), false);
  }
  assert.ok(parseRollbackStart(ROLLBACK_START));
  const { d } = deps({ rollback: async () => { throw Error(TYPED); } });
  const result = await handleRollbackStart(ROLLBACK_START, d);
  assert.equal(result.code, 'failed');
  assert.equal(result.message.includes(TYPED), false);
});
