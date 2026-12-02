// Icathos Stage 4, S4-U2: the launcher stub (icathos/docs/stage4-plan.md section 3.2, steps 5 to 7). It is what
// the shortcut starts, and it is never self-updated: it changes only by an owner-run reinstall.
//
//   1. Read current.json (release.ts) and start that release's Electron shell, which starts its office backend.
//   2. If that release was just switched to (it has a previous to go back to, and no passed gate is recorded for
//      it), watch it through the health gate (gate.ts, decide.ts): health, version, app.ready, no early exit.
//   3. Passed: record it, and leave it running.
//      Failed: stop it, put current.json back to the previous release (release.ts rollbackCurrent), record
//      `rolled-back` with the failing gate, write the banner the app opens on, and start the previous release.
//      The previous release is not gated again, and a release that rolled back is not offered again (release.ts
//      rolledBackShas, from the record written here).
//
// Every effect is injected (`StubDeps`), so the tests run a release that exits at once, one that never says its
// version and one that never sends app.ready, with no Electron, office or network. `nodeShell` is the real starter.
import { spawn } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { rollbackBanner, type RollbackReason } from './decide.js';
import { officeGet, runGate, type GateDeps, type Running } from './gate.js';
import { cleanEnv, run } from './process.js';
import { appendRecord, readCurrent, readRecords, rollbackCurrent, type LauncherHome } from './release.js';

/** The record's step for the gate. A `health-gate` / `ok` line for a SHA means it passed once: it isn't gated again. */
export const GATE_STEP = 'health-gate';
/** Who the record names for what the stub does. */
export const STUB_WHO = 'launcher';
/** Icathos's office port (plan Decision 23). */
export const OFFICE_PORT = 4610;

/** A started release's shell, as the stub controls it. */
export interface Started extends Running {
  /** Stop the shell and everything it started (its office backend too). */
  stop(): Promise<void>;
}

export interface StubDeps {
  home: Pick<LauncherHome, 'home' | 'currentFile' | 'recordFile' | 'releasesDir'>;
  /** Start the shell of release `sha` (its folder is releasesDir/<sha>). */
  start(sha: string): Started;
  gate: GateDeps;
  now(): number;
}

export type LaunchOutcome =
  /** No release yet, or current.json can't be read: nothing was started. */
  | { kind: 'no-release'; message: string }
  /** Started without a gate: it already passed one, or there is nothing to roll back to. */
  | { kind: 'started'; sha: string; child: Started }
  /** Just switched to, and it passed the gate. */
  | { kind: 'kept'; sha: string; child: Started }
  /** It failed the gate: the previous release is running again, and the app opens on `banner`. */
  | { kind: 'rolled-back'; from: string; to: string; reason: RollbackReason; banner: string; child: Started };

/** Where the stub leaves the banner for the app to show once, after a rollback. */
export const bannerFile = (home: string) => path.join(home, 'banner.json');

function writeBanner(home: string, text: string, now: number): void {
  mkdirSync(home, { recursive: true });
  const file = bannerFile(home);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ text, at: new Date(now).toISOString() })}\n`);
  renameSync(tmp, file);
}

/** Start the current release, gating it if it was just switched to; roll back by itself if it fails. */
export async function launch(d: StubDeps): Promise<LaunchOutcome> {
  let cur;
  try {
    cur = readCurrent(d.home.currentFile);
  } catch (e) {
    return { kind: 'no-release', message: (e as Error).message };
  }
  if (!cur) return { kind: 'no-release', message: 'No release is installed yet.' };
  const child = d.start(cur.sha);
  const passedBefore = readRecords(d.home.recordFile).some((r) => r.step === GATE_STEP && r.to === cur.sha && r.result === 'ok');
  if (cur.previous === null || passedBefore) return { kind: 'started', sha: cur.sha, child };

  const verdict = await runGate(cur.sha, child, d.gate);
  if (verdict.kind === 'keep') {
    appendRecord(d.home.recordFile, { who: STUB_WHO, from: cur.previous, to: cur.sha, step: GATE_STEP, result: 'ok' }, d.now);
    return { kind: 'kept', sha: cur.sha, child };
  }
  await child.stop();
  const { from, to } = rollbackCurrent(d.home.currentFile, d.now);
  // As every update line reads (release.ts): from the release it came from, to the one it tried. `rolledBackShas`
  // reads `to` of a rolled-back line as the release not to offer again: the failed one, never the previous.
  appendRecord(d.home.recordFile, { who: STUB_WHO, from: to, to: from, step: GATE_STEP, result: 'rolled-back', reason: verdict.reason }, d.now);
  const banner = rollbackBanner(from, verdict.reason, to);
  writeBanner(d.home.home, banner, d.now());
  return { kind: 'rolled-back', from, to, reason: verdict.reason, banner, child: d.start(to) };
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
}

/** The variables a release's shell is started with: the allowlist, plus where its office runs. Pure. */
export function shellEnv(o: ShellOptions, dir: string): Record<string, string> {
  const port = o.port ?? OFFICE_PORT;
  return {
    ...cleanEnv(o.env),
    ICATHOS_BACKEND_ENTRY: path.join(dir, 'bin', 'agent-office.js'),
    ICATHOS_OFFICE_URL: `http://127.0.0.1:${port}`,
    PORT: String(port),
    AGENT_OFFICE_HOME: o.officeHome,
    AGENT_OFFICE_NO_OPEN: '1',
  };
}

/** Start release `sha`'s Electron shell (from its own icathos folder), with a fixed argument list and no shell. */
export function nodeShell(o: ShellOptions): (sha: string) => Started {
  return (sha) => {
    const dir = path.join(o.releasesDir, sha);
    const exe = path.join(dir, 'icathos', 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
    const child = spawn(exe, [path.join(dir, 'icathos')], {
      cwd: dir, env: shellEnv(o, dir), shell: false, windowsHide: false, stdio: ['ignore', 'pipe', 'ignore'],
      detached: process.platform !== 'win32',
    });
    const lines: ((line: string) => void)[] = [];
    const exits: ((code: number | null) => void)[] = [];
    let rest = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      const parts = (rest + d).split(/\r?\n/);
      rest = (parts.pop() ?? '').slice(-4096);
      for (const line of parts) for (const cb of lines) cb(line);
    });
    let exited: number | null | undefined;
    const onExit = (code: number | null) => {
      if (exited !== undefined) return;
      exited = code;
      for (const cb of exits) cb(code);
    };
    child.on('exit', (code) => onExit(code));
    child.on('error', () => onExit(null));
    return {
      onLine: (cb) => void lines.push(cb),
      onExit: (cb) => (exited !== undefined ? cb(exited) : void exits.push(cb)),
      async stop() {
        if (exited !== undefined || child.pid === undefined) return;
        // The shell and the office backend it started: the whole tree, since a failed release may not quit cleanly.
        if (process.platform === 'win32') await run('taskkill', ['/pid', String(child.pid), '/T', '/F'], { cwd: dir, env: cleanEnv(o.env), timeoutMs: 30_000 });
        else {
          try {
            process.kill(-child.pid, 'SIGTERM');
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
