// Icathos Stage 4, S4-U2: one launcher at a time (Reviewer D, fuzyb/agent-office#76, major 1). A second shortcut
// launch while the first is still watching a new release through the health gate must not judge that release:
// its own shell would quit at once on Electron's single-instance lock, and that early exit would look like a
// failed start and ban a healthy release. So the stub takes this lock before it gates, and a second stub that
// can't take it starts nothing, judges nothing and leaves (the running app has the window).
//
// The lock is a file created exclusively in the launcher home, holding the owner's pid. A lock whose pid no
// longer runs (a stub that crashed) is stale, and is taken over. Asking whether a pid runs is signal 0, which
// sends nothing: no process is ever stopped here.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';

export const LOCK_NAME = 'launcher.lock';

export interface Lock {
  release(): void;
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

/**
 * Take the launcher lock in `home`, or return null when another running stub holds it. `runs` decides whether
 * a recorded pid still runs (injected for the tests).
 */
export function takeLock(home: string, pid: number = process.pid, runs: (pid: number) => boolean = pidRuns): Lock | null {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, LOCK_NAME);
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number;
    try {
      fd = openSync(file, 'wx');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let holder = NaN;
      try {
        holder = Number(readFileSync(file, 'utf8').trim().split(/\s+/)[0]);
      } catch {
        // gone meanwhile: try again
      }
      if (runs(holder)) return null;
      // Stale: its stub is gone. Take it over (once).
      try {
        unlinkSync(file);
      } catch {
        /* someone else took it over first; the next attempt sees theirs */
      }
      continue;
    }
    try {
      writeSync(fd, `${pid} ${new Date().toISOString()}\n`);
    } finally {
      closeSync(fd);
    }
    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        try {
          // Only our own lock: never remove one a later stub took over.
          if (Number(readFileSync(file, 'utf8').trim().split(/\s+/)[0]) === pid) unlinkSync(file);
        } catch {
          /* already gone */
        }
      },
    };
  }
  return null;
}
