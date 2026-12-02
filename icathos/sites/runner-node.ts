// The deploy runner's real effects (runner.ts `RunnerDeps`). Owned by the Backend desk.
//
// - Programs run with an argument list and NO shell. On Windows, npm and wrangler are `.cmd` shims, which Node won't
//   start without a shell, so they run as `node <their .js>` (the same way as S4-L2's Codex fix):
//   - npm is the npm that ships with this Node;
//   - wrangler is the site's own (`<site>/node_modules/wrangler/bin/wrangler.js`), as "Update Galexii.ps1" uses it.
//   Nothing is looked up through PATH except git.
// - A program that runs past its step's time is ended. That's this run's own child, never anyone else's process:
//   the runner never stops a process it didn't start (D-7).
// - `holders` only LISTS processes (Expo preview servers holding the folder). It never stops one.
// - The record and the lock are files under `<Icathos home>/sites`, mode 0600.
// - The live checks are read.ts's GETs: no credentials, redirects not followed, at most 4 KB read.
//
// The tests never use this file to run wrangler, npm or a deploy. They use stubs (tests/sites/runner.test.ts).

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Exe } from './recipes/recipe.js';
import { nodeDeps as readDeps } from './read.js';
import type { RunnerDeps } from './runner.js';

const OUT_MAX = 256 * 1024;

/** The program and its first arguments for one recipe program: never a shell, never a `.cmd`. `null` when it isn't installed. */
export function programFor(exe: Exe, repo: string, platform: NodeJS.Platform = process.platform, node: string = process.execPath, exists: (p: string) => boolean = existsSync): { file: string; pre: string[] } | null {
  switch (exe) {
    case 'git':
      return { file: 'git', pre: [] };
    case 'npm': {
      const cli = join(dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (exists(cli)) return { file: node, pre: [cli] };
      // On Linux and macOS Node's npm lives one folder up.
      const posix = join(dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (platform !== 'win32' && exists(posix)) return { file: node, pre: [posix] };
      return null;
    }
    case 'wrangler': {
      const js = join(repo, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
      return exists(js) ? { file: node, pre: [js] } : null;
    }
  }
}

/** The real effects. */
export function nodeRunnerDeps(): RunnerDeps {
  const read = readDeps();
  return {
    exec(exe, args, o) {
      const prog = programFor(exe, o.repo);
      if (!prog) return Promise.resolve({ code: -1, out: `${exe} was not found (for wrangler: in the site's node_modules; run its install yourself).` });
      return new Promise((done) => {
        execFile(prog.file, [...prog.pre, ...args], {
          cwd: o.cwd, env: { ...o.env }, shell: false, windowsHide: true, timeout: o.timeoutMs, maxBuffer: OUT_MAX * 4, encoding: 'utf8',
        }, (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : (err as { killed?: boolean }).killed ? 124 : 1) : 0;
          const out = `${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`;
          done({ code, out: out.length > OUT_MAX ? out.slice(-OUT_MAX) : out });
        });
      });
    },
    async readText(path, maxBytes) {
      const s = await stat(path);
      if (!s.isFile() || s.size > maxBytes) throw new Error('not a small file');
      return readFile(path, 'utf8');
    },
    async writeTextAtomic(path, text) {
      const tmp = `${path}.icathos-${process.pid}.tmp`;
      await writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
      try {
        await rename(tmp, path);
      } catch (e) {
        await unlink(tmp).catch(() => undefined);
        throw e;
      }
    },
    async append(path, line) {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, `${line}\n`, { mode: 0o600 });
    },
    async lock(path) {
      await mkdir(dirname(path), { recursive: true });
      let handle;
      try {
        handle = await open(path, 'wx', 0o600);
      } catch {
        return null;
      }
      await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`);
      await handle.close();
      return async () => {
        await unlink(path).catch(() => undefined);
      };
    },
    holders(dir) {
      return holdersOf(dir);
    },
    scanBuilt: (dir, needle) => scanBuilt(dir, needle),
    async fileNames(dir) {
      try {
        return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
      } catch {
        return null;
      }
    },
    get: read.get,
    baseEnv: () => process.env,
    now: () => Date.now(),
    sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
  };
}

/** Check 1's bounds: at most this many `*.js` files, and this many bytes read in all. */
export const SCAN_MAX_FILES = 5000;
export const SCAN_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Whether any `*.js` file under `dir` contains `needle` (check 1, as "Update Galexii.ps1" lines 251-253 search the
 * build). Read only. Directory entries that are symlinks (or anything but a plain file or folder) are skipped, so
 * nothing outside `dir` is read. `null` when `dir` can't be read or a bound is passed: unknown, never "found".
 */
export async function scanBuilt(dir: string, needle: string, max = { files: SCAN_MAX_FILES, bytes: SCAN_MAX_BYTES }): Promise<{ found: boolean; files: number } | null> {
  if (!needle) return null;
  let files = 0;
  let bytes = 0;
  const stack = [dir];
  try {
    if (!(await stat(dir)).isDirectory()) return null;
    while (stack.length) {
      const d = stack.pop()!;
      for (const e of await readdir(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (e.isFile() && e.name.endsWith('.js')) {
          if (++files > max.files) return null;
          const s = await stat(p);
          bytes += s.size;
          if (bytes > max.bytes) return null;
          if ((await readFile(p, 'utf8')).includes(needle)) return { found: true, files };
        }
      }
    }
  } catch {
    return null;
  }
  return { found: false, files };
}

/**
 * Expo preview servers (node processes whose command line names the folder and expo) holding files in `dir`, as
 * "Update Galexii.ps1" finds them (lines 103-117), and skipping Mission Control's own (`hq-2-rts`) the same way.
 * Only the process ids leave this function; command lines are never kept or shown. `null` when it can't tell.
 */
function holdersOf(dir: string): Promise<{ pid: number; name: string }[] | null> {
  const isWin = process.platform === 'win32';
  // The folder reaches PowerShell through an environment variable, never inside the command text.
  const file = isWin ? 'powershell.exe' : 'ps';
  const args = isWin
    ? ['-NoProfile', '-NonInteractive', '-Command', "$d=$env:ICATHOS_HOLD_DIR.ToLower(); Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($d) -and $_.CommandLine -match 'expo' -and $_.CommandLine -notmatch 'hq-2-rts' } | ForEach-Object { $_.ProcessId }"]
    : ['-eo', 'pid=,args='];
  const env: Record<string, string> = { ICATHOS_HOLD_DIR: dir };
  for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'PSModulePath']) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return new Promise((done) => {
    execFile(file, args, { shell: false, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env }, (err, stdout) => {
      if (err) return done(null);
      const out: { pid: number; name: string }[] = [];
      for (const line of String(stdout).split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        if (isWin) {
          if (/^[0-9]{1,10}$/.test(t)) out.push({ pid: Number(t), name: 'node.exe' });
        } else {
          const m = /^([0-9]+)\s+(.*)$/.exec(t);
          if (m && m[2].includes(dir) && /\bnode\b/.test(m[2]) && /expo/.test(m[2]) && !/hq-2-rts/.test(m[2])) out.push({ pid: Number(m[1]), name: 'node' });
        }
      }
      done(out);
    });
  });
}
