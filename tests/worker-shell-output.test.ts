// Decision J (a) (fuzyb/ai-operations-hq#26 7340653569): a shell's output and control stay the named owner's.
// 1. A shell's screen is never sent to the floor (flushScreens, fullScreens).
// 2. The search leaves shells out unless the asker may use them (/api/search, WorkerManager.search).
// 3. Sending a shell home is the owner's.
// 4. Rebuilding a shell is the owner's, checked right before each rebuild.
// 5. A prompt's Enter, sent a moment after the paste, asks again; refused, the pasted line is cleared.
// Stand-ins for the office around real headless terminals: no process, network or real worker.

import test from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { OwnerState } from '../src/server/accounts.js';
import { searchRoutes } from '../src/server/http/routes/search.js';
import { SHELL_NO_OWNER, SHELL_NOT_OWNER, SHELL_OWNER_MISSING } from '../src/server/office/shell-access.js';
import { WorkerManager } from '../src/server/workers/manager.js';
import { flushScreens, fullScreens, newTerm, type HeadlessTerminal } from '../src/server/workers/terminal.js';
import { workerHandlers } from '../src/server/ws/handlers/workers.js';

const OWNER = 'owner-acct';
const named: OwnerState = { kind: 'named', id: OWNER };
const none: OwnerState = { kind: 'none' };
const missing: OwnerState = { kind: 'missing', id: OWNER };
const other: OwnerState = { kind: 'named', id: 'someone-else' };

/** A worker record with a real headless terminal showing `text`. */
async function termWorker(id: string, kind: 'shell' | 'agent', text: string) {
  const w = { info: { id, kind, cols: 40, rows: 6, name: id }, keyframeAt: Date.now(), lastLines: [] as string[], screenDirty: false } as unknown as {
    info: { id: string; kind: string }; term?: HeadlessTerminal; screenDirty: boolean;
  };
  const term = newTerm(w as never, { title() {} });
  w.term = term;
  await new Promise<void>((r) => term.write(text, () => r()));
  w.screenDirty = true;
  return w;
}

// ── 1. Screens ───────────────────────────────────────────────────────────────────

test("1. a shell's screen is never sent to the floor: fullScreens and flushScreens skip it; agents as before", async () => {
  const shell = await termWorker('sh', 'shell', 'secret-in-a-shell');
  const agent = await termWorker('ag', 'agent', 'agent at work');
  assert.deepEqual(fullScreens([shell, agent] as never).map((s) => s.workerId), ['ag']);
  const sent: string[] = [];
  const checked: string[] = [];
  flushScreens([shell, agent] as never, { screen: (id: string) => void sent.push(id) } as never, (w) => void checked.push((w as unknown as { info: { id: string } }).info.id));
  assert.deepEqual(sent, ['ag'], 'only the agent\'s screen went out');
  assert.deepEqual(checked, ['sh', 'ag'], 'the shell is still looked at (blocked-state checks), just not sent');
  assert.equal(shell.screenDirty, false, 'its dirty flag is cleared, so it does not pile up');
});

// ── 2. Search ────────────────────────────────────────────────────────────────────

test('2. WorkerManager.search leaves shells out unless asked for them', async () => {
  const shell = await termWorker('sh', 'shell', 'needle in the shell');
  const agent = await termWorker('ag', 'agent', 'needle in the agent');
  const fake = { workers: new Map([['sh', shell], ['ag', agent]]) };
  const ids = (shells?: boolean) => WorkerManager.prototype.search.call(fake as never, 'needle', 25, shells).hits.map((h) => h.workerId);
  assert.deepEqual(ids(), ['ag'], 'by default, no shell');
  assert.deepEqual(ids(false), ['ag']);
  assert.deepEqual(ids(true).sort(), ['ag', 'sh']);
});

async function searchAs(owner: OwnerState, accountId: string | undefined) {
  const asked: (boolean | undefined)[] = [];
  const floor = { workers: { search: (_n: string, _p: number, shells?: boolean) => (asked.push(shells), { hits: [], more: false }) } };
  const ctx = { accounts: { owner }, chat: { search: () => ({ hits: [], more: false }) }, floors: new Map([['f1', floor]]) };
  const out = { status: 0 };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: () => {} } as unknown as http.ServerResponse;
  await searchRoutes.search.handle(ctx as never, { res, url: new URL('http://x/api/search?q=needle&floor=f1'), session: accountId ? { account: { id: accountId } } : {} } as never);
  return { status: out.status, shells: asked[0] };
}

test("2. /api/search asks for shells' lines only for the named owner's own session", async () => {
  assert.deepEqual(await searchAs(named, OWNER), { status: 200, shells: true });
  for (const [owner, who] of [[named, 'someone'], [named, undefined], [none, OWNER], [missing, OWNER], [other, OWNER]] as const) {
    assert.deepEqual(await searchAs(owner, who), { status: 200, shells: false }, `${owner.kind} / ${who}`);
  }
});

// ── 3, 4, 5: the handlers ────────────────────────────────────────────────────────

type Handler = (ctx: unknown, c: unknown, msg: unknown) => void;
const h = (name: keyof typeof workerHandlers) => workerHandlers[name] as unknown as Handler;

function office(owner: OwnerState) {
  const calls: string[] = [];
  const warnings: string[] = [];
  const workers = new Map([
    ['sh', { id: 'sh', kind: 'shell', name: 'Shell', lost: true }],
    ['sh2', { id: 'sh2', kind: 'shell', name: 'Shell 2', lost: true }],
    ['ag', { id: 'ag', kind: 'agent', name: 'Agent', lost: true }],
  ]);
  let rebuildGate: Promise<void> = Promise.resolve();
  let promptStillMay: (() => boolean) | undefined;
  const floor = {
    id: 'f1',
    sendHome: (id: string) => (calls.push(`home:${id}`), Promise.resolve({})),
    workers: {
      get: (id: string) => workers.get(id),
      list: () => [...workers.values()],
      rebuild: async (id: string) => { calls.push(`rebuild:${id}`); await rebuildGate; return { rebuilt: true }; },
      prompt: (id: string, _t: string, _by?: string, stillMay?: () => boolean) => { calls.push(`prompt:${id}`); promptStillMay = stillMay; return undefined; },
    },
  };
  const ctx = {
    accounts: { owner },
    workerFloor: (id: string) => (workers.has(id) ? floor : undefined),
    warn: (_c: unknown, m?: string) => void (m && warnings.push(m)),
    toastFloor: () => {},
    sendTo: () => {},
    takeIssue: () => {},
  };
  return {
    ctx, calls, warnings,
    setOwner: (o: OwnerState) => void (ctx.accounts.owner = o),
    holdRebuilds: () => { let release!: () => void; rebuildGate = new Promise((r) => (release = r)); return release; },
    stillMay: () => promptStillMay,
  };
}
const client = (accountId: string | undefined) => ({ id: 'c1', accountId, peer: { name: 'P' }, attached: new Set<string>() });

test('3. sending a shell home is the named owner\'s; agents as before', () => {
  for (const [owner, who, why] of [[named, 'someone', SHELL_NOT_OWNER], [named, undefined, SHELL_NOT_OWNER], [none, OWNER, SHELL_NO_OWNER], [missing, OWNER, SHELL_OWNER_MISSING]] as const) {
    const o = office(owner);
    h('worker.kill')(o.ctx, client(who), { t: 'worker.kill', workerId: 'sh' });
    assert.deepEqual([o.calls, o.warnings], [[], [why]], `${owner.kind} / ${who}`);
    h('worker.kill')(o.ctx, client(who), { t: 'worker.kill', workerId: 'ag' });
    assert.deepEqual(o.calls, ['home:ag'], 'an agent still goes home');
  }
  const o = office(named);
  h('worker.kill')(o.ctx, client(OWNER), { t: 'worker.kill', workerId: 'sh' });
  assert.deepEqual(o.calls, ['home:sh']);
});

test('4. rebuilding a shell is the named owner\'s, checked right before each rebuild (also after the awaits of `all`)', async () => {
  const settle = () => new Promise((r) => setTimeout(r, 10));
  for (const [owner, who, why] of [[named, 'someone', SHELL_NOT_OWNER], [none, OWNER, SHELL_NO_OWNER], [missing, OWNER, SHELL_OWNER_MISSING]] as const) {
    const o = office(owner);
    h('worker.rebuild')(o.ctx, client(who), { t: 'worker.rebuild', workerId: 'sh' });
    await settle();
    assert.deepEqual([o.calls, o.warnings], [[], [why]], `${owner.kind} / ${who}`);
    // `all` from an agent: the agent is rebuilt, the lost shells are skipped quietly.
    h('worker.rebuild')(o.ctx, client(who), { t: 'worker.rebuild', workerId: 'ag', all: true });
    await settle();
    assert.deepEqual(o.calls, ['rebuild:ag']);
  }
  // The owner rebuilds a shell.
  const ok = office(named);
  h('worker.rebuild')(ok.ctx, client(OWNER), { t: 'worker.rebuild', workerId: 'sh' });
  await settle();
  assert.deepEqual(ok.calls, ['rebuild:sh']);
  // Ownership changes while the first rebuild of `all` is still running: the next shell is not rebuilt.
  const o = office(named);
  const release = o.holdRebuilds();
  h('worker.rebuild')(o.ctx, client(OWNER), { t: 'worker.rebuild', workerId: 'sh', all: true });
  await settle();
  assert.deepEqual(o.calls, ['rebuild:sh'], 'the first one started while the owner');
  o.setOwner(none);
  release();
  await settle();
  assert.deepEqual(o.calls, ['rebuild:sh', 'rebuild:ag'], 'sh2 was skipped after ownership changed; the agent still went');
});

test("5. the prompt handler hands the manager a re-check that follows ownership", () => {
  const o = office(named);
  h('worker.prompt')(o.ctx, client(OWNER), { t: 'worker.prompt', workerId: 'sh', prompt: 'ls' });
  assert.deepEqual(o.calls, ['prompt:sh']);
  const stillMay = o.stillMay();
  assert.ok(stillMay, 'a re-check was handed over');
  assert.equal(stillMay!(), true);
  o.setOwner(none);
  assert.equal(stillMay!(), false, 'after ownership changed, the re-check says no');
});

/** WorkerManager.prompt on a stand-in shell with a recording pty: what it typed, and when. */
function promptRig() {
  const writes: string[] = [];
  const w = { info: { id: 'sh', kind: 'shell', name: 'Shell' }, pty: { write: (d: string) => void writes.push(d) } };
  const fake = { workers: new Map([['sh', w]]), tasks: { notePrompt() {} }, emitUpdate() {} };
  return { writes, run: (stillMay?: () => boolean) => WorkerManager.prototype.prompt.call(fake as never, 'sh', 'rm -rf /tmp/x', 'P', stillMay) };
}

test('5. the Enter 120 ms after the paste asks again: ownership lost in the gap clears the line (Ctrl-U) and runs nothing', async () => {
  const wait = () => new Promise((r) => setTimeout(r, 200));
  // Ownership changes inside the gap.
  let may = true;
  const lost = promptRig();
  assert.equal(lost.run(() => may), undefined);
  assert.deepEqual(lost.writes, ['\x1b[200~rm -rf /tmp/x\x1b[201~'], 'only the paste so far');
  may = false;
  await wait();
  assert.deepEqual(lost.writes, ['\x1b[200~rm -rf /tmp/x\x1b[201~', '\x15'], 'cleared, never submitted');
  assert.ok(!lost.writes.includes('\r'));
  // Still allowed at the Enter: it is submitted.
  const kept = promptRig();
  kept.run(() => true);
  await wait();
  assert.deepEqual(kept.writes.slice(1), ['\r']);
  // Callers that hand no re-check (agents, meetings, the office's own deliveries) submit as before.
  const plain = promptRig();
  plain.run();
  await wait();
  assert.deepEqual(plain.writes.slice(1), ['\r']);
});
