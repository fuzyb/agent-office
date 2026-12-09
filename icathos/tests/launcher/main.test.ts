// The one-click launcher's entry (main.ts, L4): one handshake line, the supervisor lock, a second click's focus, the
// attach decision passed on, and every launch outcome. First on stand-ins in a temp launcher home (no office, no
// Electron), then the real entry as a process, in a temp `...\Icathos\launcher` folder, with no release installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OfficeDecision } from '../../launcher/attach.js';
import type { ConfigResult, LauncherConfig } from '../../launcher/config.js';
import {
  errorLine, FOCUS_ACK_MS, FOCUS_REQUEST_FILE, fileLog, HANDSHAKE, homeOf, LOG_FILE, MESSAGE_MAX, MESSAGES, okLine, releaseSupervisor, runLauncher,
  SUPERVISOR_FILE, takeSupervisor, type MainDeps,
} from '../../launcher/main.js';
import type { LauncherHome } from '../../launcher/release.js';
import { electronExe, SHELL_FOCUS_LINE, type LaunchOutcome, type ShellLine, type ShellOptions, type SpawnFailure, type Started, type StubDeps } from '../../launcher/stub.js';
import { freePort } from './world.js';

const SHA = 'e'.repeat(40);
const CONFIG: LauncherConfig = { officeHome: path.join('D', 'office-home'), port: 4610, node: path.join('C', 'nodejs', 'node.exe'), projectsDir: null };
const BOOT = 1_700_000_000_000;

/** A stand-in shell: records what it is sent; exits when told to. */
class Shell implements Started {
  sent: string[] = [];
  private exits: ((c: number | null) => void)[] = [];
  private code: number | null | undefined;
  onLine() {}
  onExit(cb: (c: number | null) => void) { if (this.code !== undefined) cb(this.code); else this.exits.push(cb); }
  backendPid() { return null; }
  async stop() {}
  send(line: ShellLine) { this.sent.push(line); return true; }
  exit(code: number | null) { this.code = code; for (const cb of this.exits) cb(code); }
}

interface Rig {
  root: string;
  launcherDir: string;
  homeDir: string;
  deps: MainDeps;
  lines: string[];
  logs: string[];
  options: Omit<ShellOptions, 'releasesDir'>[];
  decided: number;
  launched: number;
  ticks: (() => void)[];
}

/**
 * A temp `<root>\LocalAppData\Icathos\launcher` folder, and stand-ins for everything outward. `launch` decides what
 * the stub does with the (wrapped) deps it is given.
 */
function rig(t: { after(fn: () => void): void }, o: {
  config?: ConfigResult;
  decision?: OfficeDecision;
  launch?: (d: StubDeps, r: Rig) => Promise<LaunchOutcome>;
  runs?: (pid: number) => boolean;
  sleep?: (ms: number, r: Rig) => void;
  launcherDir?: (root: string) => string;
  /** Whether a file is there (default: every release has its Electron). */
  exists?: (file: string) => boolean;
  /** The stand-in shell each start makes (default: one that can't tell whether it spawned). */
  shell?: () => Started;
} = {}): Rig {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-main-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launcherDir = o.launcherDir ? o.launcherDir(root) : path.join(root, 'LocalAppData', 'Icathos', 'launcher');
  mkdirSync(launcherDir, { recursive: true });
  const clock = { now: 5_000_000 };
  const r: Rig = { root, launcherDir, homeDir: path.dirname(launcherDir), deps: undefined as unknown as MainDeps, lines: [], logs: [], options: [], decided: 0, launched: 0, ticks: [] };
  r.deps = {
    launcherDir,
    env: { PATH: 'p' },
    readConfig: () => o.config ?? { ok: true, config: CONFIG },
    decide: async () => {
      r.decided++;
      return o.decision ?? { kind: 'spawn' };
    },
    stubDeps: (home: LauncherHome, opts) => {
      r.options.push(opts);
      return { home, start: () => (o.shell ? o.shell() : new Shell()), gate: { now: () => clock.now, sleep: async () => {}, get: async () => null }, now: () => clock.now };
    },
    launch: async (d) => {
      r.launched++;
      return o.launch ? o.launch(d, r) : { kind: 'no-release', message: 'none' };
    },
    say: (line) => void r.lines.push(line),
    log: (line) => void r.logs.push(line),
    pid: 1111,
    pidRuns: o.runs ?? ((pid) => pid === 1111),
    boot: () => BOOT,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
      o.sleep?.(ms, r);
    },
    every: (_ms, fn) => {
      r.ticks.push(fn);
      return () => void r.ticks.splice(r.ticks.indexOf(fn), 1);
    },
    exists: o.exists ?? (() => true),
  };
  return r;
}

/** A launch that starts the release (as the stub does) and stays open until `close` is called. */
function opens(sha = SHA) {
  let close: (code: number) => void = () => {};
  const launch = async (d: StubDeps): Promise<LaunchOutcome> => {
    const child = d.start(sha);
    close = (code) => (child as Shell).exit(code);
    return { kind: 'started', sha, child };
  };
  return { launch, close: (code = 0) => close(code) };
}

const supervisorFile = (r: Rig) => path.join(r.homeDir, SUPERVISOR_FILE);

// ── One handshake line ───────────────────────────────────────────────────────────

test('a launch that starts the app: one line, "ok started", the moment the release is started; resident until the app closes', async (t) => {
  const o = opens();
  const r = rig(t, { launch: async (d) => {
    const out = await o.launch(d);
    queueMicrotask(() => o.close(0));
    return out;
  } });
  assert.equal(await runLauncher(r.deps), 0);
  assert.deepEqual(r.lines, [okLine('started')]);
  assert.equal(existsSync(supervisorFile(r)), false, 'the supervisor lock is released when the app closes');
  assert.ok(r.logs.some((l) => /the app closed/.test(l)));
});

test('the handshake comes at the start, not after the gate: a gated launch says "ok started" before its verdict', async (t) => {
  let saidBeforeVerdict: string[] = [];
  const r = rig(t, { launch: async (d, rr) => {
    const child = d.start(SHA, true);
    saidBeforeVerdict = [...rr.lines];
    (child as Shell).exit(0);
    return { kind: 'kept', sha: SHA, child };
  } });
  assert.equal(await runLauncher(r.deps), 0);
  assert.deepEqual(saidBeforeVerdict, [okLine('started')]);
  assert.deepEqual(r.lines, [okLine('started')], 'and only once');
});

const failures: [string, Parameters<typeof rig>[1], string][] = [
  ['launcher.json is bad', { config: { ok: false, message: '"port" must be a whole number from 1024 to 65535.' } }, '"port" must be a whole number from 1024 to 65535.'],
  ['the office on the port is not this one', { decision: { kind: 'refuse', reason: 'foreign', message: "Port 4610 is in use by an office that isn't your Icathos office. Nothing was started." } }, "Port 4610 is in use by an office that isn't your Icathos office. Nothing was started."],
  ['no release is installed', { launch: async () => ({ kind: 'no-release', message: 'No release is installed yet.' }) }, MESSAGES.noRelease],
  ['a new release whose port never freed', { launch: async () => ({ kind: 'port-busy', sha: SHA }) }, MESSAGES.portBusy(4610)],
];
for (const [name, o, message] of failures) {
  test(`nothing usable started (${name}): one error line for the owner, exit 1, lock released`, async (t) => {
    const r = rig(t, o);
    assert.equal(await runLauncher(r.deps), 1);
    assert.deepEqual(r.lines, [`${HANDSHAKE} error ${message}`]);
    assert.equal(existsSync(supervisorFile(r)), false);
  });
}

test('a refusal starts nothing: the stub is never asked', async (t) => {
  const r = rig(t, { decision: { kind: 'refuse', reason: 'port-taken', message: 'Port 4610 is in use by another program. Nothing was started.' } });
  await runLauncher(r.deps);
  assert.equal(r.launched, 0);
  assert.deepEqual(r.options, []);
});

test('a launcher outside an Icathos folder refuses before reading anything else', async (t) => {
  const r = rig(t, { launcherDir: (root) => path.join(root, 'Elsewhere', 'launcher') });
  assert.equal(await runLauncher(r.deps), 1);
  assert.deepEqual(r.lines, [errorLine(MESSAGES.notInstalled)]);
  assert.equal(r.decided, 0);
});

test('busy (another launcher is gating) and handed off: ok, and nothing waits', async (t) => {
  const busy = rig(t, { launch: async () => ({ kind: 'busy' }) });
  assert.equal(await runLauncher(busy.deps), 0);
  assert.deepEqual(busy.lines, [okLine('busy')]);
  const handed = rig(t, { launch: async (d) => {
    d.start(SHA, true);
    return { kind: 'handed-off', sha: SHA };
  } });
  assert.equal(await runLauncher(handed.deps), 0);
  assert.deepEqual(handed.lines, [okLine('started')], 'the start was already said; the hand-off adds no second line');
});

test('a rollback whose previous release could not be started: exit 1, the banner is in the log; one handshake line only', async (t) => {
  const banner = "The update to eeeeeee didn't start (the office didn't answer). You're back on aaaaaaa. The failed version's office was still running, so aaaaaaa wasn't started: close Icathos, then open it again.";
  const r = rig(t, { launch: async (d) => {
    d.start(SHA, true);
    return { kind: 'rolled-back', from: SHA, to: 'a'.repeat(40), reason: 'no-health', banner, child: null, previousOk: false };
  } });
  assert.equal(await runLauncher(r.deps), 1);
  assert.deepEqual(r.lines, [okLine('started')]);
  assert.ok(r.logs.some((l) => l.includes("close Icathos, then open it again")));
});

test('a rollback that started the previous release stays resident for it', async (t) => {
  const r = rig(t, { launch: async (d) => {
    d.start(SHA, true);
    const prev = d.start('a'.repeat(40), true) as Shell;
    queueMicrotask(() => prev.exit(0));
    return { kind: 'rolled-back', from: SHA, to: 'a'.repeat(40), reason: 'exited', banner: 'b', child: prev, previousOk: true };
  } });
  assert.equal(await runLauncher(r.deps), 0);
});

// ── What the stub is given ───────────────────────────────────────────────────────

test('the stub gets the launcher.json binding, the launcher home, and attach exactly when the decision says so', async (t) => {
  const spawn = rig(t, { config: { ok: true, config: { ...CONFIG, projectsDir: path.join('D', 'projects') } } });
  await runLauncher(spawn.deps);
  assert.deepEqual(spawn.options, [{
    officeHome: CONFIG.officeHome, port: 4610, env: { PATH: 'p' }, node: CONFIG.node, launcherHome: spawn.homeDir, projectsDir: path.join('D', 'projects'), attach: false,
  }]);
  const attach = rig(t, { decision: { kind: 'attach', pid: 77, instance: '0'.repeat(32), version: null } });
  await runLauncher(attach.deps);
  assert.equal(attach.options[0]?.attach, true);
  assert.ok(attach.logs.some((l) => /attaching to the running office/.test(l)));
});

// ── The one click opening nothing (fuzyb/ai-operations-hq#26 7557133832) ────────

/** A stand-in shell that says, a moment after it is made, whether its program started (as the real one does). */
class SpawningShell extends Shell {
  private heard: ((f: SpawnFailure | null) => void)[] = [];
  constructor(private readonly failure: SpawnFailure | null) {
    super();
    queueMicrotask(() => {
      for (const cb of this.heard.splice(0)) cb(this.failure);
      if (this.failure) this.exit(null); // Node: `error`, then no `exit`; the starter reports it as exit null
    });
  }
  onSpawn(cb: (f: SpawnFailure | null) => void) { this.heard.push(cb); }
}

test("a release without its Electron program: refused before anything starts, saying so; never a silent 'ok' and a 1 ms 'app closed'", async (t) => {
  const asked: string[] = [];
  let started = 0;
  const r = rig(t, {
    exists: (f) => (asked.push(f), false),
    launch: async (d) => {
      d.start(SHA);
      started++;
      return { kind: 'started', sha: SHA, child: new Shell() };
    },
  });
  assert.equal(await runLauncher(r.deps), 1);
  assert.deepEqual(r.lines, [errorLine(MESSAGES.noElectron)]);
  assert.equal(started, 0, 'the start threw before the stub could start anything');
  assert.deepEqual(asked, [electronExe(path.join(r.homeDir, 'releases'), SHA)], "it looks exactly where the starter would run it from");
  assert.ok(r.logs.some((l) => l === 'release eeeeeee has no Electron program (electron/dist is missing); nothing was started'));
  assert.ok(!r.logs.some((l) => /the app closed/.test(l)));
  assert.ok(!r.logs.join('\n').includes(r.homeDir), 'no path in the log line');
  assert.equal(existsSync(path.join(r.homeDir, SUPERVISOR_FILE)), false, 'the lock is released');
});

test('a program that could not be started: the error line names only the code, and the log only the code and the system call', async (t) => {
  const r = rig(t, {
    shell: () => new SpawningShell({ code: 'ENOENT', syscall: 'spawn' }),
    launch: async (d) => ({ kind: 'started', sha: SHA, child: d.start(SHA) }),
  });
  assert.equal(await runLauncher(r.deps), 1);
  assert.deepEqual(r.lines, [errorLine(MESSAGES.appNotStarted('ENOENT'))]);
  assert.ok(r.logs.includes('the app could not be started: spawn failed (ENOENT, spawn)'));
  assert.ok(!r.logs.some((l) => /the app closed/.test(l)), 'a program that never started is not "the app closed"');
});

test("a program that started: 'ok started' is said only once the program is really running", async (t) => {
  let saidAtStart: string[] = [];
  const r = rig(t, {
    shell: () => new SpawningShell(null),
    launch: async (d, rr) => {
      const child = d.start(SHA);
      saidAtStart = [...rr.lines];
      await new Promise((res) => queueMicrotask(() => res(null)));
      queueMicrotask(() => (child as Shell).exit(0));
      return { kind: 'started', sha: SHA, child };
    },
  });
  assert.equal(await runLauncher(r.deps), 0);
  assert.deepEqual(saidAtStart, [], 'nothing said before the program started');
  assert.deepEqual(r.lines, [okLine('started')]);
});

// ── A second click, and the supervisor lock ──────────────────────────────────────

test("a second click while Icathos is open: the focus request goes to the resident launcher, and nothing else starts", async (t) => {
  const r = rig(t, {
    runs: (pid) => pid === 2222,
    // The resident launcher (pid 2222) takes the request at its next look.
    sleep: (_ms, rr) => {
      const f = path.join(rr.homeDir, FOCUS_REQUEST_FILE);
      if (existsSync(f)) rmSync(f);
    },
  });
  writeFileSync(supervisorFile(r), JSON.stringify({ pid: 2222, boot: BOOT, at: 1 }));
  assert.equal(await runLauncher(r.deps), 0);
  assert.deepEqual(r.lines, [okLine('focused')]);
  assert.equal(r.decided, 0, 'no office probe');
  assert.equal(r.launched, 0, 'no shell, no backend');
  assert.equal(JSON.parse(readFileSync(supervisorFile(r), 'utf8')).pid, 2222, "the resident launcher's lock is untouched");
});

test("a resident launcher that is alive but doesn't take the request in time: refused, its lock kept, the request removed", async (t) => {
  const r = rig(t, { runs: (pid) => pid === 2222 });
  writeFileSync(supervisorFile(r), JSON.stringify({ pid: 2222, boot: BOOT, at: 1 }));
  assert.equal(await runLauncher(r.deps), 1);
  assert.deepEqual(r.lines, [errorLine(MESSAGES.startingAlready)]);
  assert.equal(existsSync(path.join(r.homeDir, FOCUS_REQUEST_FILE)), false, 'no stale request left for a later launcher');
  assert.equal(JSON.parse(readFileSync(supervisorFile(r), 'utf8')).pid, 2222);
});

test('a lock from a launcher that no longer runs, or from before a reboot, is taken over and Icathos starts', async (t) => {
  for (const stale of [{ pid: 3333, boot: BOOT, at: 1 }, { pid: 1111, boot: BOOT - 86_400_000, at: 1 }, 'not json']) {
    const o = opens();
    const r = rig(t, { launch: async (d) => {
      const out = await o.launch(d);
      queueMicrotask(() => o.close(0));
      return out;
    } });
    writeFileSync(supervisorFile(r), typeof stale === 'string' ? stale : JSON.stringify(stale));
    assert.equal(await runLauncher(r.deps), 0, JSON.stringify(stale));
    assert.deepEqual(r.lines, [okLine('started')]);
  }
});

test('the resident launcher passes each focus request to the app over its stdin, and takes the request', async (t) => {
  let shell: Shell | null = null;
  let release: () => void = () => {};
  const r = rig(t, { launch: async (d) => {
    shell = d.start(SHA) as Shell;
    await new Promise<void>((res) => (release = res));
    return { kind: 'started', sha: SHA, child: shell };
  } });
  const run = runLauncher(r.deps);
  await new Promise((res) => setImmediate(res));
  assert.equal(r.ticks.length, 1, 'watching for focus requests while the app runs');
  writeFileSync(path.join(r.homeDir, FOCUS_REQUEST_FILE), '{}');
  r.ticks[0]!();
  assert.deepEqual(shell!.sent, [SHELL_FOCUS_LINE]);
  assert.equal(existsSync(path.join(r.homeDir, FOCUS_REQUEST_FILE)), false);
  r.ticks[0]!();
  assert.deepEqual(shell!.sent, [SHELL_FOCUS_LINE], 'one request, one focus');
  release();
  queueMicrotask(() => shell!.exit(0));
  assert.equal(await run, 0);
  assert.equal(r.ticks.length, 0, 'stopped watching');
});

test('takeSupervisor / releaseSupervisor: one holder; release removes only its own', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'icathos-sup-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const me = { pid: 10, pidRuns: () => true, boot: () => BOOT, now: () => 1 };
  assert.equal(takeSupervisor(home, me), 'mine');
  assert.equal(takeSupervisor(home, { ...me, pid: 20 }), 'held');
  releaseSupervisor(home, 20);
  assert.ok(existsSync(path.join(home, SUPERVISOR_FILE)), "another launcher's release doesn't remove it");
  releaseSupervisor(home, 10);
  assert.equal(existsSync(path.join(home, SUPERVISOR_FILE)), false);
  assert.ok(FOCUS_ACK_MS <= 10_000, 'a second click answers quickly');
});

// ── The pieces ───────────────────────────────────────────────────────────────────

test('the handshake lines: fixed ok kinds; an error is one redacted, bounded line', () => {
  assert.equal(okLine('started'), 'ICATHOS_LAUNCH ok started');
  assert.equal(errorLine('two\nlines\r\nhere'), 'ICATHOS_LAUNCH error two lines here');
  assert.equal(errorLine(`token ghp_${'A1b2C3d4E5'.repeat(4)} leaked`), 'ICATHOS_LAUNCH error token [redacted] leaked');
  assert.ok(errorLine('x'.repeat(5000)).length <= `${HANDSHAKE} error `.length + MESSAGE_MAX);
  assert.equal(errorLine(''), 'ICATHOS_LAUNCH error Icathos could not start.');
});

test('homeOf: the launcher folder must sit in <LocalAppData>\\Icathos', () => {
  const local = path.join(tmpdir(), 'LA');
  assert.equal(homeOf(path.join(local, 'Icathos', 'launcher'))?.home, path.join(local, 'Icathos'));
  assert.equal(homeOf(path.join(local, 'Other', 'launcher')), null);
});

test('the log: redacted lines, bounded, rotated once; a log path that is not a regular file is left alone, silently', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'icathos-log-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = fileLog(home, () => 0, 300);
  log(`a token ghp_${'A1b2C3d4E5'.repeat(4)} here`);
  const file = path.join(home, LOG_FILE);
  assert.match(readFileSync(file, 'utf8'), /a token \[redacted\] here/);
  for (let i = 0; i < 10; i++) log(`line ${i} ${'x'.repeat(40)}`);
  assert.ok(existsSync(`${file}.1`), 'rotated');
  assert.ok(readFileSync(file).length <= 300);
  const blocked = mkdtempSync(path.join(tmpdir(), 'icathos-log-'));
  t.after(() => rmSync(blocked, { recursive: true, force: true }));
  mkdirSync(path.join(blocked, LOG_FILE), { recursive: true });
  assert.doesNotThrow(() => fileLog(blocked)('x'));
});

// ── The real entry, as a process ─────────────────────────────────────────────────

const here = path.dirname(fileURLToPath(import.meta.url));
const launcherSrc = path.join(here, '..', '..', 'launcher');

test('the real entry: run in a temp Icathos\\launcher folder with no release, it prints one error line, exits 1, and logs', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launcherDir = path.join(root, 'LocalAppData', 'Icathos', 'launcher');
  mkdirSync(launcherDir, { recursive: true });
  for (const f of readdirSync(launcherSrc)) if (f.endsWith('.ts')) copyFileSync(path.join(launcherSrc, f), path.join(launcherDir, f));
  const officeHome = path.join(root, 'office-home');
  mkdirSync(path.join(officeHome, '.agent-office'), { recursive: true });
  // A port nothing listens on (the decision is spawn); no current.json, so the stub starts nothing.
  writeFileSync(path.join(launcherDir, 'launcher.json'), JSON.stringify({ officeHome, port: await freePort(), node: process.execPath }));
  const tsx = import.meta.resolve('tsx');
  const r = spawnSync(process.execPath, ['--import', tsx, path.join(launcherDir, 'main.ts')], { cwd: launcherDir, encoding: 'utf8', timeout: 60_000, windowsHide: true, env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '' } });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, `${errorLine(MESSAGES.noRelease)}\n`, 'exactly one line on stdout');
  const log = readFileSync(path.join(root, 'LocalAppData', 'Icathos', LOG_FILE), 'utf8');
  assert.match(log, /launch: no-release/);
  assert.equal(existsSync(path.join(root, 'LocalAppData', 'Icathos', SUPERVISOR_FILE)), false, 'the lock was released');
});
