// S4-M4, Sky's decision H(b) with option (i) (fuzyb/ai-operations-hq#26 7338967549): shell workers are the
// named owner's alone, and nobody's while no owner is named or the named owner's account is gone. Every
// shell path is checked on a stand-in office (no real terminal, process or network): opening one,
// attaching, typing, resizing, prompting, waking, and dropping a file; the sweep that detaches whoever may
// no longer use one; the terminal resync; and the owner setter refusing inside an office-opened terminal.
// Agent workers are unaffected, and that is checked too.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Accounts, accountsCommand, inOfficeShell, OFFICE_WORKER_ENV, type OwnerState } from '../src/server/accounts.js';
import { fileRoutes } from '../src/server/http/routes/files.js';
import { people } from '../src/server/office/people.js';
import { SHELL_NO_OWNER, SHELL_NOT_OWNER, SHELL_OWNER_MISSING, shellRefusal } from '../src/server/office/shell-access.js';
import { startTimers } from '../src/server/office/timers.js';
import { workerHandlers } from '../src/server/ws/handlers/workers.js';

const OWNER = 'owner-acct';
const named: OwnerState = { kind: 'named', id: OWNER };
const none: OwnerState = { kind: 'none' };
const missing: OwnerState = { kind: 'missing', id: OWNER };

type Call = [string, ...unknown[]];

/** A stand-in office: one floor with a shell worker `sh` and an agent worker `ag`; every effect is recorded. */
function office(owner: OwnerState) {
  const calls: Call[] = [];
  const warnings: string[] = [];
  const sent: { to: string; msg: { t: string; workerId?: string } }[] = [];
  const workersById = new Map([
    ['sh', { id: 'sh', kind: 'shell', name: 'Shell', status: 'idle', viewerIds: [] as string[] }],
    ['ag', { id: 'ag', kind: 'agent', name: 'Agent', status: 'idle', viewerIds: [] as string[] }],
  ]);
  const workers = {
    get: (id: string) => workersById.get(id),
    list: () => [...workersById.values()],
    attach: (id: string, clientId: string) => (calls.push(['attach', id, clientId]), { data: 'screen', cols: 80, rows: 24 }),
    detach: (id: string, clientId: string) => void calls.push(['detach', id, clientId]),
    write: (id: string, data: string) => void calls.push(['write', id, data]),
    resize: (id: string) => void calls.push(['resize', id]),
    prompt: (id: string, text: string) => (calls.push(['prompt', id, text]), undefined),
    resume: (id: string) => (calls.push(['resume', id]), undefined),
    spawn: (_desk: string, _by: string, _prompt: unknown, _wt: unknown, kind: string) => (calls.push(['spawn', kind]), { id: 'new', name: 'New', prompt: undefined }),
    drop: (id: string, name: string) => (calls.push(['drop', id, name]), `/drops/${name}`),
    detachAll: () => {},
    officeDefault: { provider: 'claude' },
  };
  const floor = { id: 'f1', def: { name: 'Floor' }, project: { agentProviders: ['claude'] }, workers };
  const clients = new Map<string, ReturnType<typeof client>>();
  const ctx = {
    cfg: { trustProxy: false, dataDir: path.join(tmpdir(), 'no-such-office') },
    accounts: { owner, get: () => undefined, sharedPassword: true, state: () => ({}) },
    clients,
    floors: new Map([['f1', floor]]),
    floorOf: () => floor,
    workerFloor: (id: string) => (workersById.has(id) ? floor : undefined),
    warn: (_c: unknown, m?: string) => void (m && warnings.push(m)),
    sendTo: (c: { id: string }, msg: { t: string; workerId?: string }) => void sent.push({ to: c.id, msg }),
    toastFloor: () => {},
    takeIssue: () => {},
    withSignIn: (_c: unknown, _w: unknown, fn: () => void) => fn(),
    withFreshBase: (_c: unknown, _f: unknown, fn: () => void) => fn(),
    claudeFor: () => undefined,
  };
  const p = people(ctx as never);
  Object.assign(ctx, p);
  return { ctx, calls, warnings, sent, clients, sweep: p.sweepShellViewers, setOwner: (o: OwnerState) => void (ctx.accounts.owner = o) };
}

function client(id: string, accountId: string | undefined) {
  return {
    id, accountId, admin: false, peer: { name: id }, attached: new Set<string>(), stale: new Set<string>(), typingAt: new Map<string, number>(),
    ws: { bufferedAmount: 0, readyState: 1 }, isAlive: true, out: false,
  };
}

type Handler = (ctx: unknown, c: unknown, msg: unknown) => void;
const h = (name: keyof typeof workerHandlers) => workerHandlers[name] as unknown as Handler;

/** Every shell path through the socket, as one person. */
function useShell(o: ReturnType<typeof office>, c: ReturnType<typeof client>) {
  h('worker.spawn')(o.ctx, c, { t: 'worker.spawn', deskId: 'd1', kind: 'shell' });
  h('worker.attach')(o.ctx, c, { t: 'worker.attach', workerId: 'sh' });
  c.attached.add('sh'); // as if attached before the rules changed: input must still be refused
  h('term.input')(o.ctx, c, { t: 'term.input', workerId: 'sh', data: 'agent-office accounts owner Me\r' });
  h('term.resize')(o.ctx, c, { t: 'term.resize', workerId: 'sh', cols: 100, rows: 30 });
  h('worker.prompt')(o.ctx, c, { t: 'worker.prompt', workerId: 'sh', prompt: 'agent-office accounts owner Me' });
  h('worker.resume')(o.ctx, c, { t: 'worker.resume', workerId: 'sh' });
}

// ── The rule ─────────────────────────────────────────────────────────────────────

test('shellRefusal: only the named owner\'s own session; nobody while none is named or the owner is missing', () => {
  assert.equal(shellRefusal(named, OWNER), null);
  assert.equal(shellRefusal(named, 'someone'), SHELL_NOT_OWNER);
  assert.equal(shellRefusal(named, undefined), SHELL_NOT_OWNER, 'a shared-password guest is not the owner');
  for (const who of [OWNER, 'someone', undefined]) {
    assert.equal(shellRefusal(none, who), SHELL_NO_OWNER, 'option (i): no owner named, no shells');
    assert.equal(shellRefusal(missing, who), SHELL_OWNER_MISSING);
  }
});

// ── Every socket path ────────────────────────────────────────────────────────────

test('a non-owner, a guest, and anyone while no owner is named or the owner is missing: refused on every shell path, nothing runs', () => {
  for (const [owner, accountId, why] of [
    [named, 'someone', SHELL_NOT_OWNER],
    [named, undefined, SHELL_NOT_OWNER],
    [none, OWNER, SHELL_NO_OWNER],
    [none, 'someone', SHELL_NO_OWNER],
    [missing, OWNER, SHELL_OWNER_MISSING],
  ] as const) {
    const o = office(owner);
    const c = client('c1', accountId);
    useShell(o, c);
    assert.deepEqual(o.calls, [], `nothing reached the shell (${owner.kind}, ${accountId})`);
    // spawn, attach, prompt and resume say why; input and resize are dropped silently.
    assert.deepEqual(o.warnings, [why, why, why, why], `${owner.kind}, ${accountId}`);
    assert.deepEqual(o.sent, [], 'no screen was sent');
  }
});

test('the named owner uses every shell path', () => {
  const o = office(named);
  const c = client('c1', OWNER);
  useShell(o, c);
  assert.deepEqual(o.calls.map((x) => x[0]), ['spawn', 'attach', 'write', 'resize', 'prompt', 'resume']);
  assert.deepEqual(o.sent.map((s) => s.msg.t), ['term.snapshot']);
  assert.deepEqual(o.warnings, []);
});

test('agent workers are not affected: anyone may attach, type, prompt and wake them, as before', () => {
  for (const owner of [named, none, missing]) {
    const o = office(owner);
    const c = client('c1', 'someone');
    h('worker.attach')(o.ctx, c, { t: 'worker.attach', workerId: 'ag' });
    h('term.input')(o.ctx, c, { t: 'term.input', workerId: 'ag', data: 'x' });
    h('worker.prompt')(o.ctx, c, { t: 'worker.prompt', workerId: 'ag', prompt: 'hi' });
    h('worker.resume')(o.ctx, c, { t: 'worker.resume', workerId: 'ag' });
    assert.deepEqual(o.calls.map((x) => x[0]), ['attach', 'write', 'prompt', 'resume'], owner.kind);
  }
});

// ── The one HTTP path ────────────────────────────────────────────────────────────

async function drop(o: ReturnType<typeof office>, workerId: string, accountId: string | undefined) {
  const req = Object.assign(Readable.from([Buffer.from('hello')]), {
    method: 'POST', headers: { origin: 'http://office.test', host: 'office.test', 'content-length': '5', 'content-type': 'text/plain' },
  }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const url = new URL(`http://office.test/api/term/drop?floor=f1&worker=${workerId}&name=note.txt`);
  await fileRoutes.termDrop.handle(o.ctx as never, { req, res, url, path: url.pathname, session: accountId ? { account: { id: accountId } } : {} } as never);
  return { status: out.status, json: JSON.parse(out.text) };
}

test('dropping a file into a shell (POST /api/term/drop): the named owner only; agents as before', async () => {
  for (const [owner, accountId, why] of [[named, 'someone', SHELL_NOT_OWNER], [named, undefined, SHELL_NOT_OWNER], [none, OWNER, SHELL_NO_OWNER], [missing, OWNER, SHELL_OWNER_MISSING]] as const) {
    const o = office(owner);
    assert.deepEqual(await drop(o, 'sh', accountId), { status: 403, json: { error: why } });
    assert.deepEqual(o.calls, []);
    assert.equal((await drop(o, 'ag', accountId)).status, 200, 'an agent still takes a dropped file');
  }
  const o = office(named);
  assert.deepEqual(await drop(o, 'sh', OWNER), { status: 200, json: { path: '/drops/note.txt' } });
});

// ── Checked again at the effect, after every wait ───────────────────────────────

test('a queued shell spawn re-checks when it would start: losing ownership during the wait starts nothing', () => {
  for (const [after, why] of [[none, SHELL_NO_OWNER], [missing, SHELL_OWNER_MISSING], [{ kind: 'named', id: 'someone-else' } as OwnerState, SHELL_NOT_OWNER]] as const) {
    for (const worktree of [false, true]) {
      const o = office(named);
      const queued: (() => void)[] = [];
      // The sign-in check and the fresh base both wait before they go on (gates.ts); hold them here.
      Object.assign(o.ctx, {
        withSignIn: (_c: unknown, _w: unknown, fn: () => void) => void queued.push(fn),
        withFreshBase: (_c: unknown, _f: unknown, fn: () => void) => void queued.push(fn),
      });
      const c = client('c1', OWNER);
      h('worker.spawn')(o.ctx, c, { t: 'worker.spawn', deskId: 'd1', kind: 'shell', worktree });
      assert.deepEqual(o.warnings, [], 'the owner passed the first check');
      o.setOwner(after); // ownership changes while it waits
      while (queued.length) queued.shift()!();
      assert.deepEqual(o.calls, [], `nothing was started (${after.kind}, worktree ${worktree})`);
      assert.deepEqual(o.warnings, [why]);
    }
  }
  // Nothing changed during the wait: it starts.
  const o = office(named);
  const queued: (() => void)[] = [];
  Object.assign(o.ctx, { withSignIn: (_c: unknown, _w: unknown, fn: () => void) => void queued.push(fn) });
  h('worker.spawn')(o.ctx, client('c1', OWNER), { t: 'worker.spawn', deskId: 'd1', kind: 'shell' });
  while (queued.length) queued.shift()!();
  assert.deepEqual(o.calls, [['spawn', 'shell']]);
  // An agent's queued hire is not affected by the owner.
  const a = office(named);
  const q2: (() => void)[] = [];
  Object.assign(a.ctx, { withSignIn: (_c: unknown, _w: unknown, fn: () => void) => void q2.push(fn) });
  h('worker.spawn')(a.ctx, client('c1', 'someone'), { t: 'worker.spawn', deskId: 'd1' });
  a.setOwner(none);
  while (q2.length) q2.shift()!();
  assert.deepEqual(a.calls, [['spawn', 'agent']]);
});

/** A drop whose body arrives only when `release()` is called: a slow upload. */
function slowDrop(o: ReturnType<typeof office>, workerId: string, accountId: string | undefined) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  async function* body() {
    await gate;
    yield Buffer.from('hello');
  }
  const req = Object.assign(Readable.from(body()), {
    method: 'POST', headers: { origin: 'http://office.test', host: 'office.test', 'content-length': '5', 'content-type': 'text/plain' },
  }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const url = new URL(`http://office.test/api/term/drop?floor=f1&worker=${workerId}&name=note.txt`);
  const done = fileRoutes.termDrop.handle(o.ctx as never, { req, res, url, path: url.pathname, session: accountId ? { account: { id: accountId } } : {} } as never) as Promise<unknown>;
  return { release, done: done.then(() => ({ status: out.status, json: JSON.parse(out.text) })) };
}

test('a slow upload into a shell re-checks after the body arrives: losing ownership meanwhile keeps nothing and types nothing', async () => {
  for (const [after, why] of [[none, SHELL_NO_OWNER], [missing, SHELL_OWNER_MISSING], [{ kind: 'named', id: 'someone-else' } as OwnerState, SHELL_NOT_OWNER]] as const) {
    const o = office(named);
    const d = slowDrop(o, 'sh', OWNER);
    await new Promise((r) => setTimeout(r, 10)); // the first check passed; the body is still coming
    o.setOwner(after);
    d.release();
    assert.deepEqual(await d.done, { status: 403, json: { error: why } }, after.kind);
    assert.deepEqual(o.calls, [], 'no file was kept, so no path can be typed');
  }
  // Nothing changed: the file is kept and its path comes back (the client then types it, through term.input).
  const o = office(named);
  const d = slowDrop(o, 'sh', OWNER);
  d.release();
  assert.deepEqual(await d.done, { status: 200, json: { path: '/drops/note.txt' } });
  // An agent's slow upload is not affected by the owner.
  const a = office(named);
  const da = slowDrop(a, 'ag', 'someone');
  a.setOwner(none);
  da.release();
  assert.equal((await da.done).status, 200);
});

test('typing the dropped path is itself checked: term.input after losing ownership types nothing', () => {
  const o = office(named);
  const c = client('c1', OWNER);
  h('worker.attach')(o.ctx, c, { t: 'worker.attach', workerId: 'sh' });
  o.setOwner(none);
  h('term.input')(o.ctx, c, { t: 'term.input', workerId: 'sh', data: '/drops/note.txt' });
  assert.deepEqual(o.calls.map((x) => x[0]), ['attach'], 'attached while owner; nothing typed after');
});

// ── The sweep, and the resync ────────────────────────────────────────────────────

test('the sweep detaches everyone who may no longer use a shell, and nobody else', () => {
  const o = office(none);
  const owner = client('c-owner', OWNER);
  const other = client('c-other', 'someone');
  for (const c of [owner, other]) {
    c.attached.add('sh');
    c.attached.add('ag');
    c.stale.add('sh');
    o.clients.set(c.id, c);
  }
  // No owner named: both lose the shell, both keep the agent.
  assert.equal(o.sweep(), 2);
  assert.deepEqual([[...owner.attached], [...other.attached]], [['ag'], ['ag']]);
  assert.deepEqual(o.calls.filter((x) => x[0] === 'detach').map((x) => x[2]).sort(), ['c-other', 'c-owner']);
  assert.ok(!owner.stale.has('sh'));
  // The owner is named at the terminal and re-attaches; the other attaches again by hand-crafted state: swept again.
  o.setOwner(named);
  owner.attached.add('sh');
  other.attached.add('sh');
  assert.equal(o.sweep(), 1);
  assert.deepEqual([[...owner.attached].sort(), [...other.attached]], [['ag', 'sh'], ['ag']]);
  // The owner's account is revoked: the designation stays (missing), and the owner's own session loses the shell too.
  o.setOwner(missing);
  assert.equal(o.sweep(), 1);
  assert.deepEqual([...owner.attached], ['ag']);
});

test('accountsChanged runs the sweep and tells a newly named owner (me.owner)', () => {
  const o = office(named);
  const c = client('c-owner', OWNER);
  const other = client('c-other', 'someone');
  other.attached.add('sh');
  o.clients.set(c.id, c);
  o.clients.set(other.id, other);
  (o.ctx.accounts as { get: (id?: string) => unknown }).get = (id?: string) => (id ? { id, name: id, role: 'member' } : undefined);
  (o.ctx as unknown as { accountsChanged: () => void }).accountsChanged();
  assert.deepEqual([...other.attached], [], 'the non-owner was detached');
  const me = o.sent.find((s) => s.to === 'c-owner' && s.msg.t === 'me') as { msg: { me: { owner?: boolean } } } | undefined;
  assert.equal(me?.msg.me.owner, true);
});

test("the terminal resync never sends a shell's screen to someone who may not use it", async () => {
  const o = office(named);
  const owner = client('c-owner', OWNER);
  const other = client('c-other', 'someone');
  for (const c of [owner, other]) {
    c.attached.add('sh');
    c.stale.add('sh');
    o.clients.set(c.id, c);
  }
  const stop = startTimers(o.ctx as never);
  try {
    await new Promise((r) => setTimeout(r, 1300));
  } finally {
    stop();
  }
  const snapshots = o.sent.filter((s) => s.msg.t === 'term.snapshot');
  assert.deepEqual(snapshots.map((s) => s.to), ['c-owner']);
});

// ── The owner setter ─────────────────────────────────────────────────────────────

test('`agent-office accounts owner` refuses to change the owner inside an office-opened terminal; showing it still works', async () => {
  assert.deepEqual([...OFFICE_WORKER_ENV], ['AGENT_OFFICE_WORKER_ID', 'AGENT_OFFICE_HOOK_URL', 'AGENT_OFFICE_HOOK_TOKEN']);
  // The office really puts these in every worker's environment, shells included.
  const manager = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'workers', 'manager.ts'), 'utf8');
  for (const k of OFFICE_WORKER_ENV) assert.match(manager, new RegExp(`${k}:`));
  assert.equal(inOfficeShell({}), undefined);
  assert.equal(inOfficeShell({ AGENT_OFFICE_WORKER_ID: '' }), undefined, 'an empty value is not a marker');

  const home = mkdtempSync(path.join(tmpdir(), 'ao-shell-setter-'));
  const dataDir = path.join(home, '.agent-office');
  const out: string[] = [];
  const [log, err] = [console.log, console.error];
  console.log = (...m: unknown[]) => void out.push(m.join(' '));
  console.error = (...m: unknown[]) => void out.push(m.join(' '));
  try {
    mkdirSync(dataDir);
    const a = new Accounts(dataDir);
    const sky = await a.join(a.invite('the terminal', 'admin', 'Sky').token as string, '', 'long-enough-password');
    const ada = await a.join(a.invite('the terminal', 'admin', 'Ada').token as string, '', 'long-enough-password');
    assert.ok(typeof sky !== 'string' && typeof ada !== 'string');
    assert.equal(accountsCommand(['owner', 'Sky', '-d', home], {}), 0, 'from a terminal of your own');
    for (const marker of OFFICE_WORKER_ENV) {
      const env = { [marker]: 'set-by-the-office' };
      assert.equal(accountsCommand(['owner', 'Ada', '-d', home], env), 1, `${marker}: naming refused`);
      assert.equal(accountsCommand(['owner', 'none', '-d', home], env), 1, `${marker}: clearing refused`);
      assert.equal(new Accounts(dataDir).ownerAccountId, sky.id, 'the owner did not change');
      assert.equal(accountsCommand(['owner', '-d', home], env), 0, 'showing it is fine');
    }
    assert.ok(out.some((l) => /refusing to change the owner from inside a terminal the office opened \(AGENT_OFFICE_WORKER_ID is set\)/.test(l)));
    assert.ok(!out.some((l) => l.includes('set-by-the-office')), 'the marker value is never printed');
  } finally {
    [console.log, console.error] = [log, err];
    rmSync(home, { recursive: true, force: true });
  }
});

// ── The client says so first ─────────────────────────────────────────────────────

test("the client says shells are the owner's before asking (the server stays the boundary)", () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'client', 'features', 'workers', 'actions.ts'), 'utf8');
  assert.match(src, /function openShell\(deskId: string\) \{\s*if \(!store\.me\.owner\) return toast\(SHELL_OWNER_ONLY/);
  assert.match(src, /key === 'E' && w\?\.kind === 'shell' && !store\.me\.owner/);
});
