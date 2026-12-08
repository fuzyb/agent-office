// S4-M4: the owner's commands on POST /api/icathos/command (approval.*, site.*, app.*), the owner
// account, desktop-only and typed confirmation; and pause/resume becoming the owner's once one is named.
// A stand-in office: no real worker, terminal, GitHub, deploy or network. Nothing here may run anything:
// every command that passes every check answers `not-available`, except approval.merge, which reaches the
// floor's owner merge (S4-M3): here a stand-in that records the call and merges nothing.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Accounts, accountsCommand } from '../src/server/accounts.js';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type CommandFloor, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import {
  APPROVAL_ID_MAX, confirmRefusal, DESKTOP_ONLY, NOT_WIRED, OWNER_COMMANDS, OWNER_MISSING, OWNER_ONLY_CONFIRM, ownerGate, parseOwnerCommand,
} from '../src/server/http/routes/icathos-owner.js';
import type { OwnerState } from '../src/server/accounts.js';
import { createDesktopProof, DESKTOP_PROOF_FILE, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

// A throwaway office data folder with its own desktop proof. The key is generated here at run time and
// read back from that file; no key is written in this source.
const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-proof-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const HOST = 'office.test:4800';
const OWNER = 'owner-acct';
const SHA = 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4';

/** A stand-in office whose owner is `ownerAccountId` (named), none when undefined, or `opts.owner` as given. */
function office(ownerAccountId: string | undefined, opts: { trustProxy?: boolean; proof?: IcathosCtx['desktopProof']; owner?: OwnerState } = {}) {
  const owner: OwnerState = opts.owner ?? (ownerAccountId === undefined ? { kind: 'none' } : { kind: 'named', id: ownerAccountId });
  const prompts: string[] = [];
  const pauses: string[] = [];
  const merges: unknown[] = [];
  const w = { id: 'u1', kind: 'agent', name: 'U1', status: 'idle' } as WorkerInfo;
  const floor: CommandFloor = {
    id: 'icathos',
    def: { repo: 'fuzyb/agent-office' },
    // A stand-in owner merge: it records that it was reached and merges nothing.
    ownerMerge: { merge: async (r) => (merges.push(r), REACHED) },
    workers: {
      get: (id) => (id === 'u1' ? w : undefined),
      list: () => [w],
      prompt: (id) => { prompts.push(id); return undefined; },
      pause: (id) => { pauses.push(`pause:${id}`); return undefined; },
      unpause: (id) => { pauses.push(`unpause:${id}`); return undefined; },
    },
  };
  const ctx: IcathosCtx = {
    cfg: { trustProxy: opts.trustProxy ?? false } as IcathosCtx['cfg'],
    accounts: { owner },
    desktopProof: opts.proof ?? PROOF,
    workerFloor: (id) => (floor.workers.get(id) ? floor : undefined),
    floors: new Map([[floor.id, floor]]),
  };
  return { ctx, prompts, pauses, merges };
}

/** What the stand-in owner merge answers: the route maps it to the contract's `not-ready`. */
const REACHED = { ok: false as const, code: 'not-ready' as const, message: 'stand-in: the owner merge was reached. Nothing was merged.' };
/** What a command that passed every check answers here: the owner merge's answer for a merge, `not-available` for the rest. */
const passed = (type: string) => (type === 'approval.merge' ? 'not-ready' : 'not-available');

let n = 0;
interface Over { account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string | undefined> }
async function call(ctx: IcathosCtx, body: unknown, over: Over = {}) {
  const headers: Record<string, string | undefined> = {
    origin: ORIGIN, host: HOST, 'content-type': 'application/json', 'x-icathos': '1',
    ...(over.desktop ? { [DESKTOP_PROOF_HEADER]: KEY } : {}), ...over.headers,
  };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'POST', headers, socket: { remoteAddress: over.remote ?? '127.0.0.1' },
  }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  // A fresh rate-limit bucket per call: each account id is new unless it is the owner's or a guest.
  const id = over.account === null ? undefined : over.account ?? `other-${++n}`;
  const session = id ? { account: { id, name: id === OWNER ? 'Sky' : 'Someone' } } : {};
  const log = console.log;
  console.log = () => {};
  try {
    await handleIcathosCommand(ctx, { req, res, url: new URL(`http://x${ICATHOS_COMMAND_PATH}`), path: ICATHOS_COMMAND_PATH, session } as never, () => Date.now() + ++n * 61_000);
  } finally {
    console.log = log;
  }
  return { status: out.status, json: out.text ? JSON.parse(out.text) : undefined };
}

const merge = (over: Record<string, unknown> = {}) => ({ type: 'approval.merge', repo: 'fuzyb/agent-office', pr: 42, headSha: SHA, method: 'squash', confirm: '42', ...over });
const VALID: Record<string, Record<string, unknown>> = {
  'approval.merge': merge(),
  'approval.ask-changes': { type: 'approval.ask-changes', approvalId: 'a1', text: 'Rename the test.' },
  'approval.hold': { type: 'approval.hold', approvalId: 'a1', reason: 'After the art pass' },
  'approval.release': { type: 'approval.release', approvalId: 'a1' },
  'site.deploy': { type: 'site.deploy', siteId: 'galexii', scope: 'all', commit: SHA, confirm: 'galexii f1c2a3b' },
  'site.rollback': { type: 'site.rollback', siteId: 'galexii', confirm: 'galexii' },
  'app.update': { type: 'app.update', sha: SHA, when: 'idle', confirm: 'f1c2a3b' },
  'worker.hire': { type: 'worker.hire', floorId: 'icathos', brief: 'Write the release notes.' },
  'worker.send-home': { type: 'worker.send-home', workerId: 'u1' },
};

// ── Parsing ──────────────────────────────────────────────────────────────────────

test('the owner commands parse exactly; extra or missing fields and bad values are refused', () => {
  assert.deepEqual([...OWNER_COMMANDS].sort(), Object.keys(VALID).sort());
  for (const [type, body] of Object.entries(VALID)) assert.ok(parseOwnerCommand(body), type);
  assert.deepEqual(parseOwnerCommand(merge()), { ...merge(), ownerOnlyConfirm: null });
  assert.deepEqual(parseOwnerCommand({ type: 'approval.hold', approvalId: 'a1' }), { type: 'approval.hold', approvalId: 'a1', reason: null });
  for (const bad of [
    { ...merge(), admin: true }, { ...merge(), auto: true }, merge({ method: 'merge' }), merge({ method: 'rebase' }),
    merge({ headSha: SHA.slice(0, 7) }), merge({ headSha: SHA.toUpperCase() }), merge({ pr: 0 }), merge({ pr: '42' }), merge({ repo: 'x' }),
    merge({ confirm: '' }), merge({ confirm: 'x'.repeat(21) }), merge({ ownerOnlyConfirm: 5 }),
    { ...VALID['approval.ask-changes'], text: '  ' }, { ...VALID['approval.ask-changes'], text: 'x'.repeat(4001) }, { ...VALID['approval.ask-changes'], workerId: 'u1' },
    { ...VALID['approval.hold'], reason: 'x'.repeat(301) }, { type: 'approval.release' },
    { type: 'approval.release', approvalId: '' }, { type: 'approval.release', approvalId: 'x'.repeat(APPROVAL_ID_MAX + 1) }, { type: 'approval.release', approvalId: 101 },
    { ...VALID['site.deploy'], scope: 'api' }, { ...VALID['site.deploy'], siteId: 'Galexii' }, { ...VALID['site.deploy'], commit: 'HEAD' },
    { ...VALID['site.deploy'], commit: '--force' }, { ...VALID['site.deploy'], cwd: '..' }, { ...VALID['site.rollback'], versionId: 'x' },
    { ...VALID['app.update'], when: 'later' }, { ...VALID['app.update'], sha: 'main' },
    { type: 'approval.approve', approvalId: 'a1' }, { type: 'site.delete', siteId: 'galexii' }, { type: 'app.install' },
    // Hiring (PR-B): an agent only (no kind, no desk), a brief of 1 to 4000 characters, ids by the route's rule.
    { ...VALID['worker.hire'], kind: 'shell' }, { ...VALID['worker.hire'], deskId: 'desk-3' }, { ...VALID['worker.hire'], desk: 'desk-3' }, { ...VALID['worker.hire'], issue: 7 },
    { type: 'worker.hire', floorId: 'icathos' }, { type: 'worker.hire', brief: 'x' }, { ...VALID['worker.hire'], brief: '   ' }, { ...VALID['worker.hire'], brief: 'x'.repeat(4001) },
    { ...VALID['worker.hire'], floorId: '../x' }, { ...VALID['worker.hire'], floorId: '' }, { ...VALID['worker.hire'], floorId: 'x'.repeat(65) },
    { ...VALID['worker.hire'], provider: 5 }, { ...VALID['worker.hire'], provider: '' }, { ...VALID['worker.hire'], model: 'x'.repeat(201) }, { ...VALID['worker.hire'], worktree: 'yes' },
    { ...VALID['worker.hire'], role: ['developer'] }, { ...VALID['worker.hire'], name: null },
    // Send home (PR-B): the worker only; nothing about its worktree can be asked for (D4: always kept).
    { ...VALID['worker.send-home'], cleanup: 'all' }, { ...VALID['worker.send-home'], cleanup: 'keep' }, { type: 'worker.send-home' }, { type: 'worker.send-home', workerId: '' }, { type: 'worker.send-home', workerId: '../u1' },
  ]) assert.equal(parseOwnerCommand(bad), null, JSON.stringify(bad).slice(0, 100));
  // A hire's optional fields are kept as given, and its brief is cleaned like the other texts (control characters out).
  assert.deepEqual(parseOwnerCommand({ ...VALID['worker.hire'], brief: ' Ship it\r\nnow\u0007 ', provider: 'codex', model: 'gpt-5.5', effort: 'high', role: 'developer', name: 'Ada', worktree: false }),
    { type: 'worker.hire', floorId: 'icathos', brief: 'Ship it\nnow', provider: 'codex', model: 'gpt-5.5', effort: 'high', role: 'developer', name: 'Ada', worktree: false });
});

test("approval ids follow the contract's rule: a PR card's pr:<owner>/<repo>:<n>, a decision's id, 1 to 200 characters", async () => {
  // icathos/api/approvals-protocol.ts isId (MAX_ID 200); a PR card's id is approvalIdOf(repo, pr).
  const ids = ['pr:example/fixture:101', 'pr:fuzyb/agent-office:42', 'decision-fx-1', 'x', 'x'.repeat(APPROVAL_ID_MAX)];
  for (const approvalId of ids) {
    assert.deepEqual(parseOwnerCommand({ type: 'approval.release', approvalId }), { type: 'approval.release', approvalId }, approvalId.slice(0, 40));
    assert.deepEqual(parseOwnerCommand({ type: 'approval.hold', approvalId }), { type: 'approval.hold', approvalId, reason: null });
    assert.deepEqual(parseOwnerCommand({ type: 'approval.ask-changes', approvalId, text: 'Rename the test.' }), { type: 'approval.ask-changes', approvalId, text: 'Rename the test.' });
  }
  // Through the route, the owner's hold, release and ask for changes on a PR card reach the not-built answer, not a 400.
  const o = office(OWNER);
  for (const body of [
    { type: 'approval.hold', approvalId: 'pr:example/fixture:101' },
    { type: 'approval.release', approvalId: 'pr:example/fixture:101' },
    { type: 'approval.ask-changes', approvalId: 'pr:example/fixture:101', text: 'Rename the test.' },
  ]) {
    const r = await call(o.ctx, body, { account: OWNER, remote: '192.168.1.20' });
    assert.deepEqual([r.status, r.json.code], [200, 'not-available'], body.type);
  }
  for (const approvalId of ['', 'x'.repeat(APPROVAL_ID_MAX + 1)]) {
    assert.equal((await call(o.ctx, { type: 'approval.release', approvalId }, { account: OWNER })).status, 400, `length ${approvalId.length}`);
  }
});

// ── Who ──────────────────────────────────────────────────────────────────────────

test("with no owner named, every owner command AND pause and resume are refused for everyone (Sky's G(b))", async () => {
  const o = office(undefined);
  for (const body of [...Object.values(VALID), { type: 'worker.pause', workerId: 'u1' }, { type: 'worker.resume', workerId: 'u1' }]) {
    for (const account of [OWNER, 'someone', null]) {
      const r = await call(o.ctx, body, { account, desktop: true });
      assert.equal(r.status, 403, `${body.type} as ${account}`);
      assert.equal(r.json.code, 'not-owner');
      assert.match(r.json.message, /No owner account is set/);
    }
  }
  assert.deepEqual(o.pauses, [], 'nobody paused anything');
});

test('another account and a shared-password guest are not the owner; nothing happens', async () => {
  const o = office(OWNER);
  for (const body of Object.values(VALID)) {
    const other = await call(o.ctx, body, { account: 'someone', desktop: true });
    assert.deepEqual([other.status, other.json.code], [403, 'not-owner'], body.type as string);
    const guest = await call(o.ctx, body, { account: null, desktop: true });
    assert.deepEqual([guest.status, guest.json.code], [403, 'not-owner'], body.type as string);
    assert.match(guest.json.message, /shared office password is not the owner/);
  }
  assert.deepEqual([o.prompts, o.pauses], [[], []]);
});

test('once an owner is named, only the owner pauses and resumes', async () => {
  const o = office(OWNER);
  for (const type of ['worker.pause', 'worker.resume']) {
    for (const account of ['someone', null]) {
      const r = await call(o.ctx, { type, workerId: 'u1' }, { account });
      assert.deepEqual([r.status, r.json.code], [403, 'not-owner'], `${type} as ${account}`);
    }
  }
  assert.deepEqual(o.pauses, []);
  assert.deepEqual((await call(o.ctx, { type: 'worker.pause', workerId: 'u1' }, { account: OWNER })).json.ok, true);
  assert.deepEqual((await call(o.ctx, { type: 'worker.resume', workerId: 'u1' }, { account: OWNER })).json.ok, true);
  assert.deepEqual(o.pauses, ['pause:u1', 'unpause:u1']);
  // Talk is unchanged by this task.
  assert.equal((await call(o.ctx, { type: 'worker.talk', workerId: 'u1', text: 'hi' }, { account: 'someone' })).json.ok, true);
});

// ── From where ───────────────────────────────────────────────────────────────────

test('merge, deploy, roll back, update, hire and send home need the desktop app: the desktop proof, loopback, and no proxy', async () => {
  const o = office(OWNER);
  assert.deepEqual([...DESKTOP_ONLY].sort(), ['app.update', 'approval.merge', 'site.deploy', 'site.rollback', 'worker.hire', 'worker.send-home']);
  for (const type of DESKTOP_ONLY) {
    const body = VALID[type];
    for (const [why, over] of [
      ['a browser (no proof)', {}],
      ['the old header alone', { headers: { 'x-icathos-desktop': '1' } }],
      // An SSH tunnel's sshd connects from loopback: without the key it is just another browser.
      ['a tunnel: loopback, no proof', { remote: '127.0.0.1' }],
      ['a wrong proof', { headers: { [DESKTOP_PROOF_HEADER]: 'not-the-key' } }],
      ['an empty proof', { headers: { [DESKTOP_PROOF_HEADER]: '' } }],
      ['the proof with one character changed', { headers: { [DESKTOP_PROOF_HEADER]: KEY.slice(0, -1) + (KEY.endsWith('A') ? 'B' : 'A') } }],
      ['the proof with a suffix', { headers: { [DESKTOP_PROOF_HEADER]: `${KEY}x` } }],
      ['a phone over the network, with the proof', { desktop: true, remote: '192.168.1.20' }],
      ['a tailnet peer, with the proof', { desktop: true, remote: '100.64.0.7' }],
      ['proxied: Forwarded', { desktop: true, headers: { forwarded: 'for=203.0.113.9' } }],
      ['proxied: X-Forwarded-For', { desktop: true, headers: { 'x-forwarded-for': '203.0.113.9' } }],
      ['proxied: X-Real-IP', { desktop: true, headers: { 'x-real-ip': '203.0.113.9' } }],
      ['proxied: CF-Connecting-IP', { desktop: true, headers: { 'cf-connecting-ip': '203.0.113.9' } }],
      ['proxied: an empty X-Forwarded-For', { desktop: true, headers: { 'x-forwarded-for': '' } }],
    ] as const) {
      const r = await call(o.ctx, body, { account: OWNER, ...over });
      assert.deepEqual([r.status, r.json.code], [403, 'desktop-only'], `${type}: ${why}`);
    }
    for (const remote of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      const r = await call(o.ctx, body, { account: OWNER, desktop: true, remote });
      assert.deepEqual([r.status, r.json.code], [200, passed(type)], `${type} from ${remote}`);
    }
  }
  // Hold, release and ask for changes are allowed from the owner's phone or browser too.
  for (const type of ['approval.hold', 'approval.release', 'approval.ask-changes']) {
    const r = await call(o.ctx, VALID[type], { account: OWNER, remote: '192.168.1.20' });
    assert.deepEqual([r.status, r.json.code], [200, 'not-available'], type);
  }
});

test('an office behind a proxy (--trust-proxy) never counts a request as the desktop app, even with the proof', async () => {
  const o = office(OWNER, { trustProxy: true });
  for (const type of DESKTOP_ONLY) {
    const r = await call(o.ctx, VALID[type], { account: OWNER, desktop: true });
    assert.deepEqual([r.status, r.json.code], [403, 'desktop-only'], type);
  }
  // Hold is not desktop-only, so it still reaches the not-built answer.
  assert.equal((await call(o.ctx, VALID['approval.hold'], { account: OWNER })).json.code, 'not-available');
});

test("a restart writes a new key; the last run's key no longer counts", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ao-proof-restart-'));
  try {
    const first = createDesktopProof(dir);
    const oldKey = readFileSync(first.file, 'utf8');
    const second = createDesktopProof(dir);
    const newKey = readFileSync(second.file, 'utf8');
    assert.notEqual(oldKey, newKey);
    assert.equal(second.matches(oldKey), false);
    assert.equal(second.matches(newKey), true);
    const o = office(OWNER, { proof: second });
    const stale = await call(o.ctx, VALID['approval.merge'], { account: OWNER, headers: { [DESKTOP_PROOF_HEADER]: oldKey } });
    assert.deepEqual([stale.status, stale.json.code], [403, 'desktop-only']);
    const fresh = await call(o.ctx, VALID['approval.merge'], { account: OWNER, headers: { [DESKTOP_PROOF_HEADER]: newKey } });
    assert.deepEqual([fresh.status, fresh.json.code], [200, passed('approval.merge')]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the desktop proof file: random, only in the data folder, 0600 where the OS honours it; unwritable means nothing matches', () => {
  assert.equal(path.dirname(PROOF.file), PROOF_DIR);
  assert.equal(path.basename(PROOF.file), DESKTOP_PROOF_FILE);
  assert.match(KEY, /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url');
  if (process.platform !== 'win32') assert.equal(statSync(PROOF.file).mode & 0o777, 0o600);
  for (const bad of [undefined, null, 1, [KEY], { k: KEY }, '', ' ' + KEY, KEY.toUpperCase() === KEY ? `${KEY}x` : KEY.toUpperCase()]) {
    assert.equal(PROOF.matches(bad), false, String(bad).slice(0, 10));
  }
  assert.equal(PROOF.matches(KEY), true);
  // No temporary files are left beside it.
  assert.deepEqual(readdirSync(PROOF_DIR).filter((f) => f.endsWith('.tmp')), []);
  // A data folder that can't be written: the error is logged without the key, and nothing ever matches.
  const errors: string[] = [];
  const err = console.error;
  console.error = (...m: unknown[]) => { errors.push(m.join(' ')); };
  try {
    const broken = createDesktopProof(path.join(PROOF_DIR, 'no', 'such', 'folder'));
    assert.equal(broken.matches(''), false);
    assert.equal(broken.matches(KEY), false);
  } finally {
    console.error = err;
  }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /desktop-only Icathos commands will be refused/);
});

test('the route and the proof module never log, return or expose the key', () => {
  const read = (p: string) => readFileSync(path.join(import.meta.dirname, '..', ...p.split('/')), 'utf8');
  const proofSrc = read('src/server/desktop-proof.ts');
  assert.doesNotMatch(proofSrc, /console\.(log|error|warn)\([^)]*\bkey\b/);
  const ownerSrc = read('src/server/http/routes/icathos-owner.ts');
  const routeSrc = read('src/server/http/routes/icathos.ts');
  for (const src of [ownerSrc, routeSrc]) {
    assert.doesNotMatch(src, /readFileSync|desktop-proof\.key/, 'the route never reads the key file itself');
    assert.doesNotMatch(src, /console\.[a-z]+\([^)]*proof/i, 'nothing logs the proof');
  }
});

test("the route's own gates come first for owner commands too: same origin, JSON, x-icathos", async () => {
  const o = office(OWNER);
  const body = VALID['approval.merge'];
  assert.equal((await call(o.ctx, body, { account: OWNER, desktop: true, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(o.ctx, body, { account: OWNER, desktop: true, headers: { origin: undefined } })).status, 403);
  assert.equal((await call(o.ctx, body, { account: OWNER, desktop: true, headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call(o.ctx, body, { account: OWNER, desktop: true, headers: { 'x-icathos': undefined } })).status, 403);
  const bad = await call(o.ctx, { ...body, admin: true }, { account: OWNER, desktop: true });
  assert.equal(bad.status, 400);
});

// ── Typed confirmation ───────────────────────────────────────────────────────────

test('typed confirmation: the PR number, the owner-only line, the site and commit, the version', async () => {
  const o = office(OWNER);
  const code = async (body: unknown) => (await call(o.ctx, body, { account: OWNER, desktop: true })).json.code;
  // The contract's rule (icathos/api/approvals-protocol.ts): exactly the number, spaces around ignored, no "#".
  assert.equal(await code(merge({ confirm: '42' })), passed('approval.merge'));
  assert.equal(await code(merge({ confirm: ' 42 ' })), passed('approval.merge'));
  for (const typed of ['#42', '43', '042', '4 2', 'yes', '#', '42.0', '+42']) assert.equal(await code(merge({ confirm: typed })), 'confirm-mismatch', typed);
  // The same for a PR card of pr:example/fixture:101: only "101". (That repository has no floor here, so a confirmed one is unknown.)
  const card101 = merge({ repo: 'example/fixture', pr: 101 });
  assert.equal(await code({ ...card101, confirm: '101' }), 'unknown-approval');
  assert.equal(await code({ ...card101, confirm: '#101' }), 'confirm-mismatch');
  assert.equal(await code(merge({ ownerOnlyConfirm: OWNER_ONLY_CONFIRM })), passed('approval.merge'));
  assert.equal(await code(merge({ ownerOnlyConfirm: 'yes' })), 'confirm-mismatch');
  assert.equal(await code({ ...VALID['site.deploy'], confirm: 'GALEXII  F1C2A3B' }), 'not-available');
  for (const typed of ['galexii', 'f1c2a3b', 'galexii f1c2a3', 'other f1c2a3b']) assert.equal(await code({ ...VALID['site.deploy'], confirm: typed }), 'confirm-mismatch', typed);
  assert.equal(await code({ ...VALID['site.rollback'], confirm: 'yes' }), 'confirm-mismatch');
  assert.equal(await code({ ...VALID['app.update'], confirm: SHA }), 'confirm-mismatch');
  assert.equal(confirmRefusal(parseOwnerCommand(VALID['site.deploy'])!), null);
  assert.equal(confirmRefusal(parseOwnerCommand(VALID['approval.hold'])!), null, 'hold needs no typing');
});

test('nothing runs: every command that passes every check answers not-available (a merge reaches only the owner merge), and touches no worker', async () => {
  const o = office(OWNER);
  for (const [type, body] of Object.entries(VALID)) {
    const r = await call(o.ctx, body, { account: OWNER, desktop: true });
    const want = type === 'approval.merge' ? REACHED.message : NOT_WIRED[type as keyof typeof NOT_WIRED];
    assert.deepEqual(r, { status: 200, json: { ok: false, code: passed(type), message: want } }, type);
    assert.match(r.json.message, /Nothing was/);
  }
  assert.deepEqual([o.prompts, o.pauses], [[], []]);
  assert.equal(o.merges.length, 1, 'the merge reached the owner merge once, and nothing else did');
  assert.equal('approval.merge' in NOT_WIRED, false, 'approval.merge is no longer answered "not built yet"');
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'http', 'routes', 'icathos-owner.ts'), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
  for (const banned of ['child_process', 'spawn(', 'exec', 'fetch(', 'writeFile', 'process.env', 'Access-Control', "from '../../github", "from '../../merge", 'wrangler ', 'gh pr']) {
    assert.equal(src.includes(banned), false, `icathos-owner.ts mentions ${banned}`);
  }
});

test('ownerGate on its own: a missing owner fails closed first, then owner, then desktop', () => {
  const named = { kind: 'named', id: OWNER } as const;
  const none = { kind: 'none' } as const;
  const missing = { kind: 'missing', id: OWNER } as const;
  assert.equal(ownerGate('approval.merge', named, OWNER, true), null);
  assert.equal(ownerGate('approval.merge', named, OWNER, false)?.code, 'desktop-only');
  assert.equal(ownerGate('approval.merge', named, 'x', false)?.code, 'not-owner');
  assert.equal(ownerGate('approval.hold', named, OWNER, false), null);
  for (const who of [OWNER, 'x', undefined]) {
    assert.equal(ownerGate('worker.pause', none, who, false)?.code, 'not-owner', "never named: closed (Sky's G(b))");
    assert.equal(ownerGate('worker.resume', none, who, false)?.code, 'not-owner');
  }
  assert.equal(ownerGate('worker.pause', named, OWNER, false), null, 'the named owner pauses');
  assert.equal(ownerGate('worker.pause', named, undefined, false)?.code, 'not-owner');
  for (const type of ['worker.pause', 'worker.resume', ...OWNER_COMMANDS] as const) {
    for (const who of [OWNER, 'x', undefined]) {
      const r = ownerGate(type, missing, who, true);
      assert.equal(r?.code, 'not-owner', `${type} as ${who} with the owner missing`);
      assert.equal(r?.message, OWNER_MISSING);
    }
  }
});

// ── The owner account ────────────────────────────────────────────────────────────

/** A throwaway accounts.json with two admin accounts, Sky and Ada. */
async function accountsWith(dir: string) {
  const a = new Accounts(dir);
  const sky = await a.join(a.invite('the terminal', 'admin', 'Sky').token as string, '', 'long-enough-password');
  const ada = await a.join(a.invite('the terminal', 'admin', 'Ada').token as string, '', 'long-enough-password');
  assert.ok(typeof sky !== 'string' && typeof ada !== 'string');
  return { a, sky, ada };
}

test('accounts.json: the owner is an existing account, saved and re-read; revoking it never clears the designation', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ao-owner-'));
  try {
    const { a, sky } = await accountsWith(dir);
    assert.equal(a.ownerAccountId, undefined);
    assert.deepEqual(a.owner, { kind: 'none' });
    assert.equal(a.setOwner('no-such-account'), undefined);
    assert.deepEqual(a.owner, { kind: 'none' });
    a.setOwner(sky.id);
    assert.deepEqual(a.owner, { kind: 'named', id: sky.id });
    assert.equal(a.state(new Set()).ownerAccountId, sky.id);
    assert.deepEqual(new Accounts(dir).owner, { kind: 'named', id: sky.id }, 'saved and read back');
    a.revoke(sky.id);
    // The designation stays, and fails closed: nobody inherits it, and it never quietly becomes "none".
    assert.equal(a.ownerAccountId, sky.id);
    assert.deepEqual(a.owner, { kind: 'missing', id: sky.id });
    assert.deepEqual(new Accounts(dir).owner, { kind: 'missing', id: sky.id });
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'accounts.json'), 'utf8')).ownerAccountId, sky.id, 'still in the file');
    // The revoked account itself can't sign in or be found.
    assert.equal(a.get(sky.id), undefined);
    assert.equal(await a.check('Sky', 'long-enough-password'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("network revocation: another admin revoking the owner over the socket leaves ownerAccountId as it was, and pause is refused", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ao-owner-net-'));
  try {
    const { a, sky, ada } = await accountsWith(dir);
    a.setOwner(sky.id);
    const { accountsHandlers } = await import('../src/server/ws/handlers/accounts.js');
    const warnings: string[] = [];
    // The real handler, on a stand-in office: Ada (an admin) revokes Sky's account, as the network can.
    const ctx = {
      accounts: a,
      meOf: (id: string | undefined) => ({ admin: !id || a.get(id)?.role === 'admin' }),
      warn: (_c: unknown, m: string) => warnings.push(m),
      toastAll: () => {},
      accountsChanged: () => {},
      signins: { forget: () => {} },
      accountLimits: new Map(),
    };
    const log = console.log;
    console.log = () => {};
    try {
      for (const by of [ada.id, undefined]) { // an admin account, then a shared-password guest (an admin too)
        const c = { accountId: by, peer: { name: by ? 'Ada' : 'Guest' } };
        (accountsHandlers['accounts.revoke'] as (ctx: unknown, c: unknown, msg: unknown) => void)(ctx, c, { t: 'accounts.revoke', accountId: sky.id });
      }
    } finally {
      console.log = log;
    }
    assert.equal(a.get(sky.id), undefined, 'the account itself is gone');
    assert.equal(a.ownerAccountId, sky.id, 'the designation is unchanged');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'accounts.json'), 'utf8')).ownerAccountId, sky.id);
    assert.deepEqual(a.owner, { kind: 'missing', id: sky.id });
    // Through the route: pause, resume and every owner command now fail closed, for anyone.
    const o = office(undefined, { owner: a.owner });
    for (const type of ['worker.pause', 'worker.resume']) {
      for (const account of [ada.id, 'someone', null]) {
        const r = await call(o.ctx, { type, workerId: 'u1' }, { account });
        assert.deepEqual([r.status, r.json.code], [403, 'not-owner'], `${type} as ${account}`);
        assert.match(r.json.message, /owner's account was revoked/);
      }
    }
    for (const body of Object.values(VALID)) {
      const r = await call(o.ctx, body, { account: ada.id, desktop: true });
      assert.deepEqual([r.status, r.json.code], [403, 'not-owner'], body.type as string);
    }
    assert.deepEqual(o.pauses, [], 'nothing was paused');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terminal `owner none` keeps pause and resume closed for everyone (Sky's G(b)); naming a new owner makes them the owner's", async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'ao-owner-none-'));
  const dataDir = path.join(home, '.agent-office');
  const [log, err] = [console.log, console.error];
  console.log = () => {};
  console.error = () => {};
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dataDir);
    const { a, sky, ada } = await accountsWith(dataDir);
    a.setOwner(sky.id);
    a.revoke(sky.id);
    assert.equal(new Accounts(dataDir).owner.kind, 'missing');
    assert.equal(accountsCommand(['owner', 'none', '-d', home], {}), 0);
    const cleared = new Accounts(dataDir).owner;
    assert.deepEqual(cleared, { kind: 'none' });
    const none = office(undefined, { owner: cleared });
    for (const [type, account] of [['worker.pause', 'someone'], ['worker.resume', null], ['worker.pause', ada.id]] as const) {
      const r = await call(none.ctx, { type, workerId: 'u1' }, { account });
      assert.deepEqual([r.status, r.json.code], [403, 'not-owner'], `${type} as ${account}`);
    }
    assert.deepEqual(none.pauses, [], 'nobody paused anything');
    // Owner commands stay refused with no owner.
    assert.equal((await call(none.ctx, VALID['approval.hold'], { account: ada.id })).json.code, 'not-owner');
    // A new owner, named at the terminal.
    assert.equal(accountsCommand(['owner', 'Ada', '-d', home], {}), 0);
    const named = new Accounts(dataDir).owner;
    assert.deepEqual(named, { kind: 'named', id: ada.id });
    const closed = office(undefined, { owner: named });
    assert.equal((await call(closed.ctx, { type: 'worker.pause', workerId: 'u1' }, { account: 'someone' })).json.code, 'not-owner');
    assert.equal((await call(closed.ctx, { type: 'worker.pause', workerId: 'u1' }, { account: ada.id })).json.ok, true);
  } finally {
    [console.log, console.error] = [log, err];
    rmSync(home, { recursive: true, force: true });
  }
});

test('`agent-office accounts owner` names, shows and clears the owner, on this machine only', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'ao-owner-cli-'));
  const dataDir = path.join(home, '.agent-office');
  const out: string[] = [];
  const [log, err] = [console.log, console.error];
  console.log = (...m: unknown[]) => { out.push(m.join(' ')); };
  console.error = (...m: unknown[]) => { out.push(m.join(' ')); };
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dataDir);
    const a = new Accounts(dataDir);
    const sky = await a.join(a.invite('the terminal', 'admin', 'Sky').token as string, '', 'long-enough-password');
    assert.ok(typeof sky !== 'string');
    assert.equal(accountsCommand(['owner', 'Nobody', '-d', home], {}), 1);
    assert.equal(accountsCommand(['owner', 'Sky', '-d', home], {}), 0);
    assert.equal(new Accounts(dataDir).ownerAccountId, sky.id);
    assert.equal(accountsCommand(['owner', '-d', home], {}), 0);
    assert.ok(out.some((l) => l === 'Owner: Sky'));
    // The terminal says plainly when the named owner's account is gone.
    new Accounts(dataDir).revoke(sky.id);
    assert.equal(accountsCommand(['owner', '-d', home], {}), 0);
    assert.ok(out.some((l) => /^Owner: MISSING: the owner's account .* was revoked/.test(l)), out.join(' | '));
    assert.equal(accountsCommand(['owner', 'none', '-d', home], {}), 0);
    assert.equal(new Accounts(dataDir).ownerAccountId, undefined);
  } finally {
    [console.log, console.error] = [log, err];
    rmSync(home, { recursive: true, force: true });
  }
});

test('nothing over the network sets or clears the owner: no socket message or route mentions it, and revoke keeps it', () => {
  const read = (p: string) => readFileSync(path.join(import.meta.dirname, '..', ...p.split('/')), 'utf8');
  assert.doesNotMatch(read('src/server/ws/handlers/accounts.ts'), /setOwner|ownerAccountId/);
  const revoke = read('src/server/accounts.ts').match(/ {2}revoke\(id: string\)[\s\S]*?\n {2}\}/)?.[0] ?? '';
  assert.ok(revoke.length > 0, 'found Accounts.revoke');
  assert.doesNotMatch(revoke.replace(/^\s*\/\/.*$/gm, ''), /ownerAccountId/, 'revoke never touches the owner designation');
  assert.doesNotMatch(read('src/shared/protocol/accounts.ts').match(/export type AccountsClientMsg[\s\S]*?;\n\n/)?.[0] ?? '', /owner/i);
  assert.doesNotMatch(read('src/server/http/routes/icathos.ts'), /setOwner/);
});
