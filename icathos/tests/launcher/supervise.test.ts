// The one-click launcher's restart (supervise.ts, L8) and its supervisor lock (fuzyb/agent-office#101, Reviewer C's
// minor). The restart runs end to end through the real entry (main.ts runLauncher) and the real stub (stub.ts launch,
// its gate and its rollback), on a stand-in clock, stand-in shells and a stand-in office that knows which shell's
// office holds the port: no Electron, no office, no network, no git, and every file in a temp launcher home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideOffice, type OfficeDecision } from '../../launcher/attach.js';
import type { LauncherConfig } from '../../launcher/config.js';
import { APP_READY_LINE, type OfficeAnswer } from '../../launcher/gate.js';
import { UNREADABLE_GRACE_MS } from '../../launcher/lock.js';
import { errorLine, MESSAGES, okLine, runLauncher, SUPERVISOR_FILE, takeSupervisor, type MainDeps } from '../../launcher/main.js';
import { appendRecord, launcherHome, readCurrent, readRecords, writeCurrent, type LauncherHome } from '../../launcher/release.js';
import { REQUEST_MAX_AGE_MS, restartRequestFile, writeRestartRequest } from '../../launcher/restart.js';
import { bannerFile, electronExe, GATE_STEP, launch, ROLLBACK_START_STEP, SHELL_QUIT_FOR_UPDATE_LINE, type ShellLine, type Started, type StubDeps } from '../../launcher/stub.js';
import { ATTACHED_REFUSAL, parseHolder, QUIT_MS, RESTART_REASONS, RESTART_STEP, takeSupervisorLock, type LockMachine } from '../../launcher/supervise.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
const T0 = Date.parse('2026-12-09T10:00:00.000Z');
const BOOT = T0 - 86_400_000;
const PORT = 4610;
const CONFIG: LauncherConfig = { officeHome: path.join('D', 'office-home'), port: PORT, node: path.join('C', 'nodejs', 'node.exe'), projectsDir: null };
/** Secret-shaped, so a leak would show: it is the request's `by`, which the launcher never writes anywhere. */
const SECRET_BY = `ghp_${'Z'.repeat(36)}`;
const short = (sha: string) => sha.slice(0, 7);

/** How a release behaves when it is started with its own office. */
interface Release {
  /** The office backend exits at once, and the shell with it. */
  exitsAtOnce?: boolean;
  /** The office never answers GET /api/version. */
  noVersion?: boolean;
  /** The renderer never sends app.ready. */
  noAppReady?: boolean;
}

class FakeShell implements Started {
  sent: string[] = [];
  stopped = false;
  backend: number | null = null;
  readySaid = false;
  startedAt = 0;
  private lines: ((l: string) => void)[] = [];
  private exits: ((c: number | null) => void)[] = [];
  private exited: number | null | undefined;
  constructor(readonly sha: string, readonly ownBackend: boolean, private readonly hooks: { send(s: FakeShell, line: ShellLine): void; stop(s: FakeShell): void }) {}
  onLine(cb: (l: string) => void) { this.lines.push(cb); }
  onExit(cb: (c: number | null) => void) { if (this.exited !== undefined) cb(this.exited); else this.exits.push(cb); }
  backendPid() { return this.backend; }
  send(line: ShellLine) {
    if (this.exited !== undefined) return false;
    this.sent.push(line);
    this.hooks.send(this, line);
    return true;
  }
  async stop() { this.stopped = true; this.hooks.stop(this); }
  say(line: string) { for (const cb of this.lines) cb(line); }
  exit(code: number | null) {
    if (this.exited !== undefined) return;
    this.exited = code;
    for (const cb of this.exits.splice(0)) cb(code);
  }
  get running() { return this.exited === undefined; }
}

interface Opts {
  decision?: OfficeDecision;
  releases?: Record<string, Release>;
  /** The shell quits when asked to (default yes). */
  quits?: boolean;
  /** Its office stays on the port after the shell quits (it can't be stopped). */
  officeOutlives?: boolean;
  /** Its office leaves the port this long after the shell quits. */
  lingerMs?: number;
  /** The cache clone's main tip (default NEW). */
  tip?: string | null;
  /** Releases staged in releases\ (default OLD and NEW), and those with their Electron program (default the same). */
  staged?: string[];
  electron?: string[];
  /** Whether NEW's build and self-test passed in the record (default yes). */
  built?: boolean;
  clockStart?: number;
}

interface Office { owner: FakeShell | 'other'; sha: string; leavesAt?: number }

function rig(t: { after(fn: () => void): void }, o: Opts = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-supervise-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home: LauncherHome = launcherHome(path.join(root, 'LocalAppData'));
  const launcherDir = path.join(home.home, 'launcher');
  mkdirSync(launcherDir, { recursive: true });
  const staged = o.staged ?? [OLD, NEW];
  for (const sha of staged) mkdirSync(path.join(home.releasesDir, sha), { recursive: true });
  for (const sha of o.electron ?? staged) {
    mkdirSync(path.dirname(electronExe(home.releasesDir, sha)), { recursive: true });
    writeFileSync(electronExe(home.releasesDir, sha), '');
  }
  writeCurrent(home.currentFile, { sha: OLD, previous: null, at: new Date(T0 - 3_600_000).toISOString() });
  if (o.built ?? true) appendRecord(home.recordFile, { who: 'icathos-update', from: OLD, to: NEW, step: 'build-and-test', result: 'ok' }, () => T0 - 60_000);

  const clock = { now: o.clockStart ?? T0 };
  const shells: FakeShell[] = [];
  const events: string[] = [];
  const logs: string[] = [];
  const lines: string[] = [];
  const ticks: (() => void)[] = [];
  const releases = o.releases ?? {};
  let heldSeen = false;
  // The attached office (started outside this launcher) runs OLD before anything starts.
  let office: Office | null = o.decision?.kind === 'attach' ? { owner: 'other', sha: OLD } : null;

  const curSha = () => {
    try {
      return readCurrent(home.currentFile)?.sha ?? null;
    } catch {
      return null;
    }
  };
  const hooks = {
    send(s: FakeShell, line: ShellLine) {
      events.push(line === SHELL_QUIT_FOR_UPDATE_LINE ? 'quit' : 'focus');
      if (line !== SHELL_QUIT_FOR_UPDATE_LINE || o.quits === false) return;
      queueMicrotask(() => {
        s.exit(0);
        events.push(`exit ${short(s.sha)}`);
        if (office?.owner === s && !o.officeOutlives) office.leavesAt = clock.now + (o.lingerMs ?? 0);
      });
    },
    stop(s: FakeShell) {
      events.push(`stop ${short(s.sha)}`);
      if (office?.owner === s) office = null;
    },
  };
  const get = async (p: '/api/health' | '/api/version'): Promise<OfficeAnswer> => {
    if (office?.leavesAt !== undefined && clock.now >= office.leavesAt) office = null;
    if (!office) return null;
    if (office.leavesAt !== undefined && !heldSeen) {
      heldSeen = true;
      events.push(`port still held, current ${short(curSha() ?? '?')}`);
    }
    const rel = releases[office.sha] ?? {};
    if (p === '/api/health') return { status: 200, body: JSON.stringify({ ok: true }) };
    return rel.noVersion ? { status: 404, body: '{}' } : { status: 200, body: JSON.stringify({ sha: office.sha }) };
  };
  const sleep = async (ms: number) => {
    clock.now += ms;
    const s = shells[shells.length - 1];
    if (s && s.running && !s.readySaid && office?.owner === s && !releases[s.sha]?.noAppReady && clock.now - s.startedAt >= 2_000) {
      s.readySaid = true;
      s.say(APP_READY_LINE);
    }
  };
  const start = (sha: string, ownBackend?: boolean): Started => {
    const s = new FakeShell(sha, ownBackend === true, hooks);
    s.startedAt = clock.now;
    shells.push(s);
    events.push(`start ${short(sha)}${ownBackend ? ' (own office)' : ''}, current ${short(curSha() ?? '?')}`);
    const attachStart = o.decision?.kind === 'attach' && ownBackend !== true;
    if (!attachStart) {
      s.backend = 4242 + shells.length;
      if (releases[sha]?.exitsAtOnce) s.exit(1);
      else if (office === null) office = { owner: s, sha };
    }
    return s;
  };
  const tip: { value: string | null; once: (() => void) | null } = { value: o.tip === undefined ? NEW : o.tip, once: null };
  const deps: MainDeps = {
    launcherDir,
    env: { PATH: 'p' },
    readConfig: () => ({ ok: true, config: CONFIG }),
    decide: async () => o.decision ?? { kind: 'spawn' },
    stubDeps: (h: LauncherHome): StubDeps => ({ home: h, start, gate: { now: () => clock.now, sleep, get }, now: () => clock.now }),
    launch,
    say: (line) => void lines.push(line),
    log: (line) => void logs.push(line),
    pid: 1111,
    pidRuns: (pid) => pid === 1111,
    boot: () => BOOT,
    now: () => clock.now,
    sleep,
    exists: (file) => existsSync(file),
    every: (_ms, fn) => {
      ticks.push(fn);
      return () => void ticks.splice(ticks.indexOf(fn), 1);
    },
    tip: async () => {
      const once = tip.once;
      tip.once = null;
      once?.();
      return tip.value;
    },
  };
  const records = () => readRecords(home.recordFile).map((r) => [r.step, r.result, r.from, r.to, r.reason ?? null]);
  const restartRecords = () => records().filter((r) => r[0] === RESTART_STEP);
  return {
    root, home, deps, clock, shells, events, logs, lines, tip, records, restartRecords, curSha,
    get office() { return office; },
    tick: () => { for (const fn of [...ticks]) fn(); },
    /** Write a restart request for `sha`, dated `at` (default now). */
    request: (sha = NEW, at = clock.now) => writeRestartRequest(home.home, { sha, by: SECRET_BY }, () => at),
    last: () => shells[shells.length - 1]!,
  };
}

/** Let everything that is ready run (the stand-in clock makes every wait instant). */
async function settle(rounds = 50): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

/** Start the launcher and wait until it is resident for the app it opened. */
async function open(r: ReturnType<typeof rig>): Promise<{ run: Promise<number> }> {
  const run = runLauncher(r.deps);
  await settle();
  assert.deepEqual(r.lines, [okLine('started')], 'one handshake line, and the app is open');
  return { run };
}

const opts = { timeout: 30_000 };

// ── A valid request ──────────────────────────────────────────────────────────────

test('a valid request: quit line, the shell exits, the port frees, then the switch, then the gated start; kept and recorded', opts, async (t) => {
  const r = rig(t, { lingerMs: 3_000 });
  const { run } = await open(r);
  const first = r.last();
  r.request();
  r.tick();
  await settle();

  assert.deepEqual(first.sent, [SHELL_QUIT_FOR_UPDATE_LINE], 'asked to quit over its stdin, once');
  assert.equal(first.stopped, false, 'asked, never stopped');
  assert.deepEqual(r.events, [
    'start aaaaaaa, current aaaaaaa',
    'quit',
    'exit aaaaaaa',
    'port still held, current aaaaaaa', // the switch waits while the old office still holds the port
    'start bbbbbbb (own office), current bbbbbbb', // switched first, then started through the gate with its own office
  ]);
  assert.deepEqual(readCurrent(r.home.currentFile)?.previous, OLD);
  assert.deepEqual(r.restartRecords(), [[RESTART_STEP, 'ok', OLD, NEW, null]]);
  assert.deepEqual(r.records().at(-1), [GATE_STEP, 'ok', OLD, NEW, null], 'the gate passed and kept it');
  assert.equal(existsSync(restartRequestFile(r.home.home)), false, 'the request is used up');
  assert.equal(existsSync(bannerFile(r.home.home)), false);

  // Still resident, now for the new release: focus reaches it, and closing it ends the run.
  writeFileSync(path.join(r.home.home, 'focus.request'), '{}');
  r.tick();
  assert.deepEqual(r.last().sent, ['ICATHOS_FOCUS']);
  r.last().exit(0);
  assert.equal(await run, 0);
  assert.equal(existsSync(path.join(r.home.home, SUPERVISOR_FILE)), false, 'the supervisor lock is released');
  assert.ok(r.logs.some((l) => l === 'restart into bbbbbbb: asking the app to close'));
});

// ── Each invalid request: ignored and recorded ───────────────────────────────────

interface Bad {
  name: string;
  opts?: Opts;
  /** Make the request (default: a valid-looking one for NEW, dated now). */
  write?: (r: ReturnType<typeof rig>) => void;
  reason: string;
  /** The SHA the record names as `to` (default NEW). */
  to?: string | null;
  /** The SHA the record names as `from` (default OLD). */
  from?: string | null;
}

const BAD: Bad[] = [
  { name: 'not a request at all', write: (r) => writeFileSync(restartRequestFile(r.home.home), '{"sha":"nope"}'), reason: RESTART_REASONS.unreadable, to: null },
  {
    name: 'too old',
    write: (r) => {
      r.clock.now += REQUEST_MAX_AGE_MS + 1_000; // the app has been open a while; the request is from its start
      r.request(NEW, T0);
    },
    reason: 'the request is too old',
  },
  { name: 'dated in the future', write: (r) => r.request(NEW, r.clock.now + 3_600_000), reason: 'the request is dated in the future' },
  { name: 'from before this launcher started', write: (r) => r.request(NEW, T0 - 1_000), reason: RESTART_REASONS.beforeStart },
  { name: 'the running release', write: (r) => r.request(OLD), reason: 'that version is already running', to: OLD },
  { name: "not main's tip", opts: { tip: OTHER }, reason: "it isn't main's latest commit" },
  { name: "main's tip unreadable", opts: { tip: null }, reason: "main's latest commit couldn't be read" },
  {
    name: 'rolled back before',
    write: (r) => {
      appendRecord(r.home.recordFile, { who: 'launcher', from: OLD, to: NEW, step: GATE_STEP, result: 'rolled-back', reason: 'exited' }, () => T0 - 30_000);
      r.request();
    },
    reason: 'that version rolled back before',
  },
  { name: 'not staged', opts: { staged: [OLD] }, reason: "that version isn't staged" },
  { name: 'no passed build and self-test', opts: { built: false }, reason: "that version's build and self-test haven't passed" },
  {
    name: 'a passed build from before the running release was switched to',
    opts: { built: false },
    write: (r) => {
      appendRecord(r.home.recordFile, { who: 'icathos-update', from: OLD, to: NEW, step: 'build-and-test', result: 'ok' }, () => T0 - 7_200_000);
      r.request();
    },
    reason: "that version's build and self-test haven't passed",
  },
  { name: 'staged without its Electron program', opts: { electron: [OLD] }, reason: RESTART_REASONS.noElectron },
  {
    name: "current.json can't be read",
    write: (r) => {
      writeFileSync(r.home.currentFile, 'not json');
      r.request();
    },
    reason: RESTART_REASONS.noCurrent,
    from: null,
  },
];

for (const bad of BAD) {
  test(`an invalid request (${bad.name}): ignored, recorded and removed; nothing is quit or switched`, opts, async (t) => {
    const r = rig(t, bad.opts);
    const { run } = await open(r);
    (bad.write ?? ((rr) => rr.request()))(r);
    const before = readFileSync(r.home.currentFile, 'utf8');
    r.tick();
    await settle();
    assert.deepEqual(r.restartRecords(), [[RESTART_STEP, 'refused', bad.from === undefined ? OLD : bad.from, bad.to === undefined ? NEW : bad.to, bad.reason]]);
    assert.deepEqual(r.last().sent, [], 'the app is not asked to quit');
    assert.equal(r.shells.length, 1, 'nothing else is started');
    assert.equal(readFileSync(r.home.currentFile, 'utf8'), before, 'current.json untouched');
    assert.equal(existsSync(restartRequestFile(r.home.home)), false, 'the request is removed');
    assert.ok(r.logs.includes(`restart request refused: ${bad.reason}`));
    r.tick();
    await settle();
    assert.equal(r.restartRecords().length, 1, 'judged once');
    r.last().exit(0);
    assert.equal(await run, 0);
  });
}

test('something that is not a file where the request goes: refused once, not at every tick', opts, async (t) => {
  const r = rig(t);
  const { run } = await open(r);
  mkdirSync(restartRequestFile(r.home.home));
  for (let i = 0; i < 3; i++) {
    r.tick();
    await settle();
  }
  assert.deepEqual(r.restartRecords(), [[RESTART_STEP, 'refused', OLD, null, RESTART_REASONS.unreadable]]);
  assert.deepEqual(r.last().sent, []);
  r.last().exit(0);
  assert.equal(await run, 0);
});

test('a newer request that arrives while one is judged is left for its own turn, then judged', opts, async (t) => {
  const r = rig(t, { tip: OTHER });
  const { run } = await open(r);
  r.request(OLD); // refused: already running
  r.tip.once = () => r.request(); // a newer one replaces it while the first is being judged (main's tip is read)
  r.tick();
  await settle();
  assert.equal(r.restartRecords().length, 1);
  assert.ok(existsSync(restartRequestFile(r.home.home)), 'the newer request is not removed with the old one');
  r.tick();
  await settle();
  assert.deepEqual(r.restartRecords().map((x) => x[4]), ['that version is already running', "it isn't main's latest commit"]);
  r.last().exit(0);
  assert.equal(await run, 0);
});

// ── Attached: never switched ─────────────────────────────────────────────────────

test("attached mode never switches: refused with the design's words, recorded for the office and panel, nothing quit", opts, async (t) => {
  const r = rig(t, { decision: { kind: 'attach', pid: 77, instance: '0'.repeat(32), version: OLD } });
  const { run } = await open(r);
  assert.equal(r.last().ownBackend, false, 'opened on the running office, with no office of its own');
  r.request();
  r.tick();
  await settle();
  assert.equal(ATTACHED_REFUSAL, 'This office was started outside Icathos. Close it when idle, open Icathos, then update.');
  assert.deepEqual(r.restartRecords(), [[RESTART_STEP, 'refused', OLD, NEW, ATTACHED_REFUSAL]]);
  assert.deepEqual(r.last().sent, [], 'the app is not asked to quit');
  assert.equal(r.shells.length, 1);
  assert.equal(readCurrent(r.home.currentFile)?.sha, OLD, 'never switched');
  assert.equal(r.office?.owner, 'other', 'the attached office is untouched');
  assert.equal(existsSync(restartRequestFile(r.home.home)), false);
  r.last().exit(0);
  assert.equal(await run, 0);
  assert.equal(r.office?.owner, 'other', 'closing the app leaves the attached office running');
});

// ── A shell crash ────────────────────────────────────────────────────────────────

test('a shell crash with a live backend kills nothing: the launcher leaves, the office stays, and the next click attaches', opts, async (t) => {
  const r = rig(t);
  const { run } = await open(r);
  const shell = r.last();
  assert.ok(shell.backendPid() !== null, 'the shell had reported its backend');
  shell.exit(1); // a crash: no quit was asked
  assert.equal(await run, 0);
  assert.equal(shell.stopped, false, 'nothing is stopped');
  assert.ok(r.office && r.office.owner === shell, 'its office still holds the port');
  assert.deepEqual(r.events.filter((e) => e.startsWith('stop')), []);
  assert.equal(readCurrent(r.home.currentFile)?.sha, OLD);
  assert.deepEqual(r.restartRecords(), []);
  assert.equal(existsSync(path.join(r.home.home, SUPERVISOR_FILE)), false, 'the lock is released for the next click');
  assert.ok(r.logs.includes('the app closed (exit 1)'));

  // The next click: that office answers with the instance its run file names, from a live pid: attach.
  const instance = 'f'.repeat(32);
  const decision = await decideOffice({
    port: PORT,
    readRun: () => JSON.stringify({ pid: shell.backendPid(), port: PORT, instance, startedAt: new Date(T0).toISOString() }),
    health: async () => ({ status: 200, body: JSON.stringify({ ok: true, instance }) }),
    version: async () => ({ status: 200, body: JSON.stringify({ sha: OLD }) }),
    portTaken: async () => true,
    pidRuns: (pid) => pid === shell.backendPid(),
    now: () => r.clock.now,
    sleep: async () => {},
  });
  assert.equal(decision.kind, 'attach');
});

// ── The quit or the port doesn't come ────────────────────────────────────────────

test("an app that doesn't close in time: recorded, nothing switched, nothing stopped; still resident", opts, async (t) => {
  const r = rig(t, { quits: false });
  const { run } = await open(r);
  r.request();
  r.tick();
  await settle();
  assert.deepEqual(r.restartRecords(), [[RESTART_STEP, 'failed', OLD, NEW, RESTART_REASONS.notClosed]]);
  assert.ok(r.clock.now - T0 >= QUIT_MS, 'waited the full time');
  assert.equal(r.last().stopped, false);
  assert.equal(r.shells.length, 1);
  assert.equal(readCurrent(r.home.currentFile)?.sha, OLD);
  r.last().exit(0);
  assert.equal(await run, 0);
});

test("an office that outlives its shell: nothing switched or stopped, a banner for the next start, and the launcher leaves", opts, async (t) => {
  const r = rig(t, { officeOutlives: true });
  const { run } = await open(r);
  const shell = r.last();
  r.request();
  r.tick();
  await settle();
  assert.equal(await run, 1);
  assert.deepEqual(r.restartRecords(), [[RESTART_STEP, 'failed', OLD, NEW, RESTART_REASONS.portBusy]]);
  assert.equal(shell.stopped, false, 'the office is not stopped');
  assert.equal(r.shells.length, 1, 'nothing is started on a busy port');
  assert.equal(readCurrent(r.home.currentFile)?.sha, OLD, 'never switched');
  const banner = JSON.parse(readFileSync(bannerFile(r.home.home), 'utf8')) as { text: string };
  assert.match(banner.text, /didn't stop, so nothing was switched/);
  assert.equal(existsSync(path.join(r.home.home, SUPERVISOR_FILE)), false);
});

// ── U-3's three failing releases, end to end through the supervisor ──────────────

const FAILING: [string, Release, string][] = [
  ['its backend exits at once', { exitsAtOnce: true }, 'exited'],
  ['it never answers /api/version', { noVersion: true }, 'no-version'],
  ['its renderer never sends app.ready', { noAppReady: true }, 'no-app-ready'],
];

for (const [name, release, reason] of FAILING) {
  test(`U-3 through the supervisor (${name}): switched, gated, rolled back by itself, and resident for the previous release`, opts, async (t) => {
    const r = rig(t, { releases: { [NEW]: release } });
    const { run } = await open(r);
    r.request();
    r.tick();
    await settle();

    assert.deepEqual(readCurrent(r.home.currentFile)?.sha, OLD, 'back on the previous release');
    assert.equal(readCurrent(r.home.currentFile)?.previous, null);
    assert.deepEqual(r.records().slice(1), [
      [RESTART_STEP, 'ok', OLD, NEW, null],
      [GATE_STEP, 'rolled-back', OLD, NEW, reason],
      [ROLLBACK_START_STEP, 'ok', NEW, OLD, null],
    ]);
    assert.deepEqual(r.shells.map((s) => [short(s.sha), s.ownBackend]), [['aaaaaaa', false], ['bbbbbbb', true], ['aaaaaaa', true]]);
    assert.ok(existsSync(bannerFile(r.home.home)), 'the rollback banner is there for the app to show');

    // The failed release isn't restarted into again.
    r.request();
    r.tick();
    await settle();
    assert.deepEqual(r.restartRecords().at(-1), [RESTART_STEP, 'refused', OLD, NEW, 'that version rolled back before']);
    assert.deepEqual(r.last().sent, []);

    r.last().exit(0);
    assert.equal(await run, 0);
  });
}

// ── Security ─────────────────────────────────────────────────────────────────────

test('the record, the log and the banner hold SHAs, steps, results and fixed reasons: no name, path or secret', opts, async (t) => {
  const r = rig(t, { releases: { [NEW]: { noVersion: true } } });
  const { run } = await open(r);
  r.request();
  r.tick();
  await settle();
  r.request(NEW, r.clock.now - REQUEST_MAX_AGE_MS - 1);
  r.tick();
  await settle();
  r.last().exit(0);
  await run;
  const recordText = readFileSync(r.home.recordFile, 'utf8');
  const all = [recordText, r.logs.join('\n'), readFileSync(bannerFile(r.home.home), 'utf8')].join('\n');
  assert.ok(!all.includes(SECRET_BY), "the request's name is never written");
  assert.ok(!all.includes(r.root), 'no local path');
  for (const line of recordText.trim().split('\n')) {
    for (const key of Object.keys(JSON.parse(line))) assert.ok(['at', 'who', 'from', 'to', 'step', 'result', 'reason', 'exit'].includes(key), key);
  }
});

test('supervise.ts never stops a process, never reads the desktop proof, and serves nothing', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(path.join(here, '..', '..', 'launcher', 'supervise.ts'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  for (const banned of [/desktop-proof/i, /process\.kill/, /taskkill/i, /\.stop\(/, /createServer/, /listen\(/, /spawn\(/]) assert.doesNotMatch(src, banned);
});

// ── The supervisor lock (fuzyb/agent-office#101, Reviewer C's minor) ─────────────

const lockDir = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-suplock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const machine = (pid: number, over: Partial<LockMachine> = {}): LockMachine => ({ pid, pidRuns: (p) => p === pid, boot: () => BOOT, now: () => Date.now(), ...over });
const holderText = (pid: number, at = T0) => `${JSON.stringify({ pid, boot: BOOT, at })}\n`;

test('race 1: a lock still being written (empty or half written) is a live holder\'s: never unlinked, never taken', (t) => {
  for (const partial of ['', '{"pid":43']) {
    const dir = lockDir(t);
    const file = path.join(dir, SUPERVISOR_FILE);
    writeFileSync(file, partial);
    assert.equal(takeSupervisorLock(file, machine(1234)), 'held', JSON.stringify(partial));
    assert.equal(takeSupervisor(dir, machine(1234)), 'held', `main.ts takeSupervisor uses the same rules (${JSON.stringify(partial)})`);
    assert.equal(readFileSync(file, 'utf8'), partial, 'left exactly as it was');
    assert.deepEqual(readdirSync(dir), [SUPERVISOR_FILE], 'nothing moved aside');
  }
});

test('race 1, end to end: a second click finding a lock mid-write leaves it alone and says Icathos is starting', opts, async (t) => {
  const r = rig(t, { clockStart: Date.now() });
  const file = path.join(r.home.home, SUPERVISOR_FILE);
  writeFileSync(file, '');
  assert.equal(await runLauncher(r.deps), 1);
  assert.deepEqual(r.lines, [errorLine(MESSAGES.startingAlready)]);
  assert.equal(readFileSync(file, 'utf8'), '', "the writer's lock is untouched");
  assert.equal(r.shells.length, 0, 'nothing started');
});

test('an unreadable lock that is old, or stamped well in the future, is stale and taken over', (t) => {
  const dir = lockDir(t);
  const file = path.join(dir, SUPERVISOR_FILE);
  writeFileSync(file, '');
  const old = (Date.now() - UNREADABLE_GRACE_MS - 5_000) / 1000;
  utimesSync(file, old, old);
  assert.equal(takeSupervisorLock(file, machine(1234)), 'mine');
  assert.equal(parseHolder(readFileSync(file, 'utf8'))?.pid, 1234);
  // A clock behind the file's stamp by more than the boot slack (lock.ts's "taken in the future"): stale, so a clock
  // that jumped back can't lock Icathos out until it catches up.
  writeFileSync(file, '');
  assert.equal(takeSupervisorLock(file, machine(5678, { now: () => 5_000_000 })), 'mine');
  assert.equal(parseHolder(readFileSync(file, 'utf8'))?.pid, 5678);
});

test("race 2: two launchers judge the same stale lock; the one that finds a fresh lock there backs off and puts it back", (t) => {
  for (const replace of ['in place', 'as a new file'] as const) {
    const dir = lockDir(t);
    const file = path.join(dir, SUPERVISOR_FILE);
    writeFileSync(file, holderText(4321));
    const fresh = holderText(5555, T0 + 1);
    // Launcher B judges the old lock stale (its pid is gone); right then, launcher A takes it over with a fresh one.
    const b = takeSupervisorLock(file, machine(1234, {
      pidRuns: (p) => {
        if (p === 4321) {
          if (replace === 'as a new file') unlinkSync(file);
          writeFileSync(file, fresh);
        }
        return p === 1234 || p === 5555;
      },
    }));
    assert.equal(b, 'held', `${replace}: B backs off`);
    assert.equal(readFileSync(file, 'utf8'), fresh, `${replace}: A's fresh lock stands, as it was`);
    assert.deepEqual(readdirSync(dir), [SUPERVISOR_FILE], `${replace}: nothing left aside`);
  }
  // One after the other on a stale lock: the first takes it, the second finds a live holder.
  const dir = lockDir(t);
  const file = path.join(dir, SUPERVISOR_FILE);
  writeFileSync(file, holderText(4321));
  const live = (p: number) => p === 1111 || p === 2222;
  assert.equal(takeSupervisorLock(file, machine(1111, { pidRuns: live })), 'mine');
  assert.equal(takeSupervisorLock(file, machine(2222, { pidRuns: live })), 'held');
  assert.equal(parseHolder(readFileSync(file, 'utf8'))?.pid, 1111);
});

test('a live holder is never taken, however old its lock (the app may stay open for days); one from before a reboot is', (t) => {
  const dir = lockDir(t);
  const file = path.join(dir, SUPERVISOR_FILE);
  writeFileSync(file, holderText(4321, T0 - 30 * 86_400_000));
  assert.equal(takeSupervisorLock(file, machine(1234, { pidRuns: () => true })), 'held');
  writeFileSync(file, `${JSON.stringify({ pid: 4321, boot: BOOT - 86_400_000, at: T0 })}\n`);
  assert.equal(takeSupervisorLock(file, machine(1234, { pidRuns: () => true })), 'mine');
  // An older launcher's lock (boot unrounded) still reads as a holder.
  assert.deepEqual(parseHolder(JSON.stringify({ pid: 9, boot: BOOT + 0.25, at: 1 })), { pid: 9, boot: BOOT + 0.25, at: 1 });
});
