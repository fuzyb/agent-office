// S4-M3: who reaches the owner's merge. The owner route (http/routes/icathos.ts) hands approval.merge to the
// floor's owner merge only after fuzyb/agent-office#63's checks pass, and passes a re-check built from the SAME
// rule (ownerGate, fromDesktop). A stand-in service records each call; nothing merges, and nothing reaches GitHub.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { OwnerState } from '../src/server/accounts.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type CommandFloor, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import { mergeAnswerCode, ownerGate } from '../src/server/http/routes/icathos-owner.js';
import type { OwnerMergeRequest } from '../src/server/merge/owner.js';
import type { OwnerMergeResult } from '../src/shared/protocol/merge.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-owner-route-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const OWNER = 'acct-sky';
const SHA = 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4';
const MERGED: OwnerMergeResult = { ok: true, mergeCommit: 'c'.repeat(40), tree: 'verified', message: 'Merged PR 42.' };

function floorFor(id: string, repo: string, calls: OwnerMergeRequest[], answer: () => OwnerMergeResult = () => MERGED): CommandFloor {
  const w = { id: `${id}-u`, kind: 'agent', name: 'U', status: 'idle' } as WorkerInfo;
  return { id, def: { repo }, workers: { get: () => w, list: () => [w], prompt: () => undefined }, ownerMerge: { merge: async (r) => (calls.push(r), answer()) } };
}

/** A stand-in office; `who.owner` can be changed by a test, as the terminal would. */
function office(o: { owner?: OwnerState; floors?: CommandFloor[]; answer?: () => OwnerMergeResult; proof?: IcathosCtx['desktopProof'] } = {}) {
  const calls: OwnerMergeRequest[] = [];
  const floors = o.floors ?? [floorFor('f1', 'fuzyb/agent-office', calls, o.answer)];
  const who = { owner: o.owner ?? ({ kind: 'named', id: OWNER } as OwnerState) };
  const ctx: IcathosCtx = {
    cfg: { trustProxy: false } as IcathosCtx['cfg'],
    accounts: { get owner() { return who.owner; } },
    desktopProof: o.proof ?? PROOF,
    workerFloor: () => undefined,
    floors: new Map(floors.map((f) => [f.id, f])),
  };
  return { ctx, calls, who };
}

let n = 0;
async function call(ctx: IcathosCtx, body: unknown, over: { account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN, host: 'office.test:4800', 'content-type': 'application/json', 'x-icathos': '1', ...(over.desktop === false ? {} : { [DESKTOP_PROOF_HEADER]: KEY }), ...over.headers };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers, socket: { remoteAddress: over.remote ?? '127.0.0.1' } }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const id = over.account === null ? undefined : over.account ?? OWNER;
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

test("the owner, on the desktop with this run's proof, reaches the floor's owner merge, as the session's account", async () => {
  const o = office();
  const r = await call(o.ctx, merge({ repo: 'FUZYB/Agent-Office' }));
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.json, seq: typeof r.json.seq }, { ok: true, seq: 'number', mergeCommit: 'c'.repeat(40), tree: 'verified', message: 'Merged PR 42.' });
  assert.equal(o.calls.length, 1);
  const c = o.calls[0];
  assert.deepEqual([c.repo, c.pr, c.headSha, c.confirm, c.ownerOnlyConfirm, c.by, c.source], ['FUZYB/Agent-Office', 42, SHA, '42', null, { id: OWNER, name: 'Sky' }, 'icathos-desktop']);
  // A name can't be passed in the body: the shape is exact, so it's refused before anything runs.
  const named = await call(o.ctx, merge({ by: 'Someone else' }));
  assert.equal(named.status, 400);
  assert.equal(o.calls.length, 1);
});

test('nobody else reaches it: guests, other accounts, no owner, a missing owner, no or wrong or old proof, a proxy, a remote peer, a bad shape, a mismatch', async () => {
  const restartDir = mkdtempSync(path.join(tmpdir(), 'ao-owner-route-restart-'));
  try {
    const old = createDesktopProof(restartDir);
    const oldKey = readFileSync(old.file, 'utf8');
    const current = createDesktopProof(restartDir);
    const cases: [string, ReturnType<typeof office>, Parameters<typeof call>[2], unknown, number, string][] = [
      ['a shared-password guest', office(), { account: null }, merge(), 403, 'not-owner'],
      ['another account', office(), { account: 'acct-other' }, merge(), 403, 'not-owner'],
      ['no owner named', office({ owner: { kind: 'none' } }), {}, merge(), 403, 'not-owner'],
      ['a missing owner', office({ owner: { kind: 'missing', id: OWNER } }), {}, merge(), 403, 'not-owner'],
      ['no proof', office(), { desktop: false }, merge(), 403, 'desktop-only'],
      ['a wrong proof', office(), { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: 'nope' } }, merge(), 403, 'desktop-only'],
      ["last run's proof", office({ proof: current }), { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: oldKey } }, merge(), 403, 'desktop-only'],
      ['a proxy header', office(), { headers: { 'x-forwarded-for': '203.0.113.9' } }, merge(), 403, 'desktop-only'],
      ['a remote peer', office(), { remote: '192.168.1.20' }, merge(), 403, 'desktop-only'],
      ['a bad shape', office(), {}, merge({ method: 'merge' }), 400, ''],
      ['a confirmation mismatch', office(), {}, merge({ confirm: '#42' }), 200, 'confirm-mismatch'],
    ];
    for (const [why, o, over, body, status, code] of cases) {
      const r = await call(o.ctx, body, over);
      assert.equal(r.status, status, why);
      if (code) assert.equal(r.json.code, code, why);
      assert.equal(o.calls.length, 0, `${why}: the owner merge is never called`);
    }
  } finally {
    rmSync(restartDir, { recursive: true, force: true });
  }
});

test('a repository on no floor is unknown; on two floors it is refused, and neither floor is called', async () => {
  const none = office();
  const r = await call(none.ctx, merge({ repo: 'someone/else' }));
  assert.deepEqual([r.status, r.json.code], [200, 'unknown-approval']);
  assert.equal(none.calls.length, 0);
  const a: OwnerMergeRequest[] = [];
  const b: OwnerMergeRequest[] = [];
  const two = office({ floors: [floorFor('f1', 'fuzyb/agent-office', a), floorFor('f2', 'fuzyb/agent-office', b)] });
  const r2 = await call(two.ctx, merge());
  assert.deepEqual([r2.status, r2.json.code], [200, 'refused']);
  assert.match(r2.json.message, /more than one floor/);
  assert.deepEqual([a.length, b.length], [0, 0]);
});

test("the re-check is the route's shared rule: changed, cleared or revoked at the terminal, it answers what ownerGate answers", async () => {
  const o = office();
  await call(o.ctx, merge());
  const { recheck } = o.calls[0];
  assert.equal(recheck(), null, 'still the owner, on the desktop');
  for (const owner of [{ kind: 'named', id: 'acct-other' }, { kind: 'none' }, { kind: 'missing', id: OWNER }] as OwnerState[]) {
    o.who.owner = owner;
    assert.deepEqual(recheck(), ownerGate('approval.merge', owner, OWNER, true), JSON.stringify(owner));
    assert.equal(recheck()?.code, 'not-owner');
  }
  o.who.owner = { kind: 'named', id: OWNER };
  assert.equal(recheck(), null, 'named again');
  // Built from the route's own functions, not a copy.
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'http', 'routes', 'icathos.ts'), 'utf8');
  assert.match(src, /import \{[^}]*\bfromDesktop\b[^}]*\bownerGate\b[^}]*\} from '\.\/icathos-owner\.js'/);
  assert.match(src, /const recheck = \(\) => ownerGate\('approval\.merge', ctx\.accounts\.owner, accountId, fromDesktop\(req, ctx\.cfg\.trustProxy, ctx\.desktopProof\)\);/);
});

test("the service's answers in the contract's words: refusals named there are kept, every other one is refused; owner and desktop are 403", async () => {
  const cases: [string, number, string][] = [['not-owner', 403, 'not-owner'], ['desktop-only', 403, 'desktop-only'], ['stopped', 200, 'stopped'], ['busy', 200, 'busy'], ['behind', 200, 'behind'], ['head-moved', 200, 'head-moved'], ['not-ready', 200, 'not-ready'], ['owner-only-confirm', 200, 'owner-only-confirm'], ['no-review', 200, 'refused'], ['not-enforced', 200, 'refused'], ['void', 200, 'refused'], ['github-refused', 200, 'refused'], ['audit-failed', 200, 'refused']];
  for (const [code, status, answered] of cases) {
    const o = office({ answer: () => ({ ok: false, code, message: `said: ${code}` }) as OwnerMergeResult });
    const r = await call(o.ctx, merge());
    assert.deepEqual([r.status, r.json.code, r.json.message], [status, answered, `said: ${code}`], code);
    assert.equal(mergeAnswerCode(code), answered);
  }
});

test('nothing else reaches the owner merge: only the route and the floor name it; no socket handler, worker hook or MCP tool', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
  const naming = walk(src).filter((f) => /ownerMerge|OwnerMergeService/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(src, f).replace(/\\/g, '/')).sort();
  assert.deepEqual(naming, ['server/floor.ts', 'server/http/routes/icathos.ts', 'server/merge/owner.ts']);
  for (const f of [...walk(path.join(src, 'server', 'ws')), ...walk(path.join(src, 'server', 'hooks')), path.join(import.meta.dirname, '..', 'bin', 'office-workers.js')]) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /ownerMerge|OwnerMergeService|approval\.merge/, f);
  }
});
