// L6: Update & Restart, the office's side (src/server/icathos-update.ts) and the route (POST /api/icathos/command,
// app.update). The update process is a scripted stand-in (no fork, git, build, GitHub or network): it answers each step
// as told, and asks the office's owner rule over its "IPC" exactly as the real one does. The route keeps every gate it
// had: owner only, desktop only with this run's proof, the typed short SHA. Nothing here restarts anything.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  appUpdater, checksPassedOf, ghChecksPassed, LAUNCHER_ATTACHED_REFUSAL, LAUNCHER_RESTART_REASONS, launcherHomeOf, midTurnNames, OFFICE_REPO, projectUpdate, publicMessage, readRecordTail, RECORD_FILE, RECORD_TAIL_BYTES, RESTART_POLL_MS, restartOutcomeOf, scrubPublic, UPDATE_CHILD, type AppUpdates, type ObservedUpdate, type UpdateClick, type UpdaterDeps,
} from '../src/server/icathos-update.js';
import { handleIcathosCommand, ICATHOS_COMMAND_PATH, type CommandFloor, type IcathosCtx } from '../src/server/http/routes/icathos.js';
import { NOT_WIRED, ownerGate, type Refusal } from '../src/server/http/routes/icathos-owner.js';
import { createDesktopProof, DESKTOP_PROOF_HEADER } from '../src/server/desktop-proof.js';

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
  /** What the service wrote to its local (owner-only) log. */
  logs: string[];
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
  /** A real launcher home (for the record), and the service's `every` timer. */
  home?: string;
  every?: UpdaterDeps['every'];
} = {}): Rig {
  const r: Rig = { svc: undefined as unknown as AppUpdates, steps: [], published: [], ownerAsked: 0, forks: [], logs: [] };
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
    appRoot: path.join(tmpdir(), 'release'), launcherHome: o.home ?? HOME,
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
    every: o.every ?? (() => () => {}),
    log: (line) => void r.logs.push(line),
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
  // The office's fixed sentence, not the process's words (Reviewer C, fuzyb/agent-office#104).
  assert.deepEqual(broken.svc.status().notOffered, { reason: 'error', message: "Main couldn't be checked (offline, or the update cache isn't usable). The details are in the office's log." });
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
  assert.deepEqual([pkg.steps, pkg.svc.status().state, pkg.svc.status().message], [['check', 'prepare'], 'failed', 'This update changes packages; installing them is yours to run (the Icathos install script). Nothing was switched.']);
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

// ── Reviewer C (fuzyb/agent-office#104): a failing step's raw line never reaches the feed ──

// Planted the way real failures look: git's message naming the release folder, a link error naming the package store,
// a test runner naming a file, each with a token-shaped value. None is real.
const WIN_PATH = 'C:\\Users\\planted-user\\AppData\\Local\\Icathos\\releases\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const POSIX_PATH = '/home/planted-user/.cache/icathos/modules/0123456789abcdef/node_modules/vite';
const UNC_PATH = '\\\\planted-host\\share\\Icathos\\cache';
const TOKEN = `ghp_${'P1a2N3t4E5'.repeat(4)}`;
const PLANTED = [WIN_PATH, POSIX_PATH, UNC_PATH, TOKEN];
/** No planted path or secret, and nothing path- or token-shaped, anywhere in what the feed was given. */
function assertClean(published: ObservedUpdate[]) {
  const all = JSON.stringify(published);
  for (const p of [...PLANTED, 'planted-user', 'planted-host', 'AppData', 'ghp_']) assert.ok(!all.includes(p.replace(/\\/g, '\\\\')) && !all.includes(p), `the feed got ${p.slice(0, 30)}`);
  assert.doesNotMatch(all, /[A-Za-z]:\\\\|\/home\/|\/Users\//);
}

test('a failed build step: the feed names only the step; the full line (path and all) is in the local log only', async () => {
  const line = `The update didn't pass stage: Could not check the release out: fatal: '${WIN_PATH}' already exists (${TOKEN}). Nothing was switched.`;
  const r = rig({ prepare: { ok: false, code: 'failed', step: 'stage', message: line } });
  await r.svc.check();
  r.svc.run(click());
  await r.svc.settled();
  assert.equal(r.svc.status().message, "The update didn't pass stage. The details are in the update record. Nothing was switched.");
  assertClean(r.published);
  assert.ok(r.logs.some((l) => l.includes(WIN_PATH) && l.includes('prepare failed (stage)')), 'the owner-only local log keeps the full line');
});

test('a check error: the feed says a fixed sentence; the raw git error stays in the local log', async () => {
  const r = rig({ check: { kind: 'error', message: `Could not reach the office repository: fatal: unable to access '${POSIX_PATH}': ${UNC_PATH} ${TOKEN}` } });
  await r.svc.check();
  assert.deepEqual(r.svc.status().notOffered, { reason: 'error', message: "Main couldn't be checked (offline, or the update cache isn't usable). The details are in the office's log." });
  assertClean(r.published);
  assert.ok(r.logs.some((l) => l.includes(POSIX_PATH)));
  const rolled = rig({ check: { kind: 'not-offered', current: OLD, tip: TIP, reason: 'rolled-back', message: `rolled back in ${WIN_PATH}` } });
  await rolled.svc.check();
  assert.equal(rolled.svc.status().notOffered?.message, "ccccccc didn't start last time; it's offered again once main moves.", "the office's own text, from the commit alone");
  assertClean(rolled.published);
});

test('every other failing answer (a link error, a refused request, an unknown code, a forged step name) is fixed text on the feed', async () => {
  const answers = [
    { phase: 'prepare', a: { ok: false, code: 'failed', step: 'stage', message: `Could not link the packages: Error: EPERM: symlink '${WIN_PATH}'` } },
    { phase: 'prepare', a: { ok: false, code: 'failed', step: `stage ${WIN_PATH}`, message: `✖ ${POSIX_PATH}/tests/a.test.ts failed` } },
    { phase: 'prepare', a: { ok: false, code: 'weird-code', message: `${UNC_PATH} ${TOKEN}` } },
    { phase: 'request', a: { ok: false, code: 'refused', message: `The restart wasn't asked for: ${WIN_PATH}` } },
  ] as const;
  for (const { phase, a } of answers) {
    const r = rig(phase === 'prepare' ? { prepare: a } : { request: a });
    await r.svc.check();
    r.svc.run(click({ when: 'now' }));
    await r.svc.settled();
    assert.equal(r.svc.status().state, 'failed');
    assertClean(r.published);
    assert.ok(r.logs.some((l) => PLANTED.some((p) => l.includes(p))), 'the local log keeps the full answer');
  }
});

test('publicMessage: fixed text by code, the step name only when it is a step name', () => {
  assert.equal(publicMessage({ ok: false, code: 'failed', step: 'icathos:test', message: WIN_PATH }, 'prepare'), "The update didn't pass icathos:test. The details are in the update record. Nothing was switched.");
  assert.match(publicMessage({ ok: false, code: 'packages-changed', message: WIN_PATH }, 'prepare'), /^This update changes packages/);
  assert.match(publicMessage({ ok: false, code: 'nope', message: WIN_PATH }, 'request'), /^The restart couldn't be asked for/);
  for (const code of ['failed', 'packages-changed', 'not-owner', 'office-gone', 'nope']) {
    const m = publicMessage({ ok: false, code, message: `${WIN_PATH} ${TOKEN}` }, 'prepare');
    assert.ok(!m.includes('planted') && !m.includes('ghp_'), code);
  }
});

test('scrubPublic, the second guard in the projection: paths and secret shapes out; SHAs, names and plain words kept', () => {
  const text = `Moved ${WIN_PATH} and C:/x/y.ts, ${UNC_PATH}, ${POSIX_PATH} ~/secrets/k and /Users/a/b; https://user:pw@example.invalid/x; token=abc123; ${TOKEN}; ${'Z'.repeat(45)}; commit ${TIP}; Ada and Bo wait.`;
  const out = scrubPublic(text);
  assertClean([{ message: out } as unknown as ObservedUpdate]);
  for (const gone of ['C:/x', '~/secrets', '/Users/a', 'user:pw@', 'abc123', 'ZZZZZZZZZZ']) assert.ok(!out.includes(gone), gone);
  for (const kept of [TIP, 'Ada and Bo wait.', 'Moved', 'commit']) assert.ok(out.includes(kept), kept);
  const p = projectUpdate({ current: null, state: 'failed', offer: null, notOffered: { reason: 'error', message: `at ${POSIX_PATH}` }, sha: null, message: `in ${WIN_PATH} ${TOKEN}`, waitingOn: [], checkedAt: null })!;
  assertClean([p]);
});

// ── Restarting: the launcher's refused or failed restart (L8's record) ends it as failed ──

/** A launcher home with its update record, and a manual `every` timer: `tick()` runs the poll once. */
function restartRig(o: Parameters<typeof rig>[0] = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ao-upd-rec-'));
  const home = path.join(root, 'Icathos');
  mkdirSync(home);
  const timers: { ms: number; fn: () => void; live: boolean }[] = [];
  const every: UpdaterDeps['every'] = (ms, fn) => {
    const t = { ms, fn, live: true };
    timers.push(t);
    return () => void (t.live = false);
  };
  const r = rig({ ...o, home, every });
  const file = path.join(home, RECORD_FILE);
  const line = (rec: Record<string, unknown>) => appendFileSync(file, `${JSON.stringify(rec)}\n`);
  const launcher = (result: string, reason?: string, over: Record<string, unknown> = {}) =>
    line({ at: new Date().toISOString(), who: 'launcher', from: OLD, to: TIP, step: 'restart', result, ...(reason ? { reason } : {}), ...over });
  const live = () => timers.filter((t) => t.live);
  const tick = () => live().forEach((t) => t.fn());
  const restarting = async () => {
    await r.svc.check();
    r.svc.run(click({ when: 'now' }));
    await r.svc.settled();
    assert.equal(r.svc.status().state, 'restarting');
  };
  return { r, root, home, file, line, launcher, live, tick, restarting, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("Restarting: the launcher's refused restart (attached) ends it as failed with the launcher's words; busy() lets go, so it can be retried", async (t) => {
  const x = restartRig();
  t.after(x.cleanup);
  await x.restarting();
  assert.deepEqual(x.live().map((tm) => tm.ms), [RESTART_POLL_MS], 'one poll, every few seconds, only while restarting');
  x.tick(); // no record yet: still restarting
  assert.equal(x.r.svc.status().state, 'restarting');
  x.launcher('refused', LAUNCHER_ATTACHED_REFUSAL);
  x.tick();
  assert.deepEqual([x.r.svc.status().state, x.r.svc.status().message], ['failed', LAUNCHER_ATTACHED_REFUSAL]);
  assert.deepEqual(x.live(), [], 'the poll stopped once it left restarting');
  assert.equal(projectUpdate(x.r.svc.status())?.message, LAUNCHER_ATTACHED_REFUSAL, 'the feed carries it as is');
  // busy() released: a retry is accepted.
  assert.equal(x.r.svc.run(click({ when: 'now' })).code, 'accepted');
  await x.r.svc.settled();
  assert.equal(x.r.svc.status().state, 'restarting');
});

test("Restarting: a failed restart is failed with the launcher's fixed reason; ok changes nothing (the app is closing)", async (t) => {
  const failed = restartRig();
  t.after(failed.cleanup);
  await failed.restarting();
  failed.launcher('failed', "the app didn't close in time, so nothing was switched");
  failed.tick();
  assert.deepEqual([failed.r.svc.status().state, failed.r.svc.status().message], ['failed', "The Icathos launcher couldn't restart into ccccccc: the app didn't close in time, so nothing was switched."]);
  const refused = restartRig();
  t.after(refused.cleanup);
  await refused.restarting();
  refused.launcher('refused', 'the restart request is from before Icathos was opened');
  refused.tick();
  assert.equal(refused.r.svc.status().message, 'The Icathos launcher refused the restart into ccccccc: the restart request is from before Icathos was opened.');
  const ok = restartRig();
  t.after(ok.cleanup);
  await ok.restarting();
  ok.launcher('ok');
  ok.tick();
  assert.equal(ok.r.svc.status().state, 'restarting');
  assert.equal(ok.live().length, 1);
});

test('Restarting: an older line (before the request, or for another SHA, or not the restart step or not the launcher) is ignored', async (t) => {
  const x = restartRig();
  t.after(x.cleanup);
  x.launcher('refused', LAUNCHER_ATTACHED_REFUSAL, { at: '2000-01-01T00:00:00.000Z' }); // before the request
  await x.restarting();
  x.launcher('refused', LAUNCHER_ATTACHED_REFUSAL, { to: 'd'.repeat(40) });
  x.launcher('refused', LAUNCHER_ATTACHED_REFUSAL, { step: 'gate' });
  x.launcher('refused', LAUNCHER_ATTACHED_REFUSAL, { who: 'office' });
  x.launcher('refused', LAUNCHER_ATTACHED_REFUSAL, { at: 'not a time' });
  x.launcher('rolled-back', LAUNCHER_ATTACHED_REFUSAL);
  x.tick();
  assert.equal(x.r.svc.status().state, 'restarting');
});

test("Restarting: malformed lines are skipped, a last line still being written waits, and the reason is shown only when it's one of the launcher's", async (t) => {
  const x = restartRig();
  t.after(x.cleanup);
  await x.restarting();
  writeFileSync(x.file, 'not json\n{"who":\n[1,2]\nnull\n');
  const partial = JSON.stringify({ at: new Date().toISOString(), who: 'launcher', to: TIP, step: 'restart', result: 'failed', reason: "current.json couldn't be switched, so nothing was switched" });
  appendFileSync(x.file, partial.slice(0, 30));
  x.tick();
  assert.equal(x.r.svc.status().state, 'restarting', 'a partial line is not read yet');
  appendFileSync(x.file, `${partial.slice(30)}\n`);
  x.tick();
  assert.equal(x.r.svc.status().message, "The Icathos launcher couldn't restart into ccccccc: current.json couldn't be switched, so nothing was switched.");
  // Any other text in the record never reaches the feed.
  const odd = restartRig();
  t.after(odd.cleanup);
  await odd.restarting();
  odd.launcher('refused', 'C:\\Users\\Sky\\secret ghp_abcdefghijklmnopqrstuvwxyz0123\nnext line');
  odd.tick();
  assert.deepEqual([odd.r.svc.status().state, odd.r.svc.status().message], ['failed', 'The Icathos launcher refused the restart into ccccccc. The details are in the update record.']);
});

test('Restarting: no record file, or a folder where it should be, leaves it restarting; a huge record is read from its tail only', async (t) => {
  const none = restartRig();
  t.after(none.cleanup);
  await none.restarting();
  none.tick();
  assert.equal(none.r.svc.status().state, 'restarting');
  mkdirSync(none.file);
  none.tick();
  assert.equal(none.r.svc.status().state, 'restarting');
  const big = restartRig();
  t.after(big.cleanup);
  await big.restarting();
  writeFileSync(big.file, `${'x'.repeat(RECORD_TAIL_BYTES * 3)}\n`);
  big.launcher('failed', "the office didn't leave the port, so nothing was switched");
  big.tick();
  assert.equal(big.r.svc.status().state, 'failed');
});

test('readRecordTail: only the last bytes, and nothing again until the file changes; restartOutcomeOf drops a cut first line', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'ao-upd-tail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, RECORD_FILE);
  const seen = { sig: null as string | null };
  assert.equal(readRecordTail(file, seen), null, 'missing');
  writeFileSync(file, `${'a'.repeat(100)}\nlast\n`);
  assert.deepEqual(readRecordTail(file, seen, 10), { text: 'aaaa\nlast\n', partialStart: true });
  assert.equal(readRecordTail(file, seen, 10), null, 'unchanged: not read again');
  const rec = JSON.stringify({ at: '2030-01-01T00:00:00.000Z', who: 'launcher', to: TIP, step: 'restart', result: 'refused', reason: LAUNCHER_ATTACHED_REFUSAL });
  assert.equal(restartOutcomeOf(`${rec}\n`, TIP, 0, true), null, 'a cut first line is not trusted');
  assert.deepEqual(restartOutcomeOf(`${rec}\n`, TIP, 0), { result: 'refused', reason: LAUNCHER_ATTACHED_REFUSAL });
  assert.equal(restartOutcomeOf(`${rec}\n`, TIP, Date.parse('2030-01-01T00:00:00.001Z')), null, 'before the request');
});

test('Restarting: the poll stops when the service is stopped', async (t) => {
  const x = restartRig();
  t.after(x.cleanup);
  await x.restarting();
  assert.equal(x.live().length, 1);
  x.r.svc.stop();
  assert.deepEqual(x.live(), []);
});

test("the launcher's fixed reasons here are still the launcher's own (icathos/launcher/supervise.ts)", () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'icathos', 'launcher', 'supervise.ts'), 'utf8');
  const quoted = (s: string) => src.includes(`'${s}'`) || src.includes(`"${s}"`);
  assert.ok(quoted(LAUNCHER_ATTACHED_REFUSAL), 'ATTACHED_REFUSAL');
  const block = src.slice(src.indexOf('export const RESTART_REASONS'), src.indexOf('} as const;', src.indexOf('export const RESTART_REASONS')));
  const theirs = [...block.matchAll(/:\s*(?:'([^']*)'|"([^"]*)")/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual([...LAUNCHER_RESTART_REASONS].sort(), theirs.sort());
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
