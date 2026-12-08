// worker.send-home on POST /api/icathos/command (terminals and hiring, PR-B; Sky's D4: the worktree and branch are always
// kept): the named owner, from the Icathos desktop app, sends a worker home. The real route and executor over a stand-in
// office: nothing is ended and nothing is deleted. Every refusal is checked to send nobody home.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import { sendHomeFromIcathos, workerControl, type WorkersFloor, type WorkersOffice } from '../src/server/icathos-workers.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import type { OwnerState } from '../src/server/accounts.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-home-proof-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const HOST = 'office.test:4800';
const OWNER = 'owner-acct';

function info(id: string, p: Partial<WorkerInfo> = {}): WorkerInfo {
  return { id, kind: 'agent', name: id.toUpperCase(), status: 'idle', ...p } as WorkerInfo;
}

function office(opts: { owner?: OwnerState; outcome?: Promise<{ note?: string; error?: string }> } = {}) {
  const state = { owner: opts.owner ?? ({ kind: 'named', id: OWNER } as OwnerState) };
  const workers = new Map<string, WorkerInfo>([['a1', info('a1')], ['busy', info('busy', { status: 'working' })], ['sh', info('sh', { kind: 'shell' })]]);
  const home: { id: string; cleanup: unknown }[] = [];
  const toasts: { text: string; level?: string }[] = [];
  const floor: WorkersFloor = {
    id: 'icathos',
    project: { agentProviders: ['claude'], branch: 'main' },
    plan: { wing: 0 },
    workers: { get: (id) => workers.get(id), deskOccupied: () => false, officeDefault: { provider: 'claude' }, fetchBase: () => undefined, spawn: () => 'never here' },
    sendHome: (id, cleanup) => { home.push({ id, cleanup }); return opts.outcome ?? Promise.resolve({}); },
  };
  const workersOffice: WorkersOffice = {
    floors: new Map([[floor.id, floor]]),
    workerFloor: (id) => (workers.has(id) ? floor : undefined),
    accounts: { get owner() { return state.owner; } },
    signins: { claudeReady: () => true, look: async () => {}, why: () => '' },
    toastFloor: (_f, text, level) => void toasts.push({ text, level }),
  };
  const ctx: IcathosCtx = {
    cfg: { trustProxy: false } as IcathosCtx['cfg'],
    accounts: { get owner() { return state.owner; } },
    desktopProof: PROOF,
    workerFloor: () => undefined,
    floors: new Map(),
  };
  return { ctx, control: workerControl(workersOffice), workersOffice, state, home, toasts };
}

let seq = 0;
interface Over { account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string | undefined> }
async function sendHome(o: ReturnType<typeof office>, body: Record<string, unknown>, over: Over = {}) {
  const headers: Record<string, string | undefined> = {
    origin: ORIGIN, host: HOST, 'content-type': 'application/json', 'x-icathos': '1',
    ...(over.desktop === false ? {} : { [DESKTOP_PROOF_HEADER]: KEY }), ...over.headers,
  };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ type: 'worker.send-home', ...body }))]), { method: 'POST', headers, socket: { remoteAddress: over.remote ?? '127.0.0.1' } }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const id = over.account === null ? undefined : over.account ?? OWNER;
  const session = id ? { account: { id, name: id === OWNER ? 'Sky' : 'Someone' } } : {};
  const at = Date.now() + ++seq * 61_000;
  await handleIcathosCommand(o.ctx, { req, res, url: new URL(`http://x${ICATHOS_COMMAND_PATH}`), path: ICATHOS_COMMAND_PATH, session } as never, () => at, o.control);
  return { status: out.status, json: out.text ? JSON.parse(out.text) : undefined };
}

test('the owner, from the desktop app: the worker goes home and its worktree and branch are kept', async (t) => {
  t.mock.method(console, 'log', () => {});
  const o = office({ outcome: Promise.resolve({ note: 'A1 left its branch office/a1 as it was' }) });
  const r = await sendHome(o, { workerId: 'a1' });
  assert.deepEqual(r, { status: 200, json: { ok: true, delivered: ['a1'], refused: [] } });
  assert.deepEqual(o.home, [{ id: 'a1', cleanup: 'keep' }]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(o.toasts.map((x) => x.text), ['Sky sent A1 home from Icathos (its worktree and branch are kept)', 'A1 left its branch office/a1 as it was']);
  // Mid-turn too: the card warned that its turn stops; the office sends it home as the classic office does.
  assert.equal((await sendHome(o, { workerId: 'busy' })).json.ok, true);
  assert.deepEqual(o.home.map((h) => h.cleanup), ['keep', 'keep']);
});

test('nothing about the worktree can be asked for: any cleanup field is refused before anything happens (D4)', async (t) => {
  t.mock.method(console, 'log', () => {});
  const o = office();
  for (const cleanup of ['all', 'worktree', 'keep', 'auto']) {
    const r = await sendHome(o, { workerId: 'a1', cleanup });
    assert.equal(r.status, 400, cleanup);
  }
  for (const body of [{}, { workerId: '' }, { workerId: '../a1' }, { workerId: 'a1', merged: true }]) assert.equal((await sendHome(o, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(o.home, []);
});

test('no owner, a revoked owner, the shared password and other accounts send nobody home', async (t) => {
  t.mock.method(console, 'log', () => {});
  for (const [owner, account] of [[{ kind: 'none' }, OWNER], [{ kind: 'missing', id: OWNER }, OWNER], [{ kind: 'named', id: OWNER }, null], [{ kind: 'named', id: OWNER }, 'someone']] as [OwnerState, string | null][]) {
    for (const workerId of ['a1', 'sh']) {
      const o = office({ owner });
      const r = await sendHome(o, { workerId }, { account });
      assert.deepEqual([r.status, r.json.code], [403, 'not-owner'], `${owner.kind} as ${account}: ${workerId}`);
      assert.deepEqual(o.home, []);
    }
  }
});

test('the desktop app only: a browser, a wrong proof, another machine or a proxy sends nobody home', async (t) => {
  t.mock.method(console, 'log', () => {});
  for (const over of [{ desktop: false }, { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: 'nope' } }, { remote: '100.64.0.7' }, { headers: { 'x-real-ip': '203.0.113.9' } }] as Over[]) {
    const o = office();
    const r = await sendHome(o, { workerId: 'a1' }, over);
    assert.deepEqual([r.status, r.json.code], [403, 'desktop-only'], JSON.stringify(over));
    assert.deepEqual(o.home, []);
  }
});

test('an unknown worker is said so; a shell is sent home by the owner, and asks the shell rule at the effect', async (t) => {
  t.mock.method(console, 'log', () => {});
  const o = office();
  const r = await sendHome(o, { workerId: 'ghost' });
  assert.deepEqual([r.json.ok, r.json.code], [false, 'unknown-worker']);
  assert.equal((await sendHome(o, { workerId: 'sh' })).json.ok, true);
  assert.deepEqual(o.home, [{ id: 'sh', cleanup: 'keep' }]);
  // The executor on its own: with no owner named by the time it runs, the shell rule refuses it there too.
  const later = office();
  later.state.owner = { kind: 'none' };
  const no = sendHomeFromIcathos(later.workersOffice, { type: 'worker.send-home', workerId: 'sh' }, { id: OWNER, name: 'Sky' });
  assert.deepEqual([no.ok, (no as { code: string }).code], [false, 'not-owner']);
  assert.deepEqual(later.home, []);
});

test("a send home that fails later is told to the floor as a warning, and never throws", async (t) => {
  t.mock.method(console, 'log', () => {});
  const o = office({ outcome: Promise.resolve({ error: "Couldn't remove the worker's terminal" }) });
  assert.equal((await sendHome(o, { workerId: 'a1' })).json.ok, true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(o.toasts.at(-1), { text: "Couldn't remove the worker's terminal", level: 'warn' });
  const rejected = office({ outcome: Promise.reject(new Error('boom')) });
  assert.equal((await sendHome(rejected, { workerId: 'a1' })).json.ok, true);
  await new Promise((r) => setImmediate(r));
});
