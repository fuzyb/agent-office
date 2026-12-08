// worker.hire on POST /api/icathos/command (terminals and hiring, PR-B; Sky's D1: agents only): the named owner, from
// the Icathos desktop app, hires an agent through the office's own hire rules. The real route and the real executor
// (icathos-workers.ts) over a stand-in office: no real worker, CLI, git or network. Every refusal is checked to start
// nobody; every wait is checked to ask the owner and desktop rule again.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import { workerControl, hireUnderWay, type WorkersFloor, type WorkersOffice } from '../src/server/icathos-workers.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import { SEATS, deskBuilt } from '../src/shared/layout.js';
import type { OwnerState } from '../src/server/accounts.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-hire-proof-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));

const ORIGIN = 'http://office.test:4800';
const HOST = 'office.test:4800';
const OWNER = 'owner-acct';

/** A promise the test resolves when it chooses (a fetch or a sign-in look that is still under way). */
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => { open = r; });
  return { p, open };
}

interface Spawned { desk: string; by: string; prompt?: string; worktree?: boolean; kind?: string; provider?: string; model?: string; effort?: string; owner?: string; asked?: { name?: unknown; role?: unknown } }

/** A stand-in office: one floor (on a branch, Claude and Codex), an owner, a session and a proof the tests can change. */
function office(opts: { owner?: OwnerState; branch?: string | undefined; claudeReady?: boolean; defaultProvider?: 'claude' | 'codex'; spawnAnswer?: string } = {}) {
  const state = {
    owner: opts.owner ?? ({ kind: 'named', id: OWNER } as OwnerState),
    proofOk: true,
    claudeReady: opts.claudeReady ?? true,
    readyAfterLook: false,
    occupied: new Set<string>(),
    allTaken: false,
    fetch: null as Promise<void> | null,
    look: null as Promise<void> | null,
  };
  const spawned: Spawned[] = [];
  const fetches: number[] = [];
  const looks: string[] = [];
  const toasts: string[] = [];
  let n = 0;
  const floor: WorkersFloor & { def: { repo: string } } = {
    id: 'icathos',
    def: { repo: 'fuzyb/agent-office' },
    project: { agentProviders: ['claude', 'codex'], branch: 'branch' in opts ? opts.branch : 'main' },
    plan: { wing: 0 },
    workers: {
      get: () => undefined,
      deskOccupied: (id) => state.allTaken || state.occupied.has(id),
      officeDefault: { provider: opts.defaultProvider ?? 'claude' },
      fetchBase: () => { fetches.push(1); return state.fetch ?? undefined; },
      spawn: (desk, by, prompt, worktree, kind, provider, model, effort, _meeting, owner, _repos, _via, asked) => {
        if (opts.spawnAnswer) return opts.spawnAnswer;
        spawned.push({ desk, by, prompt, worktree, kind, provider, model, effort, owner, asked });
        state.occupied.add(desk);
        return { id: `w${++n}`, name: (asked?.name as string) ?? `Worker${n}` } as WorkerInfo;
      },
    },
    sendHome: async () => ({}),
  };
  const floors = new Map<string, typeof floor>([[floor.id, floor]]);
  const workersOffice: WorkersOffice<typeof floor> = {
    floors,
    workerFloor: () => undefined,
    accounts: { get owner() { return state.owner; } },
    signins: {
      claudeReady: () => state.claudeReady,
      look: async (id) => { looks.push(id); await state.look; if (state.readyAfterLook) state.claudeReady = true; },
      why: () => 'Sign in to Claude first (in Your sign-ins): your workers run on your own Claude plan',
    },
    toastFloor: (_f, text) => void toasts.push(text),
  };
  const ctx: IcathosCtx = {
    cfg: { trustProxy: false } as IcathosCtx['cfg'],
    accounts: { get owner() { return state.owner; } },
    desktopProof: { matches: (p) => state.proofOk && PROOF.matches(p) },
    workerFloor: () => undefined,
    floors: floors as never,
  };
  return { ctx, control: workerControl(workersOffice), state, floor, floors, spawned, fetches, looks, toasts };
}

let seq = 0;
interface Over { account?: string | null; desktop?: boolean; remote?: string; headers?: Record<string, string | undefined> }
async function hire(o: ReturnType<typeof office>, body: Record<string, unknown>, over: Over = {}) {
  const headers: Record<string, string | undefined> = {
    origin: ORIGIN, host: HOST, 'content-type': 'application/json', 'x-icathos': '1',
    ...(over.desktop === false ? {} : { [DESKTOP_PROOF_HEADER]: KEY }), ...over.headers,
  };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ type: 'worker.hire', ...body }))]), { method: 'POST', headers, socket: { remoteAddress: over.remote ?? '127.0.0.1' } }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const id = over.account === null ? undefined : over.account ?? OWNER;
  const session = id ? { account: { id, name: id === OWNER ? 'Sky' : 'Someone' } } : {};
  // Each call its own minute, so the route's 20-a-minute limit never answers instead.
  const at = Date.now() + ++seq * 61_000;
  await handleIcathosCommand(o.ctx, { req, res, url: new URL(`http://x${ICATHOS_COMMAND_PATH}`), path: ICATHOS_COMMAND_PATH, session } as never, () => at, o.control);
  return { status: out.status, json: out.text ? JSON.parse(out.text) : undefined };
}

const BRIEF = { floorId: 'icathos', brief: 'Write the release notes for 1.4.' };
const firstSeat = () => SEATS.find((d) => deskBuilt(d, 0))!.id;
const quiet = <T>(t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => t.mock.method(console, 'log', () => {});

// ── Hired ────────────────────────────────────────────────────────────────────────

test('the owner, from the desktop app: an agent at the first free desk, running as the owner, with the brief', async (t) => {
  quiet(t);
  const o = office();
  const r = await hire(o, { ...BRIEF, name: 'Ada', role: 'developer' });
  assert.deepEqual(r, { status: 200, json: { ok: true, worker: { id: 'w1', name: 'Ada' } } });
  assert.deepEqual(o.spawned, [{ desk: firstSeat(), by: 'Sky', prompt: BRIEF.brief, worktree: true, kind: 'agent', provider: undefined, model: undefined, effort: undefined, owner: OWNER, asked: { name: 'Ada', role: 'developer' } }]);
  assert.deepEqual(o.fetches.length, 1, 'its worktree starts from what is on GitHub now');
  assert.deepEqual(o.toasts, ['Sky hired Ada from Icathos']);
  // The next one takes the next free desk.
  await hire(o, BRIEF);
  assert.notEqual(o.spawned[1].desk, o.spawned[0].desk);
  assert.equal(hireUnderWay(OWNER), false);
});

test("the provider, model and effort as given, checked by the MCP hire's rules; a model alone runs on the office default", async (t) => {
  quiet(t);
  const o = office();
  assert.equal((await hire(o, { ...BRIEF, provider: 'codex', model: 'gpt-5.5', effort: 'high' })).json.ok, true);
  assert.deepEqual([o.spawned[0].provider, o.spawned[0].model, o.spawned[0].effort], ['codex', 'gpt-5.5', 'high']);
  assert.equal((await hire(o, { ...BRIEF, model: 'opus' })).json.ok, true);
  assert.equal(o.spawned[1].provider, 'claude', "the office default's model");
  for (const [body, why] of [
    [{ ...BRIEF, provider: 'grok' }, /provider is one of claude, codex/],
    [{ ...BRIEF, effort: 'extreme' }, /effort is one of/],
    [{ ...BRIEF, name: 'x'.repeat(100) }, /./],
  ] as const) {
    const r = await hire(o, body);
    assert.equal(r.json.code, 'invalid', JSON.stringify(body));
    assert.match(r.json.message, why);
    assert.match(r.json.message, /Nobody was hired\.$/);
  }
  assert.equal(o.spawned.length, 2);
});

test('a worktree by default only on a floor with a branch; asked for none, no fetch', async (t) => {
  quiet(t);
  const noBranch = office({ branch: undefined });
  await hire(noBranch, BRIEF);
  assert.deepEqual([noBranch.spawned[0].worktree, noBranch.fetches.length], [false, 0]);
  const asked = office();
  await hire(asked, { ...BRIEF, worktree: false });
  assert.deepEqual([asked.spawned[0].worktree, asked.fetches.length], [false, 0]);
});

// ── Refused: nobody hired ────────────────────────────────────────────────────────

test('no owner, a revoked owner, the shared password and other accounts hire nobody', async (t) => {
  quiet(t);
  for (const [owner, account] of [[{ kind: 'none' }, OWNER], [{ kind: 'missing', id: OWNER }, OWNER], [{ kind: 'named', id: OWNER }, null], [{ kind: 'named', id: OWNER }, 'someone']] as [OwnerState, string | null][]) {
    const o = office({ owner });
    const r = await hire(o, BRIEF, { account });
    assert.deepEqual([r.status, r.json.code], [403, 'not-owner'], `${owner.kind} as ${account}`);
    assert.deepEqual([o.spawned, o.fetches, o.looks], [[], [], []]);
  }
});

test('the desktop app only: a browser, a wrong proof, another machine or a proxy hires nobody', async (t) => {
  quiet(t);
  for (const over of [{ desktop: false }, { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: 'nope' } }, { remote: '192.168.1.20' }, { headers: { 'x-forwarded-for': '203.0.113.9' } }] as Over[]) {
    const o = office();
    const r = await hire(o, BRIEF, over);
    assert.deepEqual([r.status, r.json.code], [403, 'desktop-only'], JSON.stringify(over));
    assert.deepEqual([o.spawned, o.fetches], [[], []]);
  }
});

test('an unknown district, a full floor, or the office at its worker limit hires nobody', async (t) => {
  quiet(t);
  const o = office();
  assert.equal((await hire(o, { ...BRIEF, floorId: 'nowhere' })).json.code, 'unknown-district');
  o.state.allTaken = true;
  const full = await hire(o, BRIEF);
  assert.equal(full.json.code, 'busy');
  assert.match(full.json.message, /Every desk/);
  assert.equal(o.fetches.length, 0, 'no fetch for a floor with no seat');
  const limit = office({ spawnAnswer: 'The office is at its limit of 3 workers on this machine — send one home before hiring another' });
  const r = await hire(limit, BRIEF);
  assert.equal(r.json.code, 'refused');
  assert.match(r.json.message, /at its limit of 3 workers.*Nobody was hired\.$/);
  assert.equal(o.spawned.length + limit.spawned.length, 0);
});

test("a Claude worker needs the owner's own Claude sign-in: looked at again once, then refused; or hired once it's there", async (t) => {
  quiet(t);
  const o = office({ claudeReady: false });
  const r = await hire(o, BRIEF);
  assert.equal(r.json.code, 'refused');
  assert.match(r.json.message, /Sign in to Claude first.*classic office's Your sign-ins.*Nobody was hired\./);
  assert.deepEqual([o.looks, o.spawned], [[OWNER], []]);
  const later = office({ claudeReady: false });
  later.state.readyAfterLook = true;
  assert.equal((await hire(later, BRIEF)).json.ok, true);
  // A Codex worker doesn't need a Claude sign-in.
  const codex = office({ claudeReady: false });
  assert.equal((await hire(codex, { ...BRIEF, provider: 'codex' })).json.ok, true);
  assert.deepEqual(codex.looks, []);
});

// ── Asked again after every wait ─────────────────────────────────────────────────

test('during the base fetch: the owner cleared, revoked or changed, or the proof gone, and nobody is hired', async (t) => {
  quiet(t);
  const changes: [string, (o: ReturnType<typeof office>) => void, string][] = [
    ['owner cleared', (o) => { o.state.owner = { kind: 'none' }; }, 'not-owner'],
    ['owner revoked', (o) => { o.state.owner = { kind: 'missing', id: OWNER }; }, 'not-owner'],
    ['another owner named', (o) => { o.state.owner = { kind: 'named', id: 'someone' }; }, 'not-owner'],
    ['desktop proof gone (the office restarted)', (o) => { o.state.proofOk = false; }, 'desktop-only'],
    ['the district closed', (o) => { o.floors.delete('icathos'); }, 'unknown-district'],
    ['every seat taken meanwhile', (o) => { o.state.allTaken = true; }, 'busy'],
  ];
  for (const [why, change, code] of changes) {
    const o = office();
    const g = gate();
    o.state.fetch = g.p;
    const pending = hire(o, BRIEF);
    await new Promise((r) => setImmediate(r));
    assert.equal(o.fetches.length, 1, why);
    change(o);
    g.open();
    const r = await pending;
    assert.equal(r.json.ok, false, why);
    assert.equal(r.json.code, code, why);
    assert.match(r.json.message, /Nobody was hired\./, why);
    assert.deepEqual(o.spawned, [], why);
    assert.equal(hireUnderWay(OWNER), false, `${why}: the in-flight mark is cleared`);
  }
});

test('during the sign-in look: the owner revoked or the proof gone, and nobody is hired', async (t) => {
  quiet(t);
  for (const [change, code] of [[(o: ReturnType<typeof office>) => { o.state.owner = { kind: 'missing', id: OWNER }; }, 'not-owner'], [(o: ReturnType<typeof office>) => { o.state.proofOk = false; }, 'desktop-only']] as const) {
    const o = office({ claudeReady: false });
    o.state.readyAfterLook = true;
    const g = gate();
    o.state.look = g.p;
    const pending = hire(o, BRIEF);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(o.looks, [OWNER]);
    change(o);
    g.open();
    const r = await pending;
    assert.equal(r.json.code, code);
    assert.deepEqual([o.spawned, o.fetches], [[], []], 'stopped before the fetch too');
  }
});

test('one hire at a time per account: a second while the first is starting is refused; the first still lands', async (t) => {
  quiet(t);
  const o = office();
  const g = gate();
  o.state.fetch = g.p;
  const first = hire(o, BRIEF);
  await new Promise((r) => setImmediate(r));
  assert.equal(hireUnderWay(OWNER), true);
  const second = await hire(o, { ...BRIEF, brief: 'Another one.' });
  assert.equal(second.json.code, 'busy');
  assert.match(second.json.message, /still starting/);
  g.open();
  assert.equal((await first).json.ok, true);
  assert.equal(o.spawned.length, 1);
  assert.equal(hireUnderWay(OWNER), false);
});

// ── Logs ───────────────────────────────────────────────────────────────────────────

test('logs say who, the command and its code, never the brief', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (...a: unknown[]) => void lines.push(a.join(' ')));
  const o = office();
  await hire(o, { ...BRIEF, brief: 'TOPSECRET plan for the launch' });
  await hire(o, { ...BRIEF, brief: 'TOPSECRET again', floorId: 'nowhere' });
  await hire(o, { ...BRIEF, brief: 'TOPSECRET third' }, { account: 'someone' });
  assert.deepEqual(lines, ['  icathos: Sky asked worker.hire: done', '  icathos: Sky asked worker.hire: unknown-district', '  icathos: Someone asked worker.hire: not-owner']);
});
