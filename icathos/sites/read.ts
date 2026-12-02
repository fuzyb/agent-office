// Read one site's status: read-only, on this PC and the site's public live URLs. Owned by the
// Backend desk. Nothing here deploys, writes, fetches git, signs in or runs wrangler.
//
// - The deploy state file: read (at most 64 KB), never written.
// - The site's folder: read-only git commands only (rev-parse, log, ls-tree, diff --name-only),
//   each an argument list with no shell, with repository hooks, fsmonitor, external diff and
//   textconv programs turned off, no prompt, and a timeout. Nothing is fetched: "waiting" is
//   counted against this PC's copy of origin/main, and the panel says when it was last fetched.
// - The live checks: GET only, the recipe's URLs only, no credentials or cookies, redirects
//   not followed, at most 4 KB of a body read, a timeout. The body is judged and dropped.
//
// Every effect is injected (`ReadDeps`), so the tests run against throwaway repositories and a
// local server; `nodeDeps()` is the real thing.

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { SiteRecipe } from './recipes/recipe.js';
import {
  judgeCheck, parseDeployState, redact, stepsOf, unknown, VERSION_UNKNOWN, whereOf,
  type Commit, type DeployState, type Fact, type HealthStatus, type PartStatus, type SiteStatus,
} from './status.js';

/** The machine-local values for one site, from the owner's own machine (never from the recipe). */
export interface SiteLocal {
  /** The site's git folder, absolute. */
  repoPath: string;
  /** The deploy state file, absolute. */
  stateFile: string;
}

/** Validate untrusted local settings for a site; `null` when they are not usable. */
export function parseSiteLocal(v: unknown): SiteLocal | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const ok = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length <= 400 && isAbsolute(p) && !/[\u0000-\u001f]/.test(p);
  return ok(o.repoPath) && ok(o.stateFile) ? { repoPath: o.repoPath, stateFile: o.stateFile } : null;
}

export interface GitResult { code: number; stdout: string }

export interface ReadDeps {
  /** Run read-only git in `repo` with these arguments (no shell). */
  git(repo: string, args: readonly string[]): Promise<GitResult>;
  readText(path: string, maxBytes: number): Promise<string>;
  mtime(path: string): Promise<number | null>;
  /** One GET. At most `maxBytes` of the body are read (4 KB by default, never more than 64 KB). */
  get(url: string, timeoutMs: number, maxBytes?: number): Promise<{ status: number; body: string | null }>;
  now(): number;
}

const STATE_MAX = 64 * 1024;
const BODY_MAX = 4096;
/** The most of a body any check reads: a page's script tag can sit at the end of its HTML (the deploy's bundle check). */
export const BODY_MAX_PAGE = 64 * 1024;
const WAITING_MAX = 50;
const HEALTH_TIMEOUT = 10_000;
const SHA = /^[0-9a-f]{7,40}$/;

/** Every git call goes through here: fixed options that make a read run no program of the repository's. */
export const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '--no-pager'] as const;

/** The real effects: git through execFile (no shell), fs reads, and fetch with GET only. */
export function nodeDeps(): ReadDeps {
  return {
    git(repo, args) {
      return new Promise((done) => {
        execFile('git', ['-C', repo, ...GIT_SAFE, ...args], {
          shell: false, windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024, encoding: 'utf8',
          env: gitEnv(),
        }, (err, stdout) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 128) : 0;
          done({ code, stdout: String(stdout ?? '') });
        });
      });
    },
    async readText(path, maxBytes) {
      const s = await stat(path);
      if (!s.isFile() || s.size > maxBytes) throw new Error('not a small file');
      return readFile(path, 'utf8');
    },
    async mtime(path) {
      try {
        return (await stat(path)).mtimeMs;
      } catch {
        return null;
      }
    },
    async get(url, timeoutMs, maxBytes = BODY_MAX) {
      const cap = Math.max(1, Math.min(Number.isFinite(maxBytes) ? Math.floor(maxBytes) : BODY_MAX, BODY_MAX_PAGE));
      const r = await fetch(url, {
        method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { accept: 'application/json, text/html;q=0.9' }, signal: AbortSignal.timeout(timeoutMs),
      });
      let body: string | null = null;
      if (r.status === 200 && r.body) {
        const reader = r.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (size < cap) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          size += value.length;
        }
        await reader.cancel().catch(() => undefined);
        body = new TextDecoder().decode(concat(chunks).slice(0, cap));
      } else {
        await r.body?.cancel().catch(() => undefined);
      }
      return { status: r.status, body };
    },
    now: () => Date.now(),
  };
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** git's environment: only what it needs to find itself, never a token or the office's variables. */
function gitEnv(): Record<string, string> {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'LANG'];
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  for (const k of keep) {
    const v = globalThis.process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return env;
}

const US = '\u001f';

async function commitsBetween(deps: ReadDeps, repo: string, from: string, to: string, paths: readonly string[] | null): Promise<Fact<{ commits: Commit[]; more: boolean }>> {
  const args = ['log', '--no-merges', `--format=%h${US}%s`, '-n', String(WAITING_MAX + 1), `${from}..${to}`];
  if (paths) args.push('--', ...paths);
  const r = await deps.git(repo, args);
  if (r.code !== 0) return unknown('git could not list the commits since the last deploy.');
  const commits = r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [sha, ...title] = line.split(US);
    return { sha: SHA.test(sha) ? sha : '?', title: redact(title.join(' ')) };
  });
  return { kind: 'known', commits: commits.slice(0, WAITING_MAX), more: commits.length > WAITING_MAX };
}

async function isCommit(deps: ReadDeps, repo: string, sha: string): Promise<boolean> {
  if (!SHA.test(sha)) return false;
  return (await deps.git(repo, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`])).code === 0;
}

async function health(deps: ReadDeps, recipe: SiteRecipe): Promise<HealthStatus[]> {
  const out: HealthStatus[] = [];
  for (const c of recipe.checks) {
    const started = deps.now();
    const at = new Date(started).toISOString();
    const base = { id: c.id, label: c.label, part: c.part, where: whereOf(c.url), at };
    try {
      const r = await deps.get(c.url, HEALTH_TIMEOUT);
      let body: unknown = null;
      if (c.expect !== 'http-200' && r.body !== null) {
        try {
          body = JSON.parse(r.body);
        } catch {
          body = null;
        }
      }
      const j = judgeCheck(c, r.status, body);
      out.push({ ...base, state: j.state, status: r.status, ms: Math.max(0, deps.now() - started), detail: j.detail });
    } catch (e) {
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      out.push({ ...base, state: 'unknown', status: null, ms: null, detail: timeout ? `No answer in ${HEALTH_TIMEOUT / 1000} s.` : 'It could not be reached.' });
    }
  }
  return out;
}

/** Read one site's status. Never throws: whatever can't be read is `unknown`, with the reason. */
export async function readSite(recipe: SiteRecipe, local: SiteLocal, deps: ReadDeps): Promise<SiteStatus> {
  const readAt = new Date(deps.now()).toISOString();
  const repo = local.repoPath;

  let stateFact: Fact<{ state: DeployState }>;
  try {
    stateFact = parseDeployState(await deps.readText(local.stateFile, STATE_MAX), recipe);
  } catch {
    stateFact = unknown('The deploy state file could not be read on this PC.');
  }
  const state = stateFact.kind === 'known' ? stateFact.state : null;

  let main: SiteStatus['main'];
  const head = await deps.git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${recipe.branch}^{commit}`]);
  const headSha = head.stdout.trim();
  if (head.code === 0 && /^[0-9a-f]{40}$/.test(headSha)) {
    const fetchHead = await deps.git(repo, ['rev-parse', '--git-path', 'FETCH_HEAD']);
    const path = fetchHead.code === 0 ? fetchHead.stdout.trim() : '';
    const ms = path ? await deps.mtime(isAbsolute(path) ? path : join(repo, path)) : null;
    main = { kind: 'known', sha: headSha, fetchedAt: ms === null ? null : new Date(ms).toISOString() };
  } else {
    main = unknown(`This PC's copy of the site has no origin/${recipe.branch}.`);
  }
  const tip = main.kind === 'known' ? main.sha : null;

  const parts: PartStatus[] = [];
  for (const p of recipe.parts) {
    const sha = state?.commits[p.stateKey] ?? null;
    const deployed: PartStatus['deployed'] = sha ? { kind: 'known', sha } : stateFact.kind === 'unknown' ? stateFact : unknown('The state file records no deploy of it.');
    let waiting: PartStatus['waiting'];
    if (!sha) waiting = unknown('Its last deployed commit is unknown.');
    else if (!tip) waiting = unknown(main.kind === 'unknown' ? main.reason : 'unknown');
    else if (!(await isCommit(deps, repo, sha))) waiting = unknown(`Its last deployed commit ${sha} is not in this PC's copy.`);
    else waiting = await commitsBetween(deps, repo, sha, tip, p.changedPaths);
    parts.push({ id: p.id, label: p.label, worker: p.worker, deployed, version: unknown(VERSION_UNKNOWN), waiting });
  }

  let migrations: SiteStatus['migrations'] = null;
  if (recipe.migrations) {
    const last = state?.lastMigration ?? null;
    if (!last) migrations = unknown('The state file records no applied migration.');
    else if (!tip) migrations = unknown('The newest main is unknown.');
    else {
      const r = await deps.git(repo, ['ls-tree', '--name-only', tip, `${recipe.migrations.dir}/`]);
      if (r.code !== 0) migrations = unknown('git could not list the migrations.');
      else {
        const digits = recipe.migrations.digits;
        const names = r.stdout.split(/\r?\n/).map((l) => l.trim().split('/').pop() ?? '').filter((n) => new RegExp(`^[0-9]{${digits}}.*\\.sql$`).test(n)).sort();
        migrations = { kind: 'known', last, pending: names.filter((n) => n.slice(0, digits) > last).map((n) => redact(n.replace(/\.sql$/, ''), 80)) };
      }
    }
  }

  let packages: SiteStatus['packages'] = null;
  if (recipe.packageLock && recipe.packageStateKey) {
    const since = state?.commits[recipe.packageStateKey] ?? null;
    if (!since || !tip) packages = unknown('The last deployed commit or the newest main is unknown.');
    else if (!(await isCommit(deps, repo, since))) packages = unknown(`The last deployed commit ${since} is not in this PC's copy.`);
    else {
      const r = await deps.git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', since, tip, '--', recipe.packageLock]);
      packages = r.code === 0 ? { kind: 'known', changed: r.stdout.trim() !== '' } : unknown('git could not compare the package lock.');
    }
  }

  return {
    id: recipe.id, name: recipe.name, repo: recipe.repo, branch: recipe.branch, readAt,
    main,
    state: stateFact.kind === 'known' ? { kind: 'known', updatedAt: stateFact.state.updatedAt } : stateFact,
    parts, migrations, packages,
    health: await health(deps, recipe),
    steps: stepsOf(recipe),
    origin: { kind: 'live', label: 'Read from this PC and the live addresses' },
  };
}
