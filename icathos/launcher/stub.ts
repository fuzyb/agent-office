// Icathos Stage 4, S4-U2: the launcher stub (icathos/docs/stage4-plan.md section 3.2, steps 5 to 7). It is what
// the shortcut starts, and it is never self-updated: it changes only by an owner-run reinstall.
//
// DO NOT INSTALL IT until the shell writes ICATHOS_APP_READY (and ICATHOS_BACKEND_PID) on its stdout: that is
// Scene's part, in icathos/shell/main.ts. Without the ready line, every gated start rolls back after 90 s.
//
//   1. Read current.json (release.ts). A release it has already gated, or one with nothing to go back to, is just
//      started.
//   2. A release just switched to is gated, and only by ONE stub at a time (lock.ts): a second launch meanwhile
//      starts nothing and judges nothing. Under the lock, current.json and the record are read again.
//   3. The gate (gate.ts, decide.ts): health, version, app.ready, no early exit. Passed: recorded, left running.
//   4. Our shell exited before it ever reported a backend, and an office on the port answers this very release:
//      that is another instance of it (Electron's single-instance lock made ours quit), not a failed start.
//      Handed off: nothing is judged or changed.
//   5. Failed: stop what this stub started, by the pids it tracked (the shell, and the office backend the shell
//      reported), even when the shell has already exited; wait until the port is free; put current.json back
//      (release.ts rollbackCurrent); record `rolled-back`; write the banner; start the previous release and check
//      it answers as itself. If the port never frees, the previous release is NOT started on it, and the banner
//      says so. The previous release is not gated again, and the failed one is not offered again (rolledBackShas).
//
// Every effect is injected (`StubDeps`), so the tests run all of this with no Electron, office or network.
// `nodeShell` is the real starter.
//
// The one-click launcher (L3) adds, around this unchanged gate and rollback:
//   - the full environment contract (`shellEnv`): ICATHOS_OFFICE_DATA_DIR said explicitly, the host Node, the
//     launcher home, and the office's projects folder when it has one;
//   - attaching (attach.ts decides): an ungated start may open the app on this launcher's own running office and start
//     no backend; a gated start never does;
//   - the shell's stdin as the launcher's private channel (`send`: focus, or quit for an update).
import { spawn } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GATE_MS, rollbackBanner, type RollbackReason } from './decide.js';
import { officeGet, runGate, versionOf, type GateDeps, type Running } from './gate.js';
import { OFFICE_DATA_DIR } from './config.js';
import { takeLock, type Lock } from './lock.js';
import { cleanEnv, run } from './process.js';
import { appendRecord, readCurrent, readRecords, rollbackCurrent, type Current, type LauncherHome, type UpdateRecord } from './release.js';

/** The record's step for the gate. A `health-gate` / `ok` line for a SHA means it passed once: it isn't gated again. */
export const GATE_STEP = 'health-gate';
/** The record's step for starting and checking the previous release after a rollback. */
export const ROLLBACK_START_STEP = 'rollback-start';
/** The record's step for a launch handed off to another instance of the release (not judged). */
export const HANDED_OFF_STEP = 'health-gate-handed-off';
/** Who the record names for what the stub does. */
export const STUB_WHO = 'launcher';
/** Icathos's office port (plan Decision 23). */
export const OFFICE_PORT = 4610;
/** The line the shell writes on its stdout with its office backend's pid, once it has started it. */
export const BACKEND_PID_LINE = 'ICATHOS_BACKEND_PID';
/** How long a rollback waits for the failed release's office to leave the port. */
export const PORT_FREE_MS = 30_000;
/** How long a rollback waits for the previous release to answer as itself. */
export const PREVIOUS_CHECK_MS = GATE_MS;

/** A started release's shell, as the stub controls it. */
export interface Started extends Running {
  /** The office backend's pid, once the shell has reported it (BACKEND_PID_LINE); null until then. */
  backendPid(): number | null;
  /** Stop what this stub started: the shell while it runs, and the reported backend even after the shell exited. */
  stop(): Promise<void>;
  /**
   * Tell the running shell one thing over its stdin, the private channel only the launcher holds: SHELL_FOCUS_LINE or
   * SHELL_QUIT_FOR_UPDATE_LINE, nothing else. False when it couldn't be written (the shell has exited).
   */
  send(line: ShellLine): boolean;
  /**
   * Hear once whether the shell's program started: null when it did (the process exists), or why it couldn't be
   * started at all (a missing program, no permission), in fixed names only. Absent on a starter that can't tell.
   */
  onSpawn?(cb: (failure: SpawnFailure | null) => void): void;
}

/**
 * Why a program couldn't be started, in names only: Node's error code (`ENOENT`, `EACCES`, …) and the system call's
 * name (`spawn`). Never the path, the arguments or the message, which can name local folders.
 */
export interface SpawnFailure {
  code: string;
  syscall: string;
}

/** A spawn error as fixed names: the code if it is one (else UNKNOWN), and the system call's first word (else spawn). */
export function spawnFailureOf(e: unknown): SpawnFailure {
  const o = (typeof e === 'object' && e !== null ? e : {}) as { code?: unknown; syscall?: unknown };
  const code = typeof o.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(o.code) ? o.code : 'UNKNOWN';
  const first = typeof o.syscall === 'string' ? o.syscall.split(/\s/, 1)[0] ?? '' : '';
  return { code, syscall: /^[a-z][a-z_]{0,31}$/.test(first) ? first : 'spawn' };
}

/** Where release `sha`'s Electron program is: its own icathos package's electron/dist (a link into the package store). */
export function electronExe(releasesDir: string, sha: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(releasesDir, sha, 'icathos', 'node_modules', 'electron', 'dist', platform === 'win32' ? 'electron.exe' : 'electron');
}

/** The launcher's lines to the shell (the shell's side reads exactly these: L2, icathos/shell/lifecycle.ts). */
export const SHELL_FOCUS_LINE = 'ICATHOS_FOCUS';
export const SHELL_QUIT_FOR_UPDATE_LINE = 'ICATHOS_QUIT_FOR_UPDATE';
export const SHELL_LINES = [SHELL_FOCUS_LINE, SHELL_QUIT_FOR_UPDATE_LINE] as const;
export type ShellLine = (typeof SHELL_LINES)[number];

export interface StubDeps {
  home: Pick<LauncherHome, 'home' | 'currentFile' | 'recordFile' | 'releasesDir'>;
  /**
   * Start the shell of release `sha` (its folder is releasesDir/<sha>). `ownBackend`: start its own office backend
   * whatever the starter's attach setting says (gated starts and the previous release after a rollback).
   */
  start(sha: string, ownBackend?: boolean): Started;
  gate: GateDeps;
  now(): number;
  /** Take the launcher lock, or null when another stub holds it; default lock.ts in the launcher home. */
  lock?: () => Lock | null;
}

export type LaunchOutcome =
  /** No release yet, or current.json can't be read: nothing was started. */
  | { kind: 'no-release'; message: string }
  /** Another stub is gating a release now: this one started nothing and judged nothing. */
  | { kind: 'busy' }
  /** An office still held the port after PORT_FREE_MS (a slow quit, or an app already open): nothing started or judged. */
  | { kind: 'port-busy'; sha: string }
  /** Started without a gate: it already passed one, or there is nothing to roll back to. */
  | { kind: 'started'; sha: string; child: Started }
  /** Just switched to, and it passed the gate. */
  | { kind: 'kept'; sha: string; child: Started }
  /** Our shell quit before starting a backend while this release already answers: another instance runs it. */
  | { kind: 'handed-off'; sha: string }
  /**
   * It failed the gate, and current.json is back on the previous release. `child` is the previous release's shell,
   * or null when the port never freed and it was not started. `previousOk`: it answered as itself in time.
   */
  | { kind: 'rolled-back'; from: string; to: string; reason: RollbackReason; banner: string; child: Started | null; previousOk: boolean };

/** Where the stub leaves the banner for the app to show once, after a rollback. */
export const bannerFile = (home: string) => path.join(home, 'banner.json');

function writeBanner(home: string, text: string, now: number): void {
  mkdirSync(home, { recursive: true });
  const file = bannerFile(home);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ text, at: new Date(now).toISOString() })}\n`);
  renameSync(tmp, file);
}

/** Whether this release is to be gated: it has a previous to go back to, and no passed gate is recorded for it. */
function needsGate(cur: Current, records: readonly UpdateRecord[]): boolean {
  return cur.previous !== null && !records.some((r) => r.step === GATE_STEP && r.to === cur.sha && r.result === 'ok');
}

/** Ask until `ok` says yes or `ms` passes. */
async function until(g: GateDeps, ms: number, ok: () => Promise<boolean>): Promise<boolean> {
  const start = g.now();
  for (;;) {
    if (await ok()) return true;
    if (g.now() - start >= ms) return false;
    await g.sleep(1000);
  }
}

/**
 * Start the current release, gating it if it was just switched to; roll back by itself if it fails.
 *
 * Attaching (attach.ts) applies to an ungated start only: `d.start(sha)` then follows the starter's own setting. A
 * gated start, and the previous release after a rollback, always start their own backend (`d.start(sha, true)`): the
 * port was proven free first, and judging a release by an office it didn't start would judge the wrong code.
 */
export async function launch(d: StubDeps): Promise<LaunchOutcome> {
  let cur: Current | null;
  try {
    cur = readCurrent(d.home.currentFile);
  } catch (e) {
    return { kind: 'no-release', message: (e as Error).message };
  }
  if (!cur) return { kind: 'no-release', message: 'No release is installed yet.' };
  if (!needsGate(cur, readRecords(d.home.recordFile))) return { kind: 'started', sha: cur.sha, child: d.start(cur.sha) };

  const lock = (d.lock ?? (() => takeLock(d.home.home)))();
  if (!lock) return { kind: 'busy' };
  try {
    // Read again under the lock: a stub that held it a moment ago may have just kept or rolled back this release.
    try {
      cur = readCurrent(d.home.currentFile);
    } catch (e) {
      return { kind: 'no-release', message: (e as Error).message };
    }
    if (!cur) return { kind: 'no-release', message: 'No release is installed yet.' };
    if (!needsGate(cur, readRecords(d.home.recordFile))) return { kind: 'started', sha: cur.sha, child: d.start(cur.sha) };
    const sha = cur.sha;
    const previous = cur.previous as string;

    // Reviewer C's minor 3: an office still on the port (the old release quitting slowly, or an app already open)
    // would answer the gate as itself and ban a good release. So the port must be free first; if it doesn't free,
    // nothing is started and nothing is judged.
    const free = await until(d.gate, PORT_FREE_MS, async () => (await d.gate.get('/api/health')) === null);
    if (!free) return { kind: 'port-busy', sha };

    const child = d.start(sha, true);
    const verdict = await runGate(sha, child, d.gate);
    if (verdict.kind === 'keep') {
      appendRecord(d.home.recordFile, { who: STUB_WHO, from: previous, to: sha, step: GATE_STEP, result: 'ok' }, d.now);
      return { kind: 'kept', sha, child };
    }
    // A single-instance quit happens before the shell starts any backend. If ours never reported one and this very
    // release answers on the port, another instance of it runs: not ours to judge.
    // This rule depends on the shell writing BACKEND_PID_LINE (Reviewer C's finding 2): until it does, a shell that
    // starts its backend and then crashes reads as handed off too. That's why the stub isn't installed before the
    // shell writes both lines (the plan, after its task table). The hand-off is recorded, so it's never silent.
    if (verdict.reason === 'exited' && child.backendPid() === null && versionOf(await d.gate.get('/api/version')) === sha) {
      appendRecord(d.home.recordFile, { who: STUB_WHO, from: previous, to: sha, step: HANDED_OFF_STEP, result: 'refused', reason: 'another instance of this release answered, so it was not judged' }, d.now);
      return { kind: 'handed-off', sha };
    }

    await child.stop();
    const freed = await until(d.gate, PORT_FREE_MS, async () => (await d.gate.get('/api/health')) === null);
    const { from, to } = rollbackCurrent(d.home.currentFile, d.now);
    // As every update line reads (release.ts): from the release it came from, to the one it tried. `rolledBackShas`
    // reads `to` of a rolled-back line as the release not to offer again: the failed one, never the previous.
    appendRecord(d.home.recordFile, { who: STUB_WHO, from: to, to: from, step: GATE_STEP, result: 'rolled-back', reason: verdict.reason }, d.now);
    let banner = rollbackBanner(from, verdict.reason, to);
    if (!freed) {
      banner += ` The failed version's office was still running, so ${to.slice(0, 7)} wasn't started: close Icathos, then open it again.`;
      appendRecord(d.home.recordFile, { who: STUB_WHO, from, to, step: ROLLBACK_START_STEP, result: 'failed', reason: 'the port was still in use' }, d.now);
      writeBanner(d.home.home, banner, d.now());
      return { kind: 'rolled-back', from, to, reason: verdict.reason, banner, child: null, previousOk: false };
    }
    writeBanner(d.home.home, banner, d.now());
    const prev = d.start(to, true);
    const previousOk = await until(d.gate, PREVIOUS_CHECK_MS, async () => versionOf(await d.gate.get('/api/version')) === to);
    appendRecord(d.home.recordFile, { who: STUB_WHO, from, to, step: ROLLBACK_START_STEP, result: previousOk ? 'ok' : 'failed', ...(previousOk ? {} : { reason: `it did not answer as ${to.slice(0, 7)}` }) }, d.now);
    if (!previousOk) {
      banner += ` It hasn't answered as ${to.slice(0, 7)} yet: if Icathos looks wrong, close it and open it again.`;
      writeBanner(d.home.home, banner, d.now());
    }
    return { kind: 'rolled-back', from, to, reason: verdict.reason, banner, child: prev, previousOk };
  } finally {
    lock.release();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The real starter

export interface ShellOptions {
  releasesDir: string;
  /** The office's own home (its accounts, workers and records), the same for every release. */
  officeHome: string;
  port?: number;
  /** The environment to start from; only the launcher's allowlist of it is passed on (process.ts cleanEnv). */
  env: Record<string, string | undefined>;
  /** The host's Node for the office backend (launcher.json `node`); the shell's own default ('node' on PATH) if unset. */
  node?: string;
  /** The launcher's home (%LOCALAPPDATA%\Icathos), for the shell's log and banner and the office's update service. */
  launcherHome?: string;
  /** The office's projects folder (launcher.json `projectsDir`), only when the office is started with one. */
  projectsDir?: string | null;
  /**
   * The office on the port was identified as this launcher's own and is running (attach.ts): an ungated start opens
   * the app on it and starts no backend. A start with `ownBackend` (gated, or after a rollback) ignores this.
   */
  attach?: boolean;
}

/**
 * The variables a release's shell is started with: the allowlist, plus where its office runs. Pure.
 * Every Icathos and office variable here is the launcher's own value: nothing of the parent's ICATHOS_* or
 * AGENT_OFFICE_* passes (cleanEnv drops them), so no password, claim or automerge switch reaches the office.
 * `ownBackend`: start the release's own office backend even when attaching.
 */
export function shellEnv(o: ShellOptions, dir: string, ownBackend = false): Record<string, string> {
  const port = o.port ?? OFFICE_PORT;
  const env: Record<string, string> = {
    ...cleanEnv(o.env),
    ICATHOS_OFFICE_URL: `http://127.0.0.1:${port}`,
    // The office's data folder, said explicitly: where the shell reads this office run's desktop proof
    // (shell/office.ts desktopProofFile), the same folder the office writes it to (src/server/config.ts).
    ICATHOS_OFFICE_DATA_DIR: path.join(o.officeHome, OFFICE_DATA_DIR),
    PORT: String(port),
    AGENT_OFFICE_HOME: o.officeHome,
    AGENT_OFFICE_NO_OPEN: '1',
  };
  if (ownBackend || !o.attach) env.ICATHOS_BACKEND_ENTRY = path.join(dir, 'bin', 'agent-office.js');
  if (o.node) env.ICATHOS_NODE = o.node;
  if (o.launcherHome) env.ICATHOS_LAUNCHER_HOME = o.launcherHome;
  if (o.projectsDir) env.AGENT_OFFICE_PROJECTS = o.projectsDir;
  return env;
}

/** A shell line, as written to its stdin: one of SHELL_LINES, or null for anything else. */
export function shellLine(line: string): ShellLine | null {
  return (SHELL_LINES as readonly string[]).includes(line) ? (line as ShellLine) : null;
}

/** The backend pid a shell's stdout line reports, or null when the line isn't one. */
export function backendPidOf(line: string): number | null {
  const m = /^ICATHOS_BACKEND_PID (\d{1,10})$/.exec(line.trim());
  const pid = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/** Start release `sha`'s Electron shell (from its own icathos folder), with a fixed argument list and no shell. */
export function nodeShell(o: ShellOptions): (sha: string, ownBackend?: boolean) => Started {
  return (sha, ownBackend = false) => {
    const dir = path.join(o.releasesDir, sha);
    const exe = electronExe(o.releasesDir, sha);
    // stdin: the launcher's private channel to the shell (SHELL_LINES); stdout: the shell's lifecycle lines.
    const child = spawn(exe, [path.join(dir, 'icathos')], {
      cwd: dir, env: shellEnv(o, dir, ownBackend), shell: false, windowsHide: false, stdio: ['pipe', 'pipe', 'ignore'],
      // POSIX: the shell leads its own process group, so the group (its backend too) can be stopped after it exits.
      detached: process.platform !== 'win32',
    });
    const lines: ((line: string) => void)[] = [];
    const exits: ((code: number | null) => void)[] = [];
    let backend: number | null = null;
    let rest = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      const parts = (rest + d).split(/\r?\n/);
      rest = (parts.pop() ?? '').slice(-4096);
      for (const line of parts) {
        if (backend === null) backend = backendPidOf(line);
        for (const cb of lines) cb(line);
      }
    });
    let exited: number | null | undefined;
    const onExit = (code: number | null) => {
      if (exited !== undefined) return;
      exited = code;
      for (const cb of exits) cb(code);
    };
    // Whether the program started at all: Node says `spawn` when it did, `error` (before any `spawn`) when it couldn't
    // (a missing electron.exe is ENOENT). Kept as fixed names only (spawnFailureOf), for the launcher's log.
    let spawned: SpawnFailure | null | undefined;
    const spawnHeard: ((f: SpawnFailure | null) => void)[] = [];
    const onSpawned = (f: SpawnFailure | null) => {
      if (spawned !== undefined) return;
      spawned = f;
      for (const cb of spawnHeard.splice(0)) cb(f);
    };
    child.on('spawn', () => onSpawned(null));
    child.on('exit', (code) => onExit(code));
    child.on('error', (e) => {
      onSpawned(spawnFailureOf(e));
      onExit(null);
    });
    // A write to a shell that has just exited fails (EPIPE) on the stream, not the caller: never an uncaught error.
    child.stdin?.on('error', () => {});
    return {
      onSpawn: (cb) => (spawned !== undefined ? cb(spawned) : void spawnHeard.push(cb)),
      onLine: (cb) => void lines.push(cb),
      onExit: (cb) => (exited !== undefined ? cb(exited) : void exits.push(cb)),
      backendPid: () => backend,
      send(line) {
        const ok = shellLine(line);
        const stdin = child.stdin;
        if (ok === null || exited !== undefined || !stdin || stdin.destroyed || !stdin.writable) return false;
        stdin.write(`${ok}\n`);
        return true;
      },
      async stop() {
        // Only what this stub started, by the pids it tracked: the shell while it runs, and the backend the shell
        // reported, even when the shell has already exited (a crash skips the shell's own clean quit).
        if (process.platform === 'win32') {
          const pids = [exited === undefined ? child.pid : undefined, backend].filter((p): p is number => typeof p === 'number');
          for (const pid of pids) await run('taskkill', ['/pid', String(pid), '/T', '/F'], { cwd: dir, env: cleanEnv(o.env), timeoutMs: 30_000 });
          return;
        }
        for (const target of [child.pid === undefined ? undefined : -child.pid, backend ?? undefined]) {
          if (target === undefined) continue;
          try {
            process.kill(target, 'SIGTERM');
          } catch {
            /* already gone */
          }
        }
      },
    };
  };
}

/** The real dependencies for the stub, for one launcher home. */
export function nodeStubDeps(home: LauncherHome, o: Omit<ShellOptions, 'releasesDir'>): StubDeps {
  const port = o.port ?? OFFICE_PORT;
  return {
    home,
    start: nodeShell({ ...o, releasesDir: home.releasesDir }),
    gate: { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), get: (p) => officeGet(port, p) },
    now: () => Date.now(),
  };
}
