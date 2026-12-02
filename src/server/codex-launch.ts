// How to start the installed Codex for `codex app-server` (codex-limits.ts) WITHOUT a shell, on Windows too.
// (Stage 4, S4-L2: icathos/docs/stage4-plan.md §2.1, L-5.)
//
// On Windows, an npm install puts only a `codex.cmd` shim on PATH, and a .cmd can't be started without a shell,
// so the limits stayed unknown there. npm's own shim runs `node <npm>/node_modules/@openai/codex/bin/codex.js`;
// this does the same, as Mission Control does, with the office's own Node (`process.execPath`) and fixed
// arguments. Failing that, the native `codex.exe` npm keeps under the package's `vendor/` folder.
//
// The resolved file is validated before it's ever run: an absolute path, a regular file, and its real path
// (after links and junctions) inside that npm folder's `node_modules/@openai`. Anything else is refused (null:
// the limits stay unknown). Only file metadata is looked at (existence, kind, real path); no file is read.

import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

/** A command and its fixed arguments, started with `shell: false`. */
export interface CodexLaunch {
  command: string;
  args: string[];
}

export interface CodexLaunchDeps {
  platform: NodeJS.Platform;
  arch: string;
  /** The Node that runs codex.js: the office's own. */
  node: string;
  realpath(p: string): string;
  isFile(p: string): boolean;
}

const defaults: CodexLaunchDeps = {
  platform: process.platform,
  arch: process.arch,
  node: process.execPath,
  realpath: (p) => realpathSync(p),
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
};

/** `file`'s real path when it's a regular file whose real path is inside `root`'s real path; else null. */
function inside(file: string, root: string, deps: CodexLaunchDeps): string | null {
  try {
    const realRoot = deps.realpath(root);
    const realFile = deps.realpath(file);
    const rel = path.relative(realRoot, realFile);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return deps.isFile(realFile) ? realFile : null;
  } catch {
    return null;
  }
}

/**
 * How to start `codex` as resolved on PATH (`resolveCommand('codex')`), with no shell; null when it can't
 * be started safely (the limits then stay unknown).
 * - Not Windows, or Windows with `codex.exe`: that absolute file, as it is.
 * - Windows with an npm `codex.cmd` / `codex.bat` shim: the office's Node with `<shim dir>/node_modules/@openai/codex/bin/codex.js`,
 *   else the package's native `codex.exe` under `vendor/<triple>/codex/`, each validated as above.
 */
export function codexLaunch(codex: string | null, deps: CodexLaunchDeps = defaults): CodexLaunch | null {
  if (!codex || !path.isAbsolute(codex)) return null;
  const shim = /\.(cmd|bat)$/i.test(codex);
  if (deps.platform !== 'win32') return shim ? null : { command: codex, args: [] };
  if (!shim) return /\.exe$/i.test(codex) ? { command: codex, args: [] } : null;
  const openai = path.join(path.dirname(codex), 'node_modules', '@openai');
  // codex.js only with a Node that is an absolute, existing file (the office's own).
  const nodeOk = path.isAbsolute(deps.node) && deps.isFile(deps.node);
  const js = nodeOk ? inside(path.join(openai, 'codex', 'bin', 'codex.js'), openai, deps) : null;
  if (js) return { command: deps.node, args: [js] };
  const triple = deps.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const pkg = `codex-win32-${deps.arch === 'arm64' ? 'arm64' : 'x64'}`;
  for (const base of [path.join(openai, 'codex'), path.join(openai, pkg), path.join(openai, 'codex', 'node_modules', '@openai', pkg)]) {
    const exe = inside(path.join(base, 'vendor', triple, 'codex', 'codex.exe'), openai, deps);
    if (exe) return { command: exe, args: [] };
  }
  return null;
}
