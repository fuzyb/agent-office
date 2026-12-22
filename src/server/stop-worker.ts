// Stops a worker before its worktree is looked at and deleted (workers/worktree.ts, sendHome): its own process, and
// what it left running, as far as that can be known. A job that goes on could write to a folder that's about to go.
import { execFile } from 'node:child_process';
import type { Pty } from './ptys.js';
import { cwds, inside, processes, type Proc } from './services.js';

const END_MS = 10_000;
const LEFT_MS = 3000;
const POLL_MS = 100;
const UNKNOWN = "the office couldn't tell what it left running";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
const end = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(pid, signal);
  } catch {
    // already gone
  }
};
const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const stop = Date.now() + ms; !done(); await new Promise((r) => setTimeout(r, POLL_MS))) if (Date.now() >= stop) return false;
  return true;
};

/** Every process, by id; undefined when the list couldn't be read, which any real one shows by holding this process. On Windows `args` is only when it started and its program's name: a command line may hold a secret. */
async function snapshot(): Promise<Map<number, Proc> | undefined> {
  if (process.platform !== 'win32') return whole(await processes());
  const list = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.Ticks, $_.Name }";
  const out = await new Promise<string>((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', list], { encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, text) => resolve(err ? '' : text));
  });
  const procs = new Map<number, Proc>();
  for (const line of out.split('\n')) {
    const m = /^(\d+) (\d+) (\d+ .*)$/.exec(line.trim());
    if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] });
  }
  return whole(procs);
}
const whole = (procs: Map<number, Proc>) => (procs.has(process.pid) ? procs : undefined);

/**
 * What `pid` started, and what that started. Nothing unless `pid` is this office's own child, or its terminal
 * host's: an id that's out of date may be anyone's process by now.
 */
export function startedBy(pid: number, procs: ReadonlyMap<number, Proc>, office = process.pid): number[] {
  const root = procs.get(pid);
  if (pid <= 1 || !root || (root.ppid !== office && !/\bptyhost\b/.test(procs.get(root.ppid)?.args ?? ''))) return [];
  const found = new Set([pid]);
  for (let before = 0; before !== found.size; ) {
    before = found.size;
    for (const [id, p] of procs) {
      const parent = found.has(p.ppid) ? procs.get(p.ppid) : undefined;
      // Windows never clears the parent of a process whose parent has ended, and gives ids out again: an older one isn't its child.
      if (parent && (process.platform !== 'win32' || Number.parseInt(p.args) >= Number.parseInt(parent.args))) found.add(id);
    }
  }
  // An office it started has this very process under it: whatever that is, it isn't a job it left behind.
  if (found.has(office)) return [];
  found.delete(pid);
  return [...found];
}

/** Stops a worker's process and what it started, and waits until they have ended. Says what didn't, or ''. */
export async function stopWorker(proc: Pick<Pty, 'pid' | 'kill'>, list = snapshot): Promise<string> {
  const { pid } = proc;
  const before = await list();
  const started = before ? startedBy(pid, before) : [];
  try {
    proc.kill();
  } catch {
    // already gone
  }
  if (pid > 1 && !(await until(() => !alive(pid), END_MS))) return "its process didn't end";
  if (!before) return UNKNOWN;
  const running = () => started.filter(alive);
  if (!running().length) return '';
  // Its id may have gone to another process meanwhile: only what's still the same one is stopped.
  const now = await list();
  if (!now) return UNKNOWN;
  const same = running().filter((id) => now.get(id)?.args === before.get(id)!.args);
  for (const id of same) end(id, 'SIGTERM');
  if (await until(() => !same.some(alive), LEFT_MS)) return '';
  for (const id of same) end(id, 'SIGKILL');
  return (await until(() => !same.some(alive), LEFT_MS)) ? '' : 'something it started is still running';
}

/** Whether any process works in `dir`, which only macOS and Linux can say. What a worker that had already stopped left running is found this way. Throws when it can't be told. */
export async function inUse(dir: string): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const at = await cwds([...(await processes()).keys()]);
  if (!at.get(process.pid)) throw new Error('the list of processes could not be read');
  return [...at.values()].some((cwd) => !!cwd && inside(dir, cwd));
}
