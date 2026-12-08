// L6: Update & Restart, the office's side (src/server/icathos-update.ts) and the route (POST /api/icathos/command,
// app.update). The update process is a scripted stand-in (no fork, git, build, GitHub or network): it answers each step
// as told, and asks the office's owner rule over its "IPC" exactly as the real one does. The route keeps every gate it
// had: owner only, desktop only with this run's proof, the typed short SHA. Nothing here restarts anything.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  appUpdater, checksPassedOf, ghChecksPassed, launcherHomeOf, midTurnNames, OFFICE_REPO, UPDATE_CHILD, type AppUpdates, type UpdateClick, type UpdaterDeps,
} from '../src/server/icathos-update.js';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type CommandFloor, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import { NOT_WIRED, ownerGate, type Refusal } from '../src/server/http/routes/icathos-owner.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';
import type { ObservedUpdate } from '../src/server/observer.js';

const OLD = 'a'.repeat(40);
const TIP = 'c'.repeat(40);
const HOME = path.join(tmpdir(), 'LocalAppData', 'Icathos');
const NOT_OWNER: Refusal = { status: 403, code: 'not-owner', message: 'Only the owner can do this.' };

// ── A scripted update process ────────────────────────────────────────────────────

type Step = Record<string, unknown> & { t: string };
/** How the stand-in answers a step: optionally ask the owner rule first (as the real one does), then answer. */
type Script = (step: Step, ask: () => Promise<{ code: string; message: string } | null>) => Promise<unknown>;

class FakeChild extends EventEmitter {
  sent: unknown[] = [];
  killed = false;
  private n = 0;
  private waiting = new Map<number, (r: { code: string; message: string } | null) => void>();
  constructor(private script: Script, private silent = false) {
    super();
  }
  send(msg: unknown, cb?: (err: Error | null) => void) {
    this.sent.push(msg);
    cb?.(null);
    const m = msg as { t?: string; n?: number; refusal?: { code: string; message: string } | null };
    if (m.t === 'recheck') {
      this.waiting.get(m.n!)?.(m.refusal ?? null);
      return true;
    }
    const ask = () => new Promise<{ code: string; message: string } | null>((resolve) => {
      const n = ++this.n;
      this.waiting.set(n, resolve);
      queueMicrotask(() => this.emit('message', { t: 'recheck', n }));
    });
    void this.script(m as Step, ask).then((result) => {
      if (this.silent) this.emit('exit', 1);
      else this.emit('message', { t: 'result', result });
    });
    return true;
  }
  kill() {
    this.killed = true;
    return true;
  }
}

interface Rig {
  svc: AppUpdates;
  steps: string[];
  published: ObservedUpdate[];
  ownerAsked: number;
  forks: { file: string; env: Record<string, string> }[];
}

const OFFER = { kind: 'offer', current: OLD, tip: TIP, commits: [{ sha: TIP, title: 'feat: a change' }], more: false };

function rig(o: {
  check?: unknown;
  checks?: (sha: string) => Promise<boolean>;
  prepare?: unknown;
  request?: unknown;
  owner?: (n: number) => Refusal | null;
  midTurn?: (n: number) => string[];
  silent?: boolean;
} = {}): Rig {
  const r: Rig = { svc: undefined as unknown as AppUpdates, steps: [], published: [], ownerAsked: 0, forks: [] };
  let mid = 0;
  const script: Script = async (step, ask) => {
    r.steps.push(step.t);
    if (step.t === 'check') return { ok: true, code: 'offer', message: '', check: o.check ?? OFFER };
    const no = await ask();
    if (no) return { ok: false, code: no.code, message: `${no.message} Nothing was done.` };
    if (step.t === 'prepare') return o.prepare ?? { ok: true, code: 'ready', message: 'ready' };
    return o.request ?? { ok: true, code: 'requested', message: 'requested' };
  };
  const deps: UpdaterDeps = {
    appRoot: path.join(tmpdir(), 'release'), launcherHome: HOME,
    fork: ((file: string, _args: readonly string[], opts: { env: Record<string, string> }) => {
      r.forks.push({ file, env: opts.env });
      return new FakeChild(script, o.silent) as unknown as ChildProcess;
    }) as UpdaterDeps['fork'],
    env: { PATH: 'p', GH_TOKEN: 'ghp_dummy', AGENT_OFFICE_PASSWORD: 'dummy', ICATHOS_LAUNCHER_HOME: HOME },
    checksPassed: o.checks ?? (async () => true),
    midTurn: () => (o.midTurn ? o.midTurn(++mid) : []),
    owner: () => {
      r.ownerAsked++;
      return o.owner ? o.owner(r.ownerAsked) : null;
    },
    publish: (u) => void r.published.push(structuredClone(u)),
    sleep: async () => {},
    after: () => () => {},
    every: () => () => {},
    log: () => {},
  };
  r.svc = appUpdater(deps);
  return r;
}

const click = (o: Partial<UpdateClick> = {}): UpdateClick => ({ sha: TIP, when: 'idle', by: { id: 'owner-acct', name: 'Sky' }, network: true, proof: 'presented', ...o });
const states = (r: Rig) => r.published.map((u) => u.state);

// ── Pieces ───────────────────────────────────────────────────────────────────────

test("launcherHomeOf: only an absolute folder named Icathos that holds current.json (the launcher's home)", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'ao-upd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'Icathos');
  const exists = (p: string) => p === path.join(home, 'current.json');
  assert.equal(launcherHomeOf({ ICATHOS_LAUNCHER_HOME: home }, exists), home);
  for (const v of [undefined, '', 'Icathos', path.join(root, 'Other'), path.join(home, 'launcher')]) assert.equal(launcherHomeOf({ ICATHOS_LAUNCHER_HOME: v }, exists), null, String(v));
  assert.equal(launcherHomeOf({ ICATHOS_LAUNCHER_HOME: home }, () => false), null, 'no current.json: no release installed');
});

test('Decision 14: every check of that exact commit passed, at least one, none pending or failed', () => {
  const ok = { status: 'completed', conclusion: 'success' };
  assert.equal(checksPassedOf([ok, { status: 'COMPLETED', conclusion: 'SKIPPED' }], [{ state: 'success' }]), true);
  assert.equal(checksPassedOf([], []), false, 'no checks is not "passed"');
  assert.equal(checksPassedOf([ok, { status: 'in_progress', conclusion: '' }], []), false);
  assert.equal(checksPassedOf([ok, { status: 'completed', conclusion: 'failure' }], []), false);
  assert.equal(checksPassedOf([ok], [{ state: 'pending' }]), false);
});

test('ghChecksPassed asks GitHub about exactly that commit of the office repository, read-only; a bad SHA asks nothing', async () => {
  const asked: string[][] = [];
  const gh = async (args: string[]) => {
    asked.push(args);
    return args[1]!.endsWith('/status') ? '{"state":"success"}\n' : '{"status":"completed","conclusion":"success"}\n';
  };
  assert.equal(await ghChecksPassed(gh)(TIP), true);
  assert.deepEqual(asked.map((a) => [a[0], a[1]]), [['api', `repos/${OFFICE_REPO}/commits/${TIP}/check-runs?per_page=100`], ['api', `repos/${OFFICE_REPO}/commits/${TIP}/status`]]);
  assert.ok(asked.every((a) => !a.includes('-X') && !a.includes('--method')), 'GET only');
  asked.length = 0;
  assert.equal(await ghChecksPassed(gh)('main; rm -rf'), false);
  assert.deepEqual(asked, []);
});

test('midTurnNames: agents working or waiting on an answer; never shells, idle or done ones', () => {
  const list = [
    { kind: 'agent', status: 'working', name: 'Ada' }, { kind: 'agent', status: 'needs_input', name: 'Bo' },
    { kind: 'agent', status: 'idle', name: 'Cy' }, { kind: 'agent', status: 'done', name: 'Di' }, { kind: 'shell', status: 'working', name: 'Sh' },
  ];
  assert.deepEqual(midTurnNames([{ workers: { list: () => list } }]), ['Ada', 'Bo']);
});

// ── Check ────────────────────────────────────────────────────────────────────────

test("check: main's tip is offered only once its checks have passed; otherwise it says why", async () => {
  const offered = rig();
  await offered.svc.check();
  assert.deepEqual(offered.svc.status().offer, { sha: TIP, commits: [{ sha: TIP, title: 'feat: a change' }], more: false });
  assert.equal(offered.svc.status().current, OLD);
  assert.deepEqual(states(offered), ['checking', 'idle']);
  for (const [checks, reason] of [[async () => false, 'checks-not-passed'], [async () => { throw new Error('gh signed out'); }, 'checks-unknown']] as const) {
    const r = rig({ checks });
    await r.svc.check();
    assert.equal(r.svc.status().offer, null);
    assert.equal(r.svc.status().notOffered?.reason, reason);
  }
  const upToDate = rig({ check: { kind: 'up-to-date', current: TIP, tip: TIP } });
  await upToDate.svc.check();
  assert.deepEqual([upToDate.svc.status().offer, upToDate.svc.status().notOffered], [null, null]);
  const broken = rig({ check: { kind: 'error', message: 'Could not reach the office repository: offline' } });
  await broken.svc.check();
  assert.deepEqual(broken.svc.status().notOffered, { reason: 'error', message: 'Could not reach the office repository: offline' });
});

test('every step runs in the update process from the release, with the allow-listed environment only', async () => {
  const r = rig();
  await r.svc.check();
  assert.equal(r.forks[0]?.file, path.join(tmpdir(), 'release', UPDATE_CHILD));
  assert.deepEqual(r.forks[0]?.env, { PATH: 'p' }, 'no token, password or office variable reaches it');
});

// ── Run ──────────────────────────────────────────────────────────────────────────

test('run: refused at once, and nothing forked, when nothing is offered, another SHA is asked, or the owner rule says no', async () => {
  const none = rig();
  assert.match(none.svc.run(click()).message, /No version is offered now/);
  const other = rig();
  await other.svc.check();
  const before = other.forks.length;
  assert.match(other.svc.run(click({ sha: 'd'.repeat(40) })).message, /Only the offered version, ccccccc/);
  const owner = rig({ owner: () => NOT_OWNER });
  await owner.svc.check();
  assert.deepEqual(owner.svc.run(click()), { ok: false, code: 'not-owner', message: NOT_OWNER.message });
  assert.equal(other.forks.length, before);
  assert.deepEqual(owner.steps, ['check']);
});

test('run, Restart when idle: prepared, waits for the mid-turn workers by name, then asks the launcher to restart', async () => {
  const r = rig({ midTurn: (n) => (n <= 2 ? ['Ada'] : []) });
  await r.svc.check();
  const a = r.svc.run(click());
  assert.deepEqual([a.ok, a.code], [true, 'accepted']);
  assert.match(a.message, /Building and testing ccccccc while Icathos keeps running\. Then it restarts when no worker is mid-turn\./);
  assert.deepEqual(r.svc.run(click()).code, 'busy', 'one at a time');
  await r.svc.settled();
  assert.deepEqual(r.steps, ['check', 'prepare', 'request']);
  assert.deepEqual(states(r), ['checking', 'idle', 'preparing', 'waiting-idle', 'waiting-idle', 'restarting']);
  assert.deepEqual(r.published.find((u) => u.state === 'waiting-idle')?.waitingOn, ['Ada']);
  assert.equal(r.svc.status().state, 'restarting');
  assert.deepEqual(r.svc.status().waitingOn, []);
});

test('the owner rule is asked at the click, before the prepare, by the process before and after it, at every wait, and right before the request', async () => {
  const r = rig({ midTurn: (n) => (n <= 1 ? ['Ada'] : []) });
  await r.svc.check();
  r.svc.run(click());
  await r.svc.settled();
  // click (run) 1, flow before prepare 1, the prepare's re-check 1, the idle loop 2 (one per look), before the request 1,
  // the request's re-check 1
  assert.equal(r.ownerAsked, 7);
});

test('the owner revoked while it waits for idle: it stops, and no restart is asked', async () => {
  const r = rig({ midTurn: () => ['Ada'], owner: (n) => (n >= 5 ? NOT_OWNER : null) });
  await r.svc.check();
  r.svc.run(click());
  await r.svc.settled();
  assert.deepEqual(r.steps, ['check', 'prepare'], 'no request');
  assert.equal(r.svc.status().state, 'failed');
  assert.match(r.svc.status().message ?? '', /Only the owner can do this\. Nothing restarts\./);
});

test("the process's own re-check refused (the office's answer over its channel): failed, nothing restarts", async () => {
  // Asked 3rd time = the prepare process's own re-check.
  const r = rig({ owner: (n) => (n === 3 ? NOT_OWNER : null) });
  await r.svc.check();
  r.svc.run(click({ when: 'now' }));
  await r.svc.settled();
  assert.deepEqual(r.steps, ['check', 'prepare']);
  assert.equal(r.svc.status().state, 'failed');
});

test('Restart now: no waiting for idle; a refused prepare or a failed request stops with its reason', async () => {
  const now = rig({ midTurn: () => ['Ada'] });
  await now.svc.check();
  now.svc.run(click({ when: 'now' }));
  await now.svc.settled();
  assert.deepEqual(states(now).slice(-2), ['preparing', 'restarting'], 'no waiting-idle');
  const pkg = rig({ prepare: { ok: false, code: 'packages-changed', message: 'This update changes packages; installing them is yours to run.' } });
  await pkg.svc.check();
  pkg.svc.run(click());
  await pkg.svc.settled();
  assert.deepEqual([pkg.steps, pkg.svc.status().state, pkg.svc.status().message], [['check', 'prepare'], 'failed', 'This update changes packages; installing them is yours to run.']);
  const req = rig({ request: { ok: false, code: 'refused', message: "The restart wasn't asked for: it isn't main's latest commit." } });
  await req.svc.check();
  req.svc.run(click());
  await req.svc.settled();
  assert.equal(req.svc.status().state, 'failed');
});

test("main's checks asked again at the click: no longer passed, nothing is prepared", async () => {
  let pass = true;
  const r = rig({ checks: async () => pass });
  await r.svc.check();
  pass = false;
  r.svc.run(click());
  await r.svc.settled();
  assert.deepEqual(r.steps, ['check']);
  assert.match(r.svc.status().message ?? '', /checks haven't all passed on ccccccc/);
});

test('an update process that stops without answering: failed, and the check while busy is skipped', async () => {
  const r = rig();
  await r.svc.check();
  const silent = rig({ silent: true });
  await silent.svc.check();
  assert.equal(silent.svc.status().notOffered?.reason, 'error');
  r.svc.run(click());
  await r.svc.check(); // busy: skipped
  assert.equal(r.steps.filter((s) => s === 'check').length, 1);
  await r.svc.settled();
});

test('the published state carries no path, token or proof', async () => {
  const r = rig({ midTurn: (n) => (n <= 1 ? ['Ada'] : []) });
  await r.svc.check();
  r.svc.run(click());
  await r.svc.settled();
  const all = JSON.stringify(r.published);
  assert.doesNotMatch(all, /presented|ghp_|dummy|LocalAppData|Icathos[\\/]/);
});

// ── The route ────────────────────────────────────────────────────────────────────

const PROOF_DIR = mkdtempSync(path.join(tmpdir(), 'ao-proof-'));
const PROOF = createDesktopProof(PROOF_DIR);
const KEY = readFileSync(PROOF.file, 'utf8');
after(() => rmSync(PROOF_DIR, { recursive: true, force: true }));
const OWNER = 'owner-acct';

/** A stand-in office whose update service records each click and answers `answer`. */
function office(withUpdates = true) {
  const clicks: UpdateClick[] = [];
  const updates = { run: (c: UpdateClick) => (clicks.push(c), { ok: true, code: 'accepted', message: 'stand-in: accepted' }) } as unknown as AppUpdates;
  const floor: CommandFloor = { id: 'icathos', workers: { get: () => undefined, list: () => [], prompt: () => undefined } };
  const ctx: IcathosCtx = {
    cfg: { trustProxy: false } as IcathosCtx['cfg'],
    accounts: { owner: { kind: 'named', id: OWNER } },
    desktopProof: PROOF,
    workerFloor: () => undefined,
    floors: new Map([[floor.id, floor]]),
    ...(withUpdates ? { appUpdates: updates } : {}),
  };
  return { ctx, clicks };
}

let n = 0;
async function call(ctx: IcathosCtx, body: unknown, over: { account?: string; desktop?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = {
    origin: 'http://office.test:4800', host: 'office.test:4800', 'content-type': 'application/json', 'x-icathos': '1',
    ...(over.desktop !== false ? { [DESKTOP_PROOF_HEADER]: KEY } : {}), ...over.headers,
  };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers, socket: { remoteAddress: '127.0.0.1' } }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const id = over.account ?? OWNER;
  const log = console.log;
  console.log = () => {};
  try {
    await handleIcathosCommand(ctx, { req, res, url: new URL(`http://x${ICATHOS_COMMAND_PATH}`), path: ICATHOS_COMMAND_PATH, session: { account: { id, name: id === OWNER ? 'Sky' : 'Someone' } } } as never, () => Date.now() + ++n * 61_000);
  } finally {
    console.log = log;
  }
  return { status: out.status, json: JSON.parse(out.text) };
}

const UPDATE = { type: 'app.update', sha: TIP, when: 'idle', confirm: 'ccccccc' };

test("route: the owner, from the desktop, with the typed short SHA, reaches the update service with the click's facts", async () => {
  const o = office();
  const r = await call(o.ctx, UPDATE);
  assert.deepEqual([r.status, r.json], [200, { ok: true, code: 'accepted', message: 'stand-in: accepted' }]);
  assert.deepEqual(o.clicks, [{ sha: TIP, when: 'idle', by: { id: OWNER, name: 'Sky' }, network: true, proof: KEY }]);
});

test('route: every gate still stands before the update service; a refused click never reaches it', async () => {
  const cases: [string, Parameters<typeof call>[2], Record<string, unknown>, string][] = [
    ['not the owner', { account: 'someone-else' }, UPDATE, 'not-owner'],
    ['no desktop proof', { desktop: false }, UPDATE, 'desktop-only'],
    ['a wrong proof', { desktop: false, headers: { [DESKTOP_PROOF_HEADER]: 'not-the-key-0123456789' } }, UPDATE, 'desktop-only'],
    ['through a proxy', { headers: { 'x-forwarded-for': '203.0.113.7' } }, UPDATE, 'desktop-only'],
    ['the wrong short SHA typed', {}, { ...UPDATE, confirm: 'ddddddd' }, 'confirm-mismatch'],
  ];
  for (const [why, over, body, code] of cases) {
    const o = office();
    const r = await call(o.ctx, body, over);
    assert.equal(r.json.code, code, why);
    assert.deepEqual(o.clicks, [], `${why}: the update service was not asked`);
  }
});

test('route: an office the launcher did not start answers not-available, saying where Update & Restart works', async () => {
  const r = await call(office(false).ctx, UPDATE);
  assert.deepEqual(r.json, { ok: false, code: 'not-available', message: NOT_WIRED['app.update'] });
  assert.match(NOT_WIRED['app.update'], /opened from its launcher/);
});

test('the office answers the update process with the same rule the route asks: ownerGate for app.update', () => {
  assert.equal(ownerGate('app.update', { kind: 'named', id: OWNER }, OWNER, true), null);
  assert.equal(ownerGate('app.update', { kind: 'named', id: OWNER }, OWNER, false)?.code, 'desktop-only');
  assert.equal(ownerGate('app.update', { kind: 'missing', id: OWNER }, OWNER, true)?.code, 'not-owner');
});
