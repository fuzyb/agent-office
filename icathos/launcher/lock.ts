// Icathos Stage 4, S4-U2: one launcher at a time (Reviewer D, fuzyb/agent-office#76, major 1). A second shortcut
// launch while the first is still watching a new release through the health gate must not judge that release:
// its own shell would quit at once on Electron's single-instance lock, and that early exit would look like a
// failed start and ban a healthy release. So the stub takes this lock before it gates, and a second stub that
// can't take it starts nothing, judges nothing and leaves (the running app has the window).
//
// The lock must also never lock Icathos out for good (Reviewer C, fuzyb/agent-office#76, comment 7354068340): a
// stub that dies holding it (a reboot, a power cut or a log-off during the gate) leaves the file behind, and after a
// reboot its pid soon belongs to some unrelated process. So the lock records the holder's pid, when it was taken,
// and when this machine last started, and it is STALE (taken over) when any of these holds:
// - the machine has started again since it was taken (the boot time differs): nothing from before a reboot runs;
// - its pid no longer runs (signal 0, which sends nothing: no process is ever stopped here);
// - it is older than LOCK_MAX_MS, longer than any stub can hold it (the gate, the port waits and the previous
//   release's check, plus a margin), so a reused pid can't hold it past that;
// - it can't be read, and the file is older than a few seconds (a holder that died while writing it).
// A lock that is none of these is a live holder's, and is never taken.
//
// Taking over is safe against two stubs that both judged the same stale lock: the stale file is first RENAMED to a
// name of this stub's own (atomic: only one rename gets it), then read again. If what was renamed isn't the stale
// lock that was judged (another stub had already replaced it with a fresh one), it is put back with a hard link,
// which never overwrites, and this stub backs off.
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { uptime } from 'node:os';
import path from 'node:path';
import { GATE_MS } from './decide.js';

export const LOCK_NAME = 'launcher.lock';
/**
 * The longest a stub holds the lock: the port wait before starting, the gate, the port wait after stopping and the
 * previous release's check (stub.ts PORT_FREE_MS, PREVIOUS_CHECK_MS = GATE_MS), plus a margin.
 */
export const LOCK_MAX_MS = 30_000 + GATE_MS + 30_000 + GATE_MS + 5 * 60_000;
/** How far two readings of the machine's start time may differ and still be the same boot. */
export const BOOT_SLACK_MS = 2 * 60_000;
/** How long an unreadable lock file is given to finish being written before it counts as stale. */
export const UNREADABLE_GRACE_MS = 10_000;

export interface Lock {
  release(): void;
}

/** What a lock file says. */
export interface LockInfo {
  pid: number;
  /** When it was taken (ms since 1970). */
  at: number;
  /** When this machine last started, as the holder read it (ms since 1970). */
  boot: number;
}

/** What the lock check needs from the machine (injected for the tests). */
export interface LockEnv {
  pid: number;
  now(): number;
  /** When this machine last started (ms since 1970). */
  boot(): number;
  /** Whether a process with this pid runs now. */
  runs(pid: number): boolean;
}

/** Whether a process with this pid runs now (signal 0 only checks; it sends nothing). */
export function pidRuns(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it runs, as someone else. ESRCH: it doesn't.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export const nodeLockEnv = (): LockEnv => ({ pid: process.pid, now: Date.now, boot: () => Date.now() - uptime() * 1000, runs: pidRuns });

/** The lock file's text, or null when it doesn't say all three. */
export function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
    return v && ok(v.pid) && ok(v.at) && ok(v.boot) ? { pid: v.pid, at: v.at, boot: v.boot } : null;
  } catch {
    return null;
  }
}

/** Why a lock is stale (taken over), or null when it is a live holder's (never taken). */
export function staleWhy(info: LockInfo, env: LockEnv): string | null {
  if (Math.abs(info.boot - env.boot()) > BOOT_SLACK_MS) return 'the machine has started again since it was taken';
  if (!env.runs(info.pid)) return 'its stub no longer runs';
  const age = env.now() - info.at;
  if (age > LOCK_MAX_MS) return 'it is older than any stub holds it';
  if (age < -BOOT_SLACK_MS) return 'it was taken in the future';
  return null;
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Take the launcher lock in `home`, or return null when a live stub holds it (see the header for what is stale).
 * `env` is the machine (injected for the tests).
 */
export function takeLock(home: string, env: LockEnv = nodeLockEnv()): Lock | null {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, LOCK_NAME);
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd: number;
    try {
      fd = openSync(file, 'wx');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const seen = readText(file);
      if (seen === null) continue; // gone meanwhile: try again
      const info = parseLock(seen);
      if (info) {
        if (staleWhy(info, env) === null) return null; // a live holder's: never taken
      } else {
        // Unreadable: a holder may be writing it this moment. Only an old one is stale.
        let age: number;
        try {
          age = env.now() - statSync(file).mtimeMs;
        } catch {
          continue;
        }
        if (age < UNREADABLE_GRACE_MS) return null;
      }
      // Stale: move it aside to a name of our own (atomic), then make sure it is the one we judged.
      const aside = `${file}.stale-${env.pid}-${attempt}`;
      try {
        renameSync(file, aside);
      } catch {
        continue; // another stub moved it first: look again
      }
      if (readText(aside) !== seen) {
        // We moved someone's fresh lock: put it back without overwriting anything, and back off.
        try {
          linkSync(aside, file);
        } catch {
          /* a third stub's lock is there now; theirs stands */
        }
        try {
          unlinkSync(aside);
        } catch {
          /* already gone */
        }
        return null;
      }
      try {
        unlinkSync(aside);
      } catch {
        /* already gone */
      }
      continue;
    }
    const mine = `${JSON.stringify({ pid: env.pid, at: env.now(), boot: Math.round(env.boot()) })}\n`;
    try {
      writeSync(fd, mine);
    } finally {
      closeSync(fd);
    }
    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        // Only our own lock: never remove one a later stub took over.
        if (readText(file) === mine) {
          try {
            unlinkSync(file);
          } catch {
            /* already gone */
          }
        }
      },
    };
  }
  return null;
}
