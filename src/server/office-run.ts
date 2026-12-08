// Office identity (the Icathos one-click launcher, L1; docs/icathos-office-run.md): how the launcher tells
// "my office is already running here" from "something else holds the port".
//
// - Each office start picks a random instance id: 16 random bytes, hex. It is not derived from the desktop
//   proof or any other secret, and says nothing about the machine, its paths or its accounts. It only tells
//   one office run from the next.
// - `/api/health` (public) answers it as `instance` from the moment the office listens (http/routes/pages.ts).
// - Once the office is listening, it writes `<data folder>/office-run.json`:
//   `{"pid":<int>,"port":<int>,"instance":"<32 hex>","startedAt":"<ISO 8601 UTC>"}`, exactly those keys, one
//   line. It is written to a temporary file opened exclusively, then renamed into place, so a reader never
//   sees half a file. A clean shutdown removes it, but only while it is still this run's.
// - Nothing in it is secret. The launcher compares the file's instance with the one /api/health answers on
//   the file's port, and checks the pid is alive.

import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';

export const OFFICE_RUN_FILE = 'office-run.json';

/** What office-run.json holds, in this key order. */
export interface OfficeRun {
  pid: number;
  port: number;
  instance: string;
  startedAt: string;
}

/** The instance id of each office run, by its shared context, for /api/health. */
const instances = new WeakMap<object, string>();

/** This office run's instance id, or undefined for one that was started without officeRun (a test's bare ctx). */
export function officeInstance(ctx: object): string | undefined {
  return instances.get(ctx);
}

export interface OfficeRunFile {
  /** This run's id: 32 lowercase hex characters. */
  readonly instance: string;
  /** Writes office-run.json for the port the office now listens on, once. Whether it was written. */
  publish(port: number): boolean;
  /** Removes office-run.json if it was written and is still this run's. */
  remove(): void;
}

/**
 * Picks this run's instance id (answered by /api/health for `ctx` from now on) and returns what writes and
 * removes its run file in `dataDir`. Call it before the office listens, and `publish` only once it does.
 */
export function officeRun(ctx: object, dataDir: string, pid = process.pid, now = () => new Date()): OfficeRunFile {
  const file = path.join(dataDir, OFFICE_RUN_FILE);
  const instance = randomBytes(16).toString('hex');
  instances.set(ctx, instance);
  let written = false;
  return {
    instance,
    publish(port) {
      if (written) return true;
      const run: OfficeRun = { pid, port, instance, startedAt: now().toISOString() };
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        const fd = openSync(tmp, 'wx', 0o600);
        try {
          writeSync(fd, `${JSON.stringify(run)}\n`);
        } finally {
          closeSync(fd);
        }
        renameSync(tmp, file);
        written = true;
      } catch (err) {
        rmSync(tmp, { force: true });
        console.error(`agent-office: couldn't write ${OFFICE_RUN_FILE} (${(err as NodeJS.ErrnoException).code ?? 'error'}); the Icathos launcher won't attach to this office`);
      }
      return written;
    },
    remove() {
      if (!written) return;
      written = false;
      try {
        const onDisk = JSON.parse(readFileSync(file, 'utf8')) as Partial<OfficeRun> | null;
        if (onDisk?.instance === instance) rmSync(file, { force: true });
      } catch {
        // Gone already, or not ours to judge: leave it. The launcher ignores a run file whose pid is dead.
      }
    },
  };
}
