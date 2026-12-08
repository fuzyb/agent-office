// Icathos Stage 4, the release manager (S4-U1 in fuzyb/agent-office#42, §3.2): check, stage, build and test,
// current.json and the update record. Pure of the app: nothing here restarts, stops or starts the app, the shell or
// the office (that is the launcher stub, S4-U2). Everything outward goes through ./process.ts: git and the release's
// own build and test steps, never through a shell, with fixed argument arrays and a clean environment.
//
// Where things live (`launcherHome`), under %LOCALAPPDATA%\Icathos:
//   releases\<sha>\   a detached checkout of fuzyb/agent-office at one commit, built in place; its node_modules
//                     folders hold one junction per package, into the shared store below, and no package of its own;
//   modules\<key>\    the shared package store (fuzyb/agent-office#42 §3.2): node_modules\ and icathos\node_modules\,
//                     installed by the owner, one per package set (`packageKey`: the two lockfiles and the Electron
//                     pins). Outside releases\, so pruning a release can never take packages another release runs on;
//   cache\agent-office.git   the bare cache clone that `check` fetches into;
//   current.json      {sha, previous, at}, replaced atomically (write, then rename);
//   updates.jsonl     one line per step: who, from, to, step, result, and a redacted reason.
//
// The rules this enforces (fuzyb/agent-office#42 §3.3):
//   U-1  only the tip of origin/main of the cache clone is offered or staged (Decision 14: and only if main's checks
//        passed on it, which the caller answers);
//   U-2  a failed build or test means no switch: `prepareUpdate` never writes current.json;
//   U-5  no secret reaches a record or a result: a clean environment, and redacted first lines only;
//   U-6  a changed lockfile or Electron pin stops the update with the reason; nothing here ever installs anything
//        (Decision 15).
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { cleanEnv, firstLine, redact, run, type RunResult } from './process.js';

/** The repository the office's releases come from, and the only branch offered. */
export const OFFICE_REPO_URL = 'https://github.com/fuzyb/agent-office.git';
export const MAIN_REF = 'refs/remotes/origin/main';
const FETCH_SPEC = '+refs/heads/main:refs/remotes/origin/main';

/** A full lowercase commit SHA: the only form a release is named or recorded by. */
export const SHA = /^[0-9a-f]{40}$/;
export const isSha = (s: unknown): s is string => typeof s === 'string' && SHA.test(s);

export const PACKAGES_MESSAGE = 'This update changes packages; installing them is yours to run.';
export const ELECTRON_MESSAGE = 'This update changes the Electron version; installing it is yours to run.';
export const STORE_MESSAGE = "This version's packages aren't in the shared package store; installing them is yours to run.";

export interface LauncherHome {
  home: string;
  releasesDir: string;
  /** The shared package store: modules\<packageKey>\ (never inside releases\). */
  modulesDir: string;
  cacheRepo: string;
  currentFile: string;
  recordFile: string;
}

/** The launcher's folders under %LOCALAPPDATA% (passed in; nothing here reads the environment for paths). */
export function launcherHome(localAppData: string): LauncherHome {
  const home = path.join(path.resolve(localAppData), 'Icathos');
  return {
    home,
    releasesDir: path.join(home, 'releases'),
    modulesDir: path.join(home, 'modules'),
    cacheRepo: path.join(home, 'cache', 'agent-office.git'),
    currentFile: path.join(home, 'current.json'),
    recordFile: path.join(home, 'updates.jsonl'),
  };
}

/** Is `child` strictly inside `parent` (after resolving)? */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ---------------------------------------------------------------------------------------------------------------
// git

/** How to run things: the git program, and the environment every child gets (clean by default). */
export interface Runner {
  git?: string;
  env?: Record<string, string>;
}

const envOf = (r: Runner) => r.env ?? cleanEnv(process.env);

/** git's own switches for every call: no optional index locks, no fsmonitor, never a credential prompt. */
export function gitArgs(args: readonly string[]): string[] {
  return ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'credential.interactive=never', ...args];
}

function git(r: Runner, cwd: string, args: readonly string[], timeoutMs = 60_000, extraEnv: Record<string, string> = {}): Promise<RunResult> {
  return run(r.git ?? 'git', gitArgs(args), { cwd, env: { ...envOf(r), ...extraEnv }, timeoutMs });
}

const ok = (res: RunResult) => res.code === 0 && res.error === null;
const why = (res: RunResult) => res.error ?? firstLine(res.stderr.replace(/^(fatal|error):\s*/im, '')) ?? `git exited ${res.code}`;

async function revParse(r: Runner, cwd: string, ref: string): Promise<string | null> {
  const res = await git(r, cwd, ['rev-parse', '--verify', '--quiet', ref]);
  const out = res.stdout.trim();
  return ok(res) && out ? out : null;
}

async function tipOf(r: Runner, cacheRepo: string): Promise<string | null> {
  const tip = await revParse(r, cacheRepo, `${MAIN_REF}^{commit}`);
  return isSha(tip) ? tip : null;
}

/** Create the bare cache clone if it is missing, and make sure it points at the office repository. */
export async function ensureCache(o: Runner & { cacheRepo: string; url?: string }): Promise<{ ok: true } | { ok: false; message: string }> {
  const url = o.url ?? OFFICE_REPO_URL;
  if (!existsSync(o.cacheRepo)) {
    mkdirSync(path.dirname(o.cacheRepo), { recursive: true });
    const res = await git(o, path.dirname(o.cacheRepo), ['clone', '--bare', '--no-tags', '--quiet', '--', url, o.cacheRepo], 10 * 60_000);
    if (!ok(res)) return { ok: false, message: `Could not set up the update cache: ${why(res)}` };
  }
  // The folder must be the bare clone itself, never a repository above it that git found by walking up.
  const ceiling = { GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(o.cacheRepo)) };
  const gitDir = await git(o, o.cacheRepo, ['rev-parse', '--absolute-git-dir'], 60_000, ceiling);
  if (!ok(gitDir) || path.resolve(gitDir.stdout.trim()).toLowerCase() !== path.resolve(o.cacheRepo).toLowerCase()) {
    return { ok: false, message: "The update cache folder isn't the office repository's cache, so nothing is offered." };
  }
  const origin = await git(o, o.cacheRepo, ['config', '--get', 'remote.origin.url']);
  if (!ok(origin) || origin.stdout.trim() !== url) return { ok: false, message: 'The update cache points somewhere other than the office repository, so nothing is offered.' };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Check

export interface Commit {
  sha: string;
  title: string;
}

export type CheckResult =
  | { kind: 'offer'; current: string | null; tip: string; commits: Commit[]; more: boolean }
  | { kind: 'up-to-date'; current: string | null; tip: string }
  | { kind: 'not-offered'; current: string | null; tip: string; reason: 'checks-not-passed' | 'checks-unknown' | 'rolled-back'; message: string }
  | { kind: 'error'; message: string };

export interface CheckOptions extends Runner {
  cacheRepo: string;
  /** The installed release's SHA (current.json), or null before the first install. */
  current: string | null;
  /** Decision 14: did main's checks pass on this commit? Answered by the caller (U2); a throw means "unknown". */
  checksPassed: (sha: string) => Promise<boolean>;
  /** Releases that rolled back (from the record): not offered again until main moves. */
  rolledBack: ReadonlySet<string>;
  url?: string;
  /** How many titles "What's new" lists. */
  limit?: number;
}

/** Fetch main into the cache clone and say whether its tip is offered. Changes nothing but the cache's main ref. */
export async function checkForUpdate(o: CheckOptions): Promise<CheckResult> {
  const cache = await ensureCache(o);
  if (!cache.ok) return { kind: 'error', message: cache.message };
  const fetched = await git(o, o.cacheRepo, ['fetch', '--quiet', '--no-tags', 'origin', FETCH_SPEC]);
  if (!ok(fetched)) return { kind: 'error', message: `Could not reach the office repository: ${why(fetched)}` };
  const tip = await tipOf(o, o.cacheRepo);
  if (!tip) return { kind: 'error', message: 'The office repository has no main branch.' };
  const current = isSha(o.current) ? o.current : null;
  if (tip === current) return { kind: 'up-to-date', current, tip };
  if (o.rolledBack.has(tip)) {
    return { kind: 'not-offered', current, tip, reason: 'rolled-back', message: `${tip.slice(0, 7)} didn't start last time; it's offered again once main moves.` };
  }
  let passed: boolean;
  try {
    passed = (await o.checksPassed(tip)) === true;
  } catch {
    return { kind: 'not-offered', current, tip, reason: 'checks-unknown', message: "Couldn't confirm that main's checks passed on its latest commit." };
  }
  if (!passed) return { kind: 'not-offered', current, tip, reason: 'checks-not-passed', message: "Main's checks haven't passed on its latest commit." };

  const limit = Math.max(1, Math.min(o.limit ?? 30, 200));
  const known = current !== null && (await revParse(o, o.cacheRepo, `${current}^{commit}`)) === current;
  const range = known ? [`${current}..${tip}`] : [tip];
  const log = await git(o, o.cacheRepo, ['log', '--no-color', '--format=%H%x1f%s', '-n', String(limit + 1), ...range]);
  const commits: Commit[] = [];
  if (ok(log)) {
    for (const line of log.stdout.split('\n')) {
      const [sha, title] = line.split('\x1f');
      if (isSha(sha)) commits.push({ sha, title: redact((title ?? '').trim()).slice(0, 200) });
    }
  }
  return { kind: 'offer', current, tip, commits: commits.slice(0, limit), more: commits.length > limit };
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Stage

export type StageRefusal = 'bad-sha' | 'not-main-tip' | 'no-current' | 'electron-changed' | 'packages-changed' | 'no-package-store' | 'folder-taken';

export type StageResult =
  | { kind: 'staged'; dir: string; reused: boolean; linked: number }
  | { kind: 'refused'; reason: StageRefusal; message: string }
  | { kind: 'failed'; message: string };

export interface StageOptions extends Runner {
  cacheRepo: string;
  releasesDir: string;
  /** The shared package store (LauncherHome.modulesDir): the release links to modules\<packageKey>\. */
  modulesDir: string;
  sha: string;
  /** current.json: the release whose lockfiles and Electron pins the new one must match (Decision 15). */
  current: Current | null;
}

/** The lockfiles whose change stops an update (Decision 15). */
export const LOCKFILES = ['package-lock.json', 'icathos/package-lock.json'] as const;
/** The package.json files whose `electron` pin is compared. */
const PIN_FILES = ['package.json', 'icathos/package.json'] as const;
/** The node_modules folders a release links to the shared store, entry by entry (the same paths inside the store). */
export const MODULE_DIRS = ['node_modules', 'icathos/node_modules'] as const;

const PACKAGE_KEY = /^[0-9a-f]{16}$/;

/**
 * The package set a commit needs, as a short hash of its two lockfiles (git blob ids) and its Electron pins: the name
 * of its folder in the shared store. Two commits with the same key run on the same installed packages.
 */
export async function packageKey(r: Runner, cacheRepo: string, sha: string): Promise<string | Error> {
  const pins = await electronPins(r, cacheRepo, sha);
  if (pins instanceof Error) return pins;
  const locks: (string | null)[] = [];
  for (const file of LOCKFILES) locks.push(await blobId(r, cacheRepo, sha, file));
  return createHash('sha256').update(JSON.stringify({ locks, pins })).digest('hex').slice(0, 16);
}

/** The store folder for a package key, or null if the key isn't one (so no path is ever built from anything else). */
export function storeDir(modulesDir: string, key: string): string | null {
  if (!PACKAGE_KEY.test(key)) return null;
  const dir = path.join(path.resolve(modulesDir), key);
  return isInside(modulesDir, dir) ? dir : null;
}

async function blobId(r: Runner, cacheRepo: string, sha: string, file: string): Promise<string | null> {
  return revParse(r, cacheRepo, `${sha}:${file}`);
}

async function electronPins(r: Runner, cacheRepo: string, sha: string): Promise<string | Error> {
  const pins: (string | null)[] = [];
  for (const file of PIN_FILES) {
    const res = await git(r, cacheRepo, ['cat-file', 'blob', `${sha}:${file}`]);
    if (!ok(res)) {
      pins.push(null);
      continue;
    }
    try {
      const pkg = JSON.parse(res.stdout) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
      const pin = pkg.dependencies?.electron ?? pkg.devDependencies?.electron ?? null;
      pins.push(typeof pin === 'string' ? pin : null);
    } catch {
      return new Error(`${file} at ${sha.slice(0, 7)} isn't valid JSON.`);
    }
  }
  return JSON.stringify(pins);
}

/**
 * Check a release out into releases\<sha>\ beside the running one, and link it to its packages in the shared store
 * (modules\<packageKey>\), never to another release's folder. Refuses, creating nothing, unless `sha` is the cache's
 * main tip, its lockfiles and Electron pin match the current release's (Decision 15), and its package set is already
 * installed in the store. A folder left by an earlier failed stage is reused only if it is a clean checkout of `sha`.
 */
export async function stageRelease(o: StageOptions): Promise<StageResult> {
  if (!isSha(o.sha)) return { kind: 'refused', reason: 'bad-sha', message: 'A release is named by a full commit SHA.' };
  const tip = await tipOf(o, o.cacheRepo);
  if (tip !== o.sha) return { kind: 'refused', reason: 'not-main-tip', message: 'Only the latest commit on main is installed.' };
  if (!o.current || !isSha(o.current.sha)) {
    return { kind: 'refused', reason: 'no-current', message: "There's no installed release to compare packages with; the first install is yours to run." };
  }

  const pinsNew = await electronPins(o, o.cacheRepo, o.sha);
  const pinsOld = await electronPins(o, o.cacheRepo, o.current.sha);
  if (pinsNew instanceof Error) return { kind: 'failed', message: pinsNew.message };
  if (pinsOld instanceof Error) return { kind: 'failed', message: pinsOld.message };
  if (pinsNew !== pinsOld) return { kind: 'refused', reason: 'electron-changed', message: ELECTRON_MESSAGE };
  for (const file of LOCKFILES) {
    if ((await blobId(o, o.cacheRepo, o.sha, file)) !== (await blobId(o, o.cacheRepo, o.current.sha, file))) {
      return { kind: 'refused', reason: 'packages-changed', message: PACKAGES_MESSAGE };
    }
  }
  const key = await packageKey(o, o.cacheRepo, o.sha);
  if (key instanceof Error) return { kind: 'failed', message: key.message };
  const store = storeDir(o.modulesDir, key);
  if (!store) return { kind: 'failed', message: 'The package store folder would be outside modules.' };
  if (!existsSync(path.join(store, MODULE_DIRS[0]))) return { kind: 'refused', reason: 'no-package-store', message: STORE_MESSAGE };

  const dir = path.join(path.resolve(o.releasesDir), o.sha);
  if (!isInside(o.releasesDir, dir)) return { kind: 'failed', message: 'The release folder would be outside releases.' };
  let reused = false;
  if (existsSync(dir)) {
    if (!(await isCleanCheckout(o, o.releasesDir, dir, o.sha))) {
      return { kind: 'refused', reason: 'folder-taken', message: "A folder for this release exists and isn't a clean checkout of it; it's kept for you to look at." };
    }
    reused = true;
  } else {
    mkdirSync(o.releasesDir, { recursive: true });
    const added = await git(o, o.cacheRepo, ['worktree', 'add', '--detach', '--quiet', dir, o.sha], 10 * 60_000);
    if (!ok(added)) return { kind: 'failed', message: `Could not check the release out: ${why(added)}` };
  }

  let linked = 0;
  try {
    for (const sub of MODULE_DIRS) {
      const from = path.join(store, sub);
      if (existsSync(from)) linked += linkModules(from, path.join(dir, sub));
    }
  } catch (e) {
    return { kind: 'failed', message: `Could not link the packages: ${firstLine(String(e)) ?? 'unknown error'}` };
  }
  return { kind: 'staged', dir, reused, linked };
}

/** Is `dir` its own git checkout (not some folder above it) of exactly `sha`, with no tracked file changed? */
async function isCleanCheckout(r: Runner, releasesDir: string, dir: string, sha: string): Promise<boolean> {
  const ceiling = { GIT_CEILING_DIRECTORIES: path.resolve(releasesDir) };
  const top = await git(r, dir, ['rev-parse', '--show-toplevel'], 60_000, ceiling);
  if (!ok(top) || path.resolve(top.stdout.trim()).toLowerCase() !== path.resolve(dir).toLowerCase()) return false;
  const head = await git(r, dir, ['rev-parse', 'HEAD'], 60_000, ceiling);
  if (!ok(head) || head.stdout.trim() !== sha) return false;
  const status = await git(r, dir, ['status', '--porcelain', '--untracked-files=no'], 60_000, ceiling);
  return ok(status) && status.stdout.trim() === '';
}

/**
 * Give `to` the packages of `from` (a store folder): one junction per folder entry (to the entry's real path), a copy
 * of each file entry. Never deletes, never replaces an entry that is already there, never installs. Folders a build
 * creates at the top of node_modules (`.vite`, `.cache`) are therefore the release's own, not the store's; a build
 * writing inside a package folder still writes into the store, which every release with that package key shares.
 */
export function linkModules(from: string, to: string): number {
  mkdirSync(to, { recursive: true });
  let n = 0;
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (lstatOrNull(dst)) continue;
    if (e.isDirectory() || (e.isSymbolicLink() && lstatOrNull(realpathSync(src))?.isDirectory())) {
      symlinkSync(realpathSync(src), dst, 'junction');
      n++;
    } else if (e.isFile()) {
      copyFileSync(src, dst);
    }
  }
  return n;
}

/**
 * The release folders (names under releases\) that the given releases' packages actually live in: each top-level
 * entry of their node_modules folders (and the folders themselves) is resolved to its real path, and any that lands
 * inside another release's folder names that release. With the shared store this is empty; it is the safety net for
 * a layout where a release holds packages itself (an owner's install into a release, or one linked before the store).
 * Read-only: it lists and resolves, never follows into packages, never changes anything.
 */
export function releasesDependedOn(releasesDir: string, names: readonly string[]): Set<string> {
  const root = path.resolve(releasesDir);
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return new Set();
  }
  const out = new Set<string>();
  const owner = (p: string): string | null => {
    let real: string;
    try {
      real = realpathSync(p);
    } catch {
      return null;
    }
    const rel = path.relative(realRoot, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep)[0] ?? null;
  };
  for (const name of names) {
    if (!isSha(name)) continue;
    for (const sub of MODULE_DIRS) {
      const dir = path.join(root, name, sub);
      const self = owner(dir);
      if (self && self !== name) out.add(self);
      let entries: string[] = [];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const e of entries) {
        const o = owner(path.join(dir, e));
        if (o && o !== name && isSha(o)) out.add(o);
      }
    }
  }
  return out;
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Build and self-test

/** One build or test step: a fixed program and argument array, run in `cwd` (relative to the release folder). */
export interface Step {
  name: string;
  cwd: '.' | 'icathos';
  command: string;
  args: readonly string[];
  timeoutMs?: number;
}

/**
 * The release's build and self-test, as the package scripts define them (root `build`; icathos `build`, `typecheck`
 * and `test`), but run as `node <tool>` with fixed arrays: npm's `.cmd` shims would need a shell. `nodeExe` is the
 * host's Node (never Electron's). tests/launcher/steps.test.ts keeps these in step with the package scripts.
 */
export function defaultSteps(nodeExe: string): Step[] {
  const vite = 'node_modules/vite/bin/vite.js';
  const tsc = 'node_modules/typescript/bin/tsc';
  return [
    { name: 'build:client', cwd: '.', command: nodeExe, args: [vite, 'build'] },
    { name: 'build:server', cwd: '.', command: nodeExe, args: [tsc, '-p', 'tsconfig.server.json'] },
    { name: 'icathos:build:renderer', cwd: 'icathos', command: nodeExe, args: [`../${vite}`, 'build', '--config', 'scene/vite.config.ts'] },
    { name: 'icathos:build:shell', cwd: 'icathos', command: nodeExe, args: [`../${tsc}`, '-p', 'shell/tsconfig.json'] },
    // The one-click launcher's own code (icathos/dist/launcher), built with the release like every other part of it.
    { name: 'icathos:build:launcher', cwd: 'icathos', command: nodeExe, args: [`../${tsc}`, '-p', 'launcher/tsconfig.json'] },
    { name: 'icathos:typecheck:scene', cwd: 'icathos', command: nodeExe, args: [`../${tsc}`, '-p', 'scene/tsconfig.json'] },
    { name: 'icathos:typecheck:tests-shell', cwd: 'icathos', command: nodeExe, args: [`../${tsc}`, '-p', 'tests/shell/tsconfig.json'] },
    { name: 'icathos:typecheck:shell', cwd: 'icathos', command: nodeExe, args: [`../${tsc}`, '-p', 'shell/tsconfig.json', '--noEmit'] },
    {
      name: 'icathos:test',
      cwd: 'icathos',
      command: nodeExe,
      args: ['--import', 'tsx', '--test', 'tests/scene/*.test.ts', 'tests/shell/*.test.ts', 'tests/backend/*.test.ts'],
      timeoutMs: 20 * 60_000,
    },
  ];
}

export type BuildResult =
  | { kind: 'built'; steps: string[] }
  | { kind: 'failed'; step: string; exit: number | null; line: string | null };

const ERROR_LINE = /\b(fatal|error|errors|failed|fail|cannot|not ok)\b|✖/i;

/** The first line that reads like the error (stderr first), redacted and bounded; else the first line at all. */
export function errorLine(res: RunResult): string | null {
  if (res.error) return redact(res.error).slice(0, 200);
  for (const text of [res.stderr, res.stdout]) {
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => ERROR_LINE.test(l));
    if (line) return redact(line).slice(0, 200);
  }
  return firstLine(res.stderr) ?? firstLine(res.stdout);
}

/** Run the steps in order in the staged folder; stop at the first failure. The folder is kept either way. */
export async function buildAndTest(o: Runner & { dir: string; steps: readonly Step[] }): Promise<BuildResult> {
  const done: string[] = [];
  for (const step of o.steps) {
    const cwd = path.resolve(o.dir, step.cwd);
    if (cwd !== path.resolve(o.dir) && !isInside(o.dir, cwd)) return { kind: 'failed', step: step.name, exit: null, line: 'The step would run outside the release folder.' };
    const res = await run(step.command, step.args, { cwd, env: envOf(o), timeoutMs: step.timeoutMs ?? 10 * 60_000 });
    if (!ok(res)) return { kind: 'failed', step: step.name, exit: res.code, line: errorLine(res) };
    done.push(step.name);
  }
  return { kind: 'built', steps: done };
}

// ---------------------------------------------------------------------------------------------------------------
// current.json

export interface Current {
  sha: string;
  previous: string | null;
  at: string;
}

export class CurrentFileError extends Error {}

/** Read current.json: null if there is none yet; a CurrentFileError if it isn't a valid {sha, previous, at}. */
export function readCurrent(file: string): Current | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new CurrentFileError("current.json couldn't be read.");
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new CurrentFileError("current.json isn't valid JSON.");
  }
  const c = v as Partial<Current> | null;
  if (!c || typeof c !== 'object' || !isSha(c.sha) || !(c.previous === null || isSha(c.previous)) || typeof c.at !== 'string') {
    throw new CurrentFileError("current.json isn't a valid {sha, previous, at}.");
  }
  return { sha: c.sha, previous: c.previous, at: c.at };
}

/** Replace current.json atomically: write a new file beside it, flush it, then rename it over the old one. */
export function writeCurrent(file: string, value: Current): void {
  if (!isSha(value.sha) || !(value.previous === null || isSha(value.previous)) || typeof value.at !== 'string') {
    throw new CurrentFileError('Refusing to write an invalid current.json.');
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'wx');
  try {
    writeSync(fd, `${JSON.stringify({ sha: value.sha, previous: value.previous, at: value.at }, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw e;
  }
}

/** The switch (step 5): `sha` becomes current and the old current becomes previous. */
export function switchCurrent(file: string, sha: string, now: () => number = Date.now): Current {
  if (!isSha(sha)) throw new CurrentFileError('A release is named by a full commit SHA.');
  const old = readCurrent(file);
  if (old?.sha === sha) return old;
  const next = { sha, previous: old?.sha ?? null, at: new Date(now()).toISOString() };
  writeCurrent(file, next);
  return next;
}

/** The rollback (step 7): previous becomes current again. The failed release is no longer kept as previous. */
export function rollbackCurrent(file: string, now: () => number = Date.now): { from: string; to: string } {
  const cur = readCurrent(file);
  if (!cur || !cur.previous) throw new CurrentFileError('There is no previous release to go back to.');
  writeCurrent(file, { sha: cur.previous, previous: null, at: new Date(now()).toISOString() });
  return { from: cur.sha, to: cur.previous };
}

// ---------------------------------------------------------------------------------------------------------------
// The update record (updates.jsonl)

export type RecordResult = 'ok' | 'refused' | 'failed' | 'rolled-back';

export interface UpdateRecord {
  at: string;
  who: string;
  from: string | null;
  to: string | null;
  step: string;
  result: RecordResult;
  reason?: string;
  exit?: number | null;
}

const clean = (s: string, max: number) => redact(s.replace(/[\r\n\t]+/g, ' ')).slice(0, max);

/** Append one redacted line to the record. Only SHAs, the step, the result, an exit code and a first line. */
export function appendRecord(file: string, entry: Omit<UpdateRecord, 'at'>, now: () => number = Date.now): UpdateRecord {
  const rec: UpdateRecord = {
    at: new Date(now()).toISOString(),
    who: clean(entry.who, 60),
    from: isSha(entry.from) ? entry.from : null,
    to: isSha(entry.to) ? entry.to : null,
    step: clean(entry.step, 60),
    result: entry.result,
  };
  if (entry.reason !== undefined) rec.reason = clean(entry.reason, 300);
  if (entry.exit !== undefined) rec.exit = typeof entry.exit === 'number' && Number.isInteger(entry.exit) ? entry.exit : null;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(rec)}\n`);
  return rec;
}

/** Read the record; lines that aren't records are skipped. */
export function readRecords(file: string): UpdateRecord[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: UpdateRecord[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as UpdateRecord;
      if (r && typeof r.step === 'string' && typeof r.result === 'string') out.push(r);
    } catch {
      /* a torn last line */
    }
  }
  return out;
}

/** Releases that rolled back: `check` doesn't offer them again (main moving offers a new tip). */
export function rolledBackShas(records: readonly UpdateRecord[]): Set<string> {
  return new Set(records.filter((r) => r.result === 'rolled-back' && isSha(r.to)).map((r) => r.to as string));
}

// ---------------------------------------------------------------------------------------------------------------
// Stage, then build and test, recorded (steps 2 and 3). Never switches: current.json is the stub's (U2).

export type PrepareResult =
  | { kind: 'ready'; dir: string }
  | { kind: 'refused'; reason: StageRefusal; message: string }
  | { kind: 'failed'; step: string; exit: number | null; line: string | null; dir: string | null };

export async function prepareUpdate(
  o: Runner & { home: LauncherHome; sha: string; who: string; steps: readonly Step[]; now?: () => number },
): Promise<PrepareResult> {
  const now = o.now ?? Date.now;
  const current = readCurrent(o.home.currentFile);
  const from = current?.sha ?? null;
  const to = isSha(o.sha) ? o.sha : null;
  const rec = (e: Omit<UpdateRecord, 'at' | 'who' | 'from' | 'to'>) => appendRecord(o.home.recordFile, { who: o.who, from, to, ...e }, now);

  const staged = await stageRelease({ git: o.git, env: o.env, cacheRepo: o.home.cacheRepo, releasesDir: o.home.releasesDir, modulesDir: o.home.modulesDir, sha: o.sha, current });
  if (staged.kind === 'refused') {
    rec({ step: 'stage', result: 'refused', reason: staged.message });
    return staged;
  }
  if (staged.kind === 'failed') {
    rec({ step: 'stage', result: 'failed', reason: staged.message });
    return { kind: 'failed', step: 'stage', exit: null, line: staged.message, dir: null };
  }
  rec({ step: 'stage', result: 'ok' });

  const built = await buildAndTest({ git: o.git, env: o.env, dir: staged.dir, steps: o.steps });
  if (built.kind === 'failed') {
    rec({ step: built.step, result: 'failed', exit: built.exit, reason: built.line ?? undefined });
    return { ...built, dir: staged.dir };
  }
  rec({ step: 'build-and-test', result: 'ok' });
  return { kind: 'ready', dir: staged.dir };
}
