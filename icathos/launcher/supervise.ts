// The one-click launcher's restart (the one-click launcher design, L8; section 7): what the resident launcher does
// while the app is open, besides passing focus requests on. And the supervisor lock it holds meanwhile.
//
// THE RESTART. When an update is built and tested and its moment has come, the office's update process writes
// `<launcher home>\restart-request.json` (restart.ts, L6). The resident launcher looks for it at each tick and:
//   1. reads it, and refuses (records and removes) anything that isn't exactly one request;
//   2. refuses it while this launcher ATTACHED to an office it didn't start: that office isn't the app's to stop, so
//      the switch can't happen ("This office was started outside Icathos. Close it when idle, open Icathos, then
//      update." the design's section 2.6); recorded, so the office and its panel can say so rather than "Restarting";
//   3. refuses one dated before this launcher started (it was meant for an app that has since closed);
//   4. judges it against facts it reads afresh, never the request's word (restart.ts judgeRestartRequest): fresh,
//      main's tip in the cache clone, not running, not rolled back, staged, and its build and self-test passed in the
//      record since the running release was switched to. And the staged release must have its Electron program;
//   5. accepted: removes the request, asks the app to quit over the shell's stdin (SHELL_QUIT_FOR_UPDATE_LINE: the
//      shell closes its windows and stops the office it started), waits for the shell to exit, then for the port to
//      free, checks current.json hasn't moved meanwhile, and only then switches it (release.ts switchCurrent);
//   6. starts the new current through the stub's `launch`, unchanged: a release just switched to is GATED (health,
//      version, app.ready, no early exit), and rolls back by itself if it fails (stub.ts). The launcher stays resident
//      for whatever runs afterwards (the new release, or the previous one after a rollback).
// Every refusal and failure is one line in the update record (`restart`, refused or failed, a fixed reason): SHAs,
// the step, the result, the reason. No path, no name, no secret. The request is removed once judged, only if it is
// still the one judged (a newer one waits for its own turn).
//
// What it never does: stop a process. It asks the shell to quit and waits. A shell that doesn't quit in time keeps
// running and nothing is switched; an office that outlives its shell keeps the port and nothing is switched. A shell
// that exits by itself (a crash) ends the launcher's residency and kills nothing: its office, still up, is attached
// to by the next click (attach.ts). It never reads the desktop proof, adds no route, and opens nothing but loopback
// GETs (the gate's) and one `git rev-parse` in the cache clone.
//
// THE SUPERVISOR LOCK (fuzyb/agent-office#101, Reviewer C's minor): `<launcher home>\supervisor.json`, taken by the
// launcher that stays resident. It now follows lock.ts's takeover rules rather than "unreadable or dead: unlink":
//   - an unreadable lock is a live holder's while it is fresh (UNREADABLE_GRACE_MS): a launcher may be writing it
//     this moment. Only an old one is stale; so is one stamped well in the future (BOOT_SLACK_MS), as lock.ts treats
//     a lock "taken in the future", so a clock that jumped back can't lock Icathos out until it catches up;
//   - a readable one is a live holder's while its launcher runs, from the same boot (no age limit: the app may stay
//     open for days);
//   - a stale one is RENAMED aside to a name of this launcher's own (atomic: only one rename wins), then compared
//     with what was judged. If it isn't that (another launcher already put its fresh lock there), it is put back with
//     a hard link, which never overwrites, and this launcher backs off.
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { versionOf, type OfficeAnswer } from './gate.js';
import { BOOT_SLACK_MS, UNREADABLE_GRACE_MS } from './lock.js';
import { cleanEnv, run } from './process.js';
import { appendRecord, gitArgs, isSha, MAIN_REF, readCurrent, readRecords, rolledBackShas, switchCurrent, type Current, type LauncherHome } from './release.js';
import { judgeRestartRequest, readRestartRequest, removeRestartRequest, restartRequestFile } from './restart.js';
import { bannerFile, electronExe, PORT_FREE_MS, SHELL_QUIT_FOR_UPDATE_LINE, STUB_WHO, type LaunchOutcome, type Started } from './stub.js';

// ── The supervisor lock ─────────────────────────────────────────────────────────

/** What the supervisor file says: the resident launcher's pid, this machine's start time, and when it was taken. */
export interface Holder {
  pid: number;
  boot: number;
  at: number;
}

/** What judging the lock needs from the machine (injected for the tests). */
export interface LockMachine {
  pid: number;
  pidRuns(pid: number): boolean;
  /** When this machine last started (ms since 1970). */
  boot(): number;
  now(): number;
}

/** The supervisor file's text as a holder, or null when it isn't one (older launchers wrote `boot` unrounded). */
export function parseHolder(text: string): Holder | null {
  try {
    const v = JSON.parse(text) as Partial<Holder> | null;
    if (!v || typeof v !== 'object' || !Number.isSafeInteger(v.pid) || (v.pid as number) <= 0) return null;
    if (typeof v.boot !== 'number' || !Number.isFinite(v.boot) || typeof v.at !== 'number' || !Number.isFinite(v.at)) return null;
    return { pid: v.pid as number, boot: v.boot, at: v.at };
  } catch {
    return null;
  }
}

/** Whether a holder is a launcher running now: the same boot, and its pid runs. */
export function supervisorLive(h: Holder | null, d: Pick<LockMachine, 'pidRuns' | 'boot'>): boolean {
  return h !== null && Math.abs(h.boot - d.boot()) <= BOOT_SLACK_MS && d.pidRuns(h.pid);
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

const inode = (file: string): bigint | null => {
  try {
    return statSync(file, { bigint: true }).ino;
  } catch {
    return null;
  }
};

/** Whether an unreadable lock file may still be being written by a live launcher: fresh, and not from the future. */
function mayBeMidWrite(file: string, now: number): boolean | null {
  let mtime: number;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    return null; // gone meanwhile
  }
  const age = now - mtime;
  return age < UNREADABLE_GRACE_MS && age >= -BOOT_SLACK_MS;
}

/**
 * Take the supervisor lock at `file`: 'mine', or 'held' by a live launcher (or one that may be writing it now). A
 * stale lock is taken over with lock.ts's rename-aside rule, so of two launchers that judge the same stale lock, the
 * one that finds a fresh lock already there backs off and leaves it exactly as it was.
 */
export function takeSupervisorLock(file: string, d: LockMachine): 'mine' | 'held' {
  mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd: number;
    try {
      fd = openSync(file, 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const seen = readText(file);
      const seenIno = inode(file);
      if (seen === null) continue; // gone meanwhile: try again
      const holder = parseHolder(seen);
      if (holder) {
        if (supervisorLive(holder, d)) return 'held';
      } else {
        const fresh = mayBeMidWrite(file, d.now());
        if (fresh === null) continue;
        if (fresh) return 'held';
      }
      // Stale: move it aside to a name of this launcher's own (atomic), then make sure it is the one judged.
      const aside = `${file}.stale-${d.pid}-${attempt}`;
      try {
        renameSync(file, aside);
      } catch {
        continue; // another launcher moved it first: look again
      }
      const movedIno = inode(aside);
      if (readText(aside) !== seen || (seenIno !== null && movedIno !== null && movedIno !== seenIno)) {
        // Someone's fresh lock was moved: put it back without overwriting anything, and back off.
        try {
          linkSync(aside, file);
        } catch {
          /* a third launcher's lock is there now; theirs stands */
        }
        try {
          unlinkSync(aside);
        } catch {
          /* already gone */
        }
        return 'held';
      }
      try {
        unlinkSync(aside);
      } catch {
        /* already gone */
      }
      continue;
    }
    try {
      writeSync(fd, `${JSON.stringify({ pid: d.pid, boot: Math.round(d.boot()), at: d.now() })}\n`);
    } finally {
      closeSync(fd);
    }
    return 'mine';
  }
  return 'held';
}

// ── The restart ─────────────────────────────────────────────────────────────────

/** The update record's step for what the launcher does with a restart request. */
export const RESTART_STEP = 'restart';
/** The owner-facing refusal while attached (the design's section 2.6, word for word). */
export const ATTACHED_REFUSAL = 'This office was started outside Icathos. Close it when idle, open Icathos, then update.';
/** How long the app is given to close after it is asked to quit for the update. */
export const QUIT_MS = 60_000;
/** How often the waits look again. */
export const WAIT_STEP_MS = 1000;

/** The fixed reasons the launcher records (each names no path, no person and no secret). */
export const RESTART_REASONS = {
  unreadable: "the restart request isn't readable",
  beforeStart: 'the restart request is from before Icathos was opened',
  noCurrent: "current.json can't be read",
  noElectron: 'that version has no Electron program',
  notAsked: "the app couldn't be asked to close, so nothing was switched",
  notClosed: "the app didn't close in time, so nothing was switched",
  portBusy: "the office didn't leave the port, so nothing was switched",
  moved: 'current.json changed while the app closed, so nothing was switched',
  switchFailed: "current.json couldn't be switched, so nothing was switched",
} as const;

export interface SuperviseDeps {
  home: Pick<LauncherHome, 'home' | 'currentFile' | 'recordFile' | 'releasesDir' | 'cacheRepo'>;
  /** The app was opened on an office this launcher didn't start (attach.ts): never switched. */
  attached: boolean;
  /** When this launcher started (ms): requests from before it are refused. */
  since: number;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** One GET to the office on the port (the gate's): null when nothing answers. */
  get(path: '/api/health' | '/api/version'): Promise<OfficeAnswer>;
  /** The cache clone's main tip now (no fetch), or null when it can't be read. */
  tip(cacheRepo: string): Promise<string | null>;
  exists(file: string): boolean;
  log(line: string): void;
  /** Start the current release again: the stub's `launch` with the launcher's own deps (gated when just switched). */
  relaunch(): Promise<LaunchOutcome>;
  /** Whether the app's program never started at all (already said and logged): the run then ends as a failure. */
  failed(): boolean;
}

export interface Supervisor {
  /** A tick: notice a restart request (cheap: one lstat). Acted on by `resident`. */
  poll(): void;
  /** Stay resident for `first` and whatever a restart starts after it; the launcher's exit code when the app closes. */
  resident(first: Started): Promise<number>;
}

const short = (sha: string) => sha.slice(0, 7);

interface ExitWatch {
  done: boolean;
  code: number | null;
  promise: Promise<void>;
}

function watchExit(child: Started): ExitWatch {
  const w = { done: false, code: null } as ExitWatch;
  w.promise = new Promise<void>((resolve) => child.onExit((code) => {
    w.done = true;
    w.code = code;
    resolve();
  }));
  return w;
}

/** The file's identity, so an unremovable non-request is refused once, not at every tick. */
function signature(file: string): string | null {
  try {
    const s = lstatSync(file, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    return null;
  }
}

type Handled = { kind: 'stay' } | { kind: 'switched'; child: Started } | { kind: 'end'; code: number };

export function restartSupervisor(d: SuperviseDeps): Supervisor {
  const file = restartRequestFile(d.home.home);
  let attached = d.attached;
  let pending = false;
  let handling = false;
  let wake: (() => void) | null = null;
  let ignored: string | null = null;

  const record = (from: string | null, to: string | null, result: 'refused' | 'failed' | 'ok', reason?: string) => {
    try {
      appendRecord(d.home.recordFile, { who: STUB_WHO, from, to, step: RESTART_STEP, result, ...(reason ? { reason } : {}) }, d.now);
    } catch {
      d.log('the update record could not be written');
    }
  };

  const banner = (text: string) => {
    try {
      mkdirSync(d.home.home, { recursive: true });
      const target = bannerFile(d.home.home);
      const tmp = `${target}.${process.pid}.tmp`;
      const fd = openSync(tmp, 'w', 0o600);
      try {
        writeSync(fd, `${JSON.stringify({ text, at: new Date(d.now()).toISOString() })}\n`);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, target);
    } catch {
      d.log('the banner could not be written');
    }
  };

  /** Ask until `ok` says yes or `ms` passes. */
  const until = async (ms: number, ok: () => boolean | Promise<boolean>): Promise<boolean> => {
    const start = d.now();
    for (;;) {
      if (await ok()) return true;
      if (d.now() - start >= ms) return false;
      await d.sleep(WAIT_STEP_MS);
    }
  };

  /** What a start (after a switch, or of the unswitched current) leaves the launcher with. */
  const started = async (sha: string): Promise<Handled> => {
    let out: LaunchOutcome;
    try {
      out = await d.relaunch();
    } catch (e) {
      d.log(`the new start failed before anything ran: ${(e as Error)?.message ?? String(e)}`);
      banner(`Icathos closed for the update to ${short(sha)}, but couldn't start again. Open Icathos again; the details are in the launcher log.`);
      return { kind: 'end', code: 1 };
    }
    d.log(`launch after the restart: ${out.kind}`);
    switch (out.kind) {
      case 'started':
      case 'kept':
        return { kind: 'switched', child: out.child };
      case 'rolled-back':
        d.log(out.banner);
        return out.child ? { kind: 'switched', child: out.child } : { kind: 'end', code: 1 };
      case 'port-busy':
        banner(`Icathos switched to ${short(sha)}, but the port was still in use, so it wasn't started. Open Icathos again; it starts ${short(sha)} and checks it.`);
        return { kind: 'end', code: 1 };
      case 'no-release':
        d.log(`no release to start: ${out.message}`);
        return { kind: 'end', code: 1 };
      case 'busy':
      case 'handed-off':
        return { kind: 'end', code: 0 };
    }
  };

  const handle = async (child: Started, w: ExitWatch): Promise<Handled> => {
    const req = readRestartRequest(d.home.home);
    let cur: Current | null = null;
    let curOk = true;
    try {
      cur = readCurrent(d.home.currentFile);
    } catch {
      curOk = false;
    }
    const from = cur?.sha ?? null;
    const refuse = (reason: string, to: string | null): Handled => {
      record(from, to, 'refused', reason);
      d.log(`restart request refused: ${reason}`);
      return { kind: 'stay' };
    };

    if (!req) {
      const sig = signature(file);
      if (sig === null) return { kind: 'stay' }; // gone meanwhile
      refuse(RESTART_REASONS.unreadable, null);
      try {
        unlinkSync(file);
      } catch {
        /* a folder or held open: remembered, so it is refused only once */
      }
      ignored = signature(file);
      return { kind: 'stay' };
    }
    const done = (reason: string) => {
      removeRestartRequest(d.home.home, req.id);
      return refuse(reason, req.sha);
    };
    if (attached) return done(ATTACHED_REFUSAL);
    if (Date.parse(req.at) < d.since) return done(RESTART_REASONS.beforeStart);
    if (!curOk) return done(RESTART_REASONS.noCurrent);
    let tip: string | null;
    try {
      tip = await d.tip(d.home.cacheRepo);
    } catch {
      tip = null;
    }
    const records = readRecords(d.home.recordFile);
    const verdict = judgeRestartRequest(req, {
      now: d.now(), current: cur, records, tip: isSha(tip) ? tip : null, rolledBack: rolledBackShas(records),
      releaseExists: (sha) => isSha(sha) && d.exists(path.join(d.home.releasesDir, sha)),
    });
    if (!verdict.ok) return done(verdict.reason);
    if (!d.exists(electronExe(d.home.releasesDir, req.sha))) return done(RESTART_REASONS.noElectron);
    if (w.done) return { kind: 'stay' }; // the app closed meanwhile: the residency ends; the request stays unjudged

    // Accepted: this request is used up, whatever follows.
    removeRestartRequest(d.home.home, req.id);
    d.log(`restart into ${short(req.sha)}: asking the app to close`);
    if (!child.send(SHELL_QUIT_FOR_UPDATE_LINE) && !w.done) {
      record(from, req.sha, 'failed', RESTART_REASONS.notAsked);
      d.log(`restart into ${short(req.sha)}: ${RESTART_REASONS.notAsked}`);
      return { kind: 'stay' };
    }
    if (!(await until(QUIT_MS, () => w.done))) {
      record(from, req.sha, 'failed', RESTART_REASONS.notClosed);
      d.log(`restart into ${short(req.sha)}: ${RESTART_REASONS.notClosed}`);
      return { kind: 'stay' };
    }
    d.log(`the app closed for the update (exit ${w.code})`);
    if (!(await until(PORT_FREE_MS, async () => (await d.get('/api/health')) === null))) {
      // The office outlived its shell: it isn't stopped here (nothing is), and nothing is switched.
      record(from, req.sha, 'failed', RESTART_REASONS.portBusy);
      d.log(`restart into ${short(req.sha)}: ${RESTART_REASONS.portBusy}`);
      const running = versionOf(await d.get('/api/version'));
      banner(`Icathos closed for the update to ${short(req.sha)}, but the office${running && isSha(running) ? ` (${short(running)})` : ''} didn't stop, so nothing was switched. Close the office when its workers are idle, then open Icathos and update again.`);
      return { kind: 'end', code: 1 };
    }
    let now: Current | null = null;
    try {
      now = readCurrent(d.home.currentFile);
    } catch {
      now = null;
    }
    if (now?.sha !== from) {
      record(from, req.sha, 'failed', RESTART_REASONS.moved);
      d.log(`restart into ${short(req.sha)}: ${RESTART_REASONS.moved}`);
      return started(now?.sha ?? req.sha);
    }
    try {
      switchCurrent(d.home.currentFile, req.sha, d.now);
    } catch {
      record(from, req.sha, 'failed', RESTART_REASONS.switchFailed);
      d.log(`restart into ${short(req.sha)}: ${RESTART_REASONS.switchFailed}`);
      return started(from ?? req.sha);
    }
    record(from, req.sha, 'ok');
    d.log(`switched to ${short(req.sha)}; starting it through the gate`);
    return started(req.sha);
  };

  return {
    poll() {
      if (handling) return;
      const sig = signature(file);
      if (sig === null || sig === ignored) return;
      pending = true;
      wake?.();
    },
    async resident(first) {
      let child = first;
      let w = watchExit(child);
      for (;;) {
        const event = await new Promise<'exit' | 'request'>((resolve) => {
          if (w.done) return resolve('exit');
          if (pending) return resolve('request');
          wake = () => resolve('request');
          void w.promise.then(() => resolve('exit'));
        });
        wake = null;
        if (event === 'exit' || w.done) {
          // A shell that closed by itself (or crashed): nothing is stopped; its office, if still up, is attached to next.
          if (d.failed()) return 1;
          d.log(`the app closed (exit ${w.code})`);
          return 0;
        }
        pending = false;
        handling = true;
        let r: Handled;
        try {
          r = await handle(child, w);
        } finally {
          handling = false;
        }
        if (r.kind === 'end') return r.code;
        if (r.kind === 'switched') {
          child = r.child;
          w = watchExit(child);
          attached = false; // every start after a restart starts its own office
        }
      }
    },
  };
}

/** The cache clone's main tip, from git, with the launcher's clean environment and no prompt (no fetch). */
export async function readMainTip(cacheRepo: string): Promise<string | null> {
  const res = await run('git', gitArgs(['rev-parse', '--verify', '--quiet', `${MAIN_REF}^{commit}`]), { cwd: cacheRepo, env: cleanEnv(process.env), timeoutMs: 60_000 });
  const out = res.stdout.trim();
  return res.code === 0 && isSha(out) ? out : null;
}
