// The one-click launcher's entry (the one-click launcher design, L4): what `Icathos.exe` starts, hidden, as
// `"<node>" "<launcher folder>\main.js"`. It is installed by the owner's install script into
// `%LOCALAPPDATA%\Icathos\launcher\` together with the rest of this folder's compiled files and `launcher.json`.
//
// What it does, in order:
//   1. Reads `launcher.json` beside it (config.ts): the office home, the port, the host Node.
//   2. Takes the SUPERVISOR lock (`<launcher home>\supervisor.json`). If a live launcher already holds it, Icathos
//      is open: this one drops `focus.request`, the resident one brings the window to the front, and this one leaves.
//      Nothing else is started: no second Electron, no second office.
//   3. Asks whether the office on the port is this launcher's own (attach.ts): spawn, attach, or refuse.
//   4. Starts the current release (stub.ts `launch`: gated, with rollback, when it was just switched to).
//   5. Stays resident while the app is open: it holds the shell's stdout pipe (the gate's and pid's lines) and stdin
//      (focus), and passes each focus request on. When the shell exits, it releases the lock and exits.
//
// Talking to Icathos.exe: exactly ONE line on stdout, as soon as the outcome is known, and nothing after it:
//   `ICATHOS_LAUNCH ok <started|focused|busy|handed-off>`   the app is (or will be) on screen;
//   `ICATHOS_LAUNCH error <one line for the owner>`         nothing usable started; the stub shows it in a message box.
// Everything else goes to `<launcher home>\logs\launcher.log`: redacted, bounded, never the console.
//
// It never kills anything it didn't start (stub.ts stops only tracked pids), never reads a credential, and passes the
// office only the launcher's own variables (stub.ts shellEnv).
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideOffice, nodeAttachDeps, type OfficeDecision } from './attach.js';
import { launcherConfigFile, officeDataDir, readLauncherConfig, type ConfigResult } from './config.js';
import { BOOT_SLACK_MS, nodeLockEnv, pidRuns } from './lock.js';
import { redact } from './process.js';
import { launcherHome, type LauncherHome } from './release.js';
import { electronExe, launch, nodeStubDeps, SHELL_FOCUS_LINE, type LaunchOutcome, type ShellOptions, type SpawnFailure, type Started, type StubDeps } from './stub.js';

/** The handshake line's prefix (Icathos.exe reads exactly one such line). */
export const HANDSHAKE = 'ICATHOS_LAUNCH';
/** The resident launcher's lock, in the launcher home. */
export const SUPERVISOR_FILE = 'supervisor.json';
/** A second click's request to bring the window to the front, in the launcher home. */
export const FOCUS_REQUEST_FILE = 'focus.request';
/** The launcher's log, in the launcher home (the shell's office log is logs\office.log beside it). */
export const LOG_FILE = path.join('logs', 'launcher.log');
export const LOG_BYTES = 1024 * 1024;
/** How long a second click waits for the resident launcher to take its focus request. */
export const FOCUS_ACK_MS = 5000;
/** How often the resident launcher looks for a focus request (and a second click for its answer). */
export const FOCUS_POLL_MS = 250;
/** The longest owner-facing message. */
export const MESSAGE_MAX = 300;

export type OkKind = 'started' | 'focused' | 'busy' | 'handed-off';

/** The handshake line for a good outcome. */
export function okLine(kind: OkKind): string {
  return `${HANDSHAKE} ok ${kind}`;
}

/** The handshake line for a failure: one line, redacted, bounded, never empty. */
export function errorLine(message: string): string {
  const one = redact(message.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, MESSAGE_MAX);
  return `${HANDSHAKE} error ${one || 'Icathos could not start.'}`;
}

/** Owner-facing texts for each outcome that starts nothing usable. */
export const MESSAGES = {
  notInstalled: "The launcher isn't in an Icathos folder (…\\Icathos\\launcher). Run the Icathos install script again.",
  noRelease: 'No Icathos release is installed yet. Run the Icathos install script.',
  portBusy: (port: number) => `Port ${port} is still in use, so the new version of Icathos wasn't started. Close the office that is running on it when its workers are idle, then open Icathos again.`,
  startingAlready: 'Icathos is already starting. Wait a moment, then try again.',
  noElectron: "This Icathos release has no Electron program (electron.exe was never downloaded: Electron 45 fetches it on first use, not during the install). Download it with the owner's step, then open Icathos again. Nothing was started.",
  appNotStarted: (code: string) => `The app's program couldn't be started (${code}). Nothing is running. The details are in the launcher log.`,
  rolledBackNotStarted: (banner: string) => banner,
} as const;

/** What the launcher does to the outside world; injected so the tests run all of it with no office or Electron. */
export interface MainDeps {
  /** The folder this launcher (and launcher.json) is in. */
  launcherDir: string;
  env: Record<string, string | undefined>;
  readConfig(file: string): ConfigResult;
  decide(dataDir: string, port: number): Promise<OfficeDecision>;
  stubDeps(home: LauncherHome, o: Omit<ShellOptions, 'releasesDir'>): StubDeps;
  launch(d: StubDeps): Promise<LaunchOutcome>;
  /** Write one line to stdout (only ever called once). */
  say(line: string): void;
  log(line: string): void;
  pid: number;
  pidRuns(pid: number): boolean;
  /** When this machine last started (ms), for telling a lock from before a reboot. */
  boot(): number;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Whether a file is there (the release's Electron program, before it is started). */
  exists(file: string): boolean;
  /** Run `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
}

// ── The launcher home's files ───────────────────────────────────────────────────

interface Holder {
  pid: number;
  boot: number;
  at: number;
}

function readHolder(file: string): Holder | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<Holder> | null;
    if (!v || !Number.isSafeInteger(v.pid) || (v.pid as number) <= 0 || typeof v.boot !== 'number' || typeof v.at !== 'number') return null;
    return { pid: v.pid as number, boot: v.boot, at: v.at };
  } catch {
    return null;
  }
}

function createExclusive(file: string, text: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch {
    return false;
  }
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  return true;
}

const exists = (file: string) => {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

/** Whether the supervisor file names a launcher that is running now (same boot, live pid). */
export function supervisorLive(h: Holder | null, d: Pick<MainDeps, 'pidRuns' | 'boot'>): boolean {
  return h !== null && Math.abs(h.boot - d.boot()) <= BOOT_SLACK_MS && d.pidRuns(h.pid);
}

/**
 * Take the supervisor lock: 'mine', or 'held' by a live launcher. A lock from a launcher that no longer runs (or from
 * before a reboot) is removed and taken; of two launchers that both find it stale, only one creates the new file.
 */
export function takeSupervisor(home: string, d: Pick<MainDeps, 'pid' | 'pidRuns' | 'boot' | 'now'>): 'mine' | 'held' {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, SUPERVISOR_FILE);
  const text = `${JSON.stringify({ pid: d.pid, boot: d.boot(), at: d.now() })}\n`;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (createExclusive(file, text)) return 'mine';
    if (supervisorLive(readHolder(file), d)) return 'held';
    try {
      unlinkSync(file);
    } catch {
      /* another launcher removed it first */
    }
  }
  return createExclusive(file, text) ? 'mine' : 'held';
}

/** Remove the supervisor lock if it is still this launcher's. */
export function releaseSupervisor(home: string, pid: number): void {
  const file = path.join(home, SUPERVISOR_FILE);
  if (readHolder(file)?.pid !== pid) return;
  try {
    unlinkSync(file);
  } catch {
    /* gone already */
  }
}

/** Remove a dead launcher's lock, only if it is still exactly the one judged dead. */
function clearDeadSupervisor(home: string, d: Pick<MainDeps, 'pidRuns' | 'boot'>): void {
  const file = path.join(home, SUPERVISOR_FILE);
  if (supervisorLive(readHolder(file), d)) return;
  try {
    unlinkSync(file);
  } catch {
    /* gone already */
  }
}

/** A second click: ask the resident launcher to bring the window up; true when it took the request in time. */
export async function requestFocus(home: string, d: Pick<MainDeps, 'pid' | 'now' | 'sleep'>): Promise<boolean> {
  const file = path.join(home, FOCUS_REQUEST_FILE);
  try {
    const tmp = `${file}.${d.pid}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ pid: d.pid, at: d.now() })}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch {
    return false;
  }
  const start = d.now();
  while (d.now() - start < FOCUS_ACK_MS) {
    if (!exists(file)) return true;
    await d.sleep(FOCUS_POLL_MS);
  }
  if (!exists(file)) return true;
  try {
    unlinkSync(file); // nobody took it: don't leave it for a later launcher to act on
  } catch {
    /* taken just now */
  }
  return false;
}

/** The resident launcher's side: take a waiting focus request (remove it), and say whether there was one. */
export function takeFocusRequest(home: string): boolean {
  const file = path.join(home, FOCUS_REQUEST_FILE);
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/** The launcher home this launcher folder belongs to: `<LocalAppData>\Icathos`, or null when it isn't in one. */
export function homeOf(launcherDir: string): LauncherHome | null {
  const homeDir = path.dirname(path.resolve(launcherDir));
  const home = launcherHome(path.dirname(homeDir));
  return home.home.toLowerCase() === homeDir.toLowerCase() ? home : null;
}

// ── The run ─────────────────────────────────────────────────────────────────────

/** Run the launcher once; the exit code. Writes exactly one handshake line through `say`. */
export async function runLauncher(d: MainDeps): Promise<number> {
  let said = false;
  const say = (line: string) => {
    if (said) return;
    said = true;
    d.say(line);
  };
  const fail = (message: string) => {
    d.log(`refused: ${message}`);
    say(errorLine(message));
    return 1;
  };

  const home = homeOf(d.launcherDir);
  if (!home) return fail(MESSAGES.notInstalled);
  const cfg = d.readConfig(launcherConfigFile(d.launcherDir));
  if (!cfg.ok) return fail(cfg.message);
  const c = cfg.config;

  // A second click while Icathos is open: hand the focus to the launcher that has it, and leave.
  if (takeSupervisor(home.home, d) === 'held') {
    if (await requestFocus(home.home, d)) {
      d.log('focus handed to the running launcher');
      say(okLine('focused'));
      return 0;
    }
    d.log("the running launcher didn't take the focus request; checking whether it still runs");
    clearDeadSupervisor(home.home, d);
    if (takeSupervisor(home.home, d) === 'held') return fail(MESSAGES.startingAlready);
  }

  let shell: Started | null = null;
  const stopWatch = d.every(FOCUS_POLL_MS, () => {
    if (takeFocusRequest(home.home)) {
      const sent = shell?.send(SHELL_FOCUS_LINE) ?? false;
      d.log(sent ? 'focus passed to the app' : 'focus request taken; no app to pass it to yet');
    }
  });
  try {
    const decision = await d.decide(officeDataDir(c), c.port);
    if (decision.kind === 'refuse') return fail(decision.message);
    d.log(decision.kind === 'attach' ? `attaching to the running office (pid ${decision.pid}, version ${decision.version ?? 'unknown'})` : 'starting the office with the app');

    const base = d.stubDeps(home, {
      officeHome: c.officeHome, port: c.port, env: d.env, node: c.node, launcherHome: home.home, projectsDir: c.projectsDir, attach: decision.kind === 'attach',
    });
    // Set when the app's program couldn't be started at all: the run then ends as a failure, not "the app closed".
    let spawnFailed: SpawnFailure | null = null;
    const deps: StubDeps = {
      ...base,
      start: (sha, ownBackend) => {
        // The release's Electron must be there before anything starts: a missing one is the owner's to download, said
        // plainly, never a silent "ok" and an app that closes at once.
        if (!d.exists(electronExe(home.releasesDir, sha))) {
          d.log(`release ${sha.slice(0, 7)} has no Electron program (electron/dist is missing); nothing was started`);
          throw new NoElectron();
        }
        const s = base.start(sha, ownBackend);
        shell = s;
        d.log(`started release ${sha.slice(0, 7)}${ownBackend ? ' with its own office' : ''}`);
        if (!s.onSpawn) say(okLine('started'));
        // "ok started" only once the program really started; why it couldn't, in fixed names only (no path).
        s.onSpawn?.((f) => {
          if (!f) return say(okLine('started'));
          spawnFailed = f;
          d.log(`the app could not be started: spawn failed (${f.code}, ${f.syscall})`);
          say(errorLine(MESSAGES.appNotStarted(f.code)));
        });
        return s;
      },
    };
    let out: LaunchOutcome;
    try {
      out = await d.launch(deps);
    } catch (e) {
      if (e instanceof NoElectron) return fail(MESSAGES.noElectron);
      throw e;
    }
    d.log(`launch: ${out.kind}`);
    switch (out.kind) {
      case 'no-release':
        return fail(MESSAGES.noRelease);
      case 'port-busy':
        return fail(MESSAGES.portBusy(c.port));
      case 'busy':
        say(okLine('busy'));
        return 0;
      case 'handed-off':
        say(okLine('handed-off'));
        return 0;
      case 'rolled-back':
        if (!out.child) return fail(MESSAGES.rolledBackNotStarted(out.banner));
        return await untilExit(out.child, d, () => spawnFailed);
      case 'started':
      case 'kept':
        return await untilExit(out.child, d, () => spawnFailed);
    }
  } finally {
    stopWatch();
    releaseSupervisor(home.home, d.pid);
  }
}

/** A release without its Electron program: thrown before anything is started, answered as MESSAGES.noElectron. */
class NoElectron extends Error {}

async function untilExit(child: Started, d: Pick<MainDeps, 'log'>, failed: () => SpawnFailure | null): Promise<number> {
  const code = await new Promise<number | null>((resolve) => child.onExit(resolve));
  if (failed()) return 1; // never started: already logged and said, with its reason
  d.log(`the app closed (exit ${code})`);
  return 0;
}

// ── The real world ──────────────────────────────────────────────────────────────

/** Append one redacted line to the launcher log: bounded, rotated once, never following a link. Failures are silent. */
export function fileLog(homeDir: string, now: () => number = Date.now, limit = LOG_BYTES): (line: string) => void {
  const file = path.join(homeDir, LOG_FILE);
  let failed = false;
  return (line) => {
    if (failed) return;
    let fd: number | undefined;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (!lstatSync(file).isFile()) throw new Error('not a regular file');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      const data = Buffer.from(`${new Date(now()).toISOString()} ${redact(line.replace(/[\r\n]+/g, ' ')).slice(0, 2000)}\n`);
      fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 0o600);
      if (!fstatSync(fd).isFile()) throw new Error('not a regular file');
      if (fstatSync(fd).size + data.length > limit) {
        closeSync(fd);
        fd = undefined;
        renameSync(file, `${file}.1`);
        fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      }
      writeSync(fd, data);
    } catch {
      failed = true;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
}

export function nodeMainDeps(launcherDir: string): MainDeps {
  const home = homeOf(launcherDir);
  // stdout goes to Icathos.exe, which may have stopped reading: a write error must never end the launcher.
  process.stdout.on('error', () => {});
  const lockEnv = nodeLockEnv();
  let said = false; // one handshake line, whoever writes it (the run, or the last-resort catch in main)
  return {
    launcherDir,
    env: process.env,
    readConfig: (file) => readLauncherConfig(file),
    decide: (dataDir, port) => decideOffice(nodeAttachDeps(dataDir, port)),
    stubDeps: nodeStubDeps,
    launch,
    say: (line) => {
      if (said) return;
      said = true;
      try {
        process.stdout.write(`${line}\n`);
      } catch {
        /* nobody is reading */
      }
    },
    log: home ? fileLog(home.home) : () => {},
    pid: process.pid,
    pidRuns,
    boot: lockEnv.boot,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    exists: (file) => existsSync(file),
    every: (ms, fn) => {
      const t = setInterval(fn, ms);
      return () => clearInterval(t);
    },
  };
}

/** Run as the program (not when imported by the tests). */
async function main(): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const d = nodeMainDeps(here);
  let code = 1;
  try {
    code = await runLauncher(d);
  } catch (e) {
    d.log(`launcher failed: ${(e as Error)?.stack ?? String(e)}`);
    d.say(errorLine(`Icathos couldn't start: ${(e as Error)?.message ?? String(e)}`));
  }
  process.exit(code);
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) void main();
