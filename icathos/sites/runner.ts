// The deploy runner (S4-D2; icathos/docs/stage4-plan.md section 4.2): runs one site's recipe, once, because the
// owner clicked Deploy. Owned by the Backend desk. Merging it needs Sky's OK.
//
// What it will and won't do:
// - **Only on the owner's own click.** `deploy()` is the only entry, and it needs the owner's typed confirmation
//   ("<site> <short commit>", the same rule as the owner route, src/server/http/routes/icathos-owner.ts). The owner
//   check, desktop-only and the desktop proof are the route's (S4-M4), and the route hands them in as `recheck()`.
//   There's no timer, schedule, retry or automatic deploy anywhere in here.
// - **Re-checked at the effect** (`guard`). Right before each changing step: `recheck()`, the exact confirmed commit
//   with a clean folder, a record line that must be written, then `recheck()` again with nothing awaited before the
//   step. After each deploy, the commit again. A run can last many minutes; a click doesn't stay valid by itself.
// - **A rollback point first.** Before anything changes (migrations, a build or a deploy), it records the live
//   Worker version of every part it will deploy. Without one, it refuses (D-2).
// - **Then the recipe's steps, then the live checks, then the record.** The steps are the recipe's own fixed
//   commands (an argument list each, never a shell), including the API's `--keep-vars` (Sky's Decision 18).
// - **A failed live check offers Roll back; it never rolls back by itself** (Decision 19). Roll back is S4-D3.
// - **It refuses instead of killing:** Expo preview servers holding the folder are named, never stopped (D-7).
// - **One run per site at a time** (D-7), and only main, fast-forward, from a clean folder, exactly the commit the
//   owner confirmed (D-1). The Cloudflare sign-in must be the office's account (D-6).
// - **The database password** (Decision 17 (a)) is a `DeployPassword`: typed per deploy, handed to the migration
//   step's environment for that one step, then dropped. It is never written to disk, a log, the record, an event or
//   the result, and the migration's output is filtered and scrubbed of it (D-5).
// - **A clean environment** for every program: no HQ_*, AGENT_OFFICE_*, GH_*, token, secret or deploy variable from
//   the office's own environment (plan section 4.2 step 4).
//
// Every effect is injected (`RunnerDeps`): the tests use a stub wrangler, npm, git and network only.
// `runner-node.ts` holds the real effects.

import { join } from 'node:path';
import { BODY_MAX_PAGE, GIT_SAFE } from './read.js';
import type { Command, Exe, RecipeStep, SitePart, SiteRecipe } from './recipes/recipe.js';
import { ENTRY_BUNDLE, recipeProblems } from './recipes/recipe.js';
import { judgeCheck, parseDeployState, redact, whereOf, type DeployState, type HealthState } from './status.js';

// ── The password (Decision 17 (a)) ───────────────────────────────────────────

const HIDDEN = '[hidden]';

/**
 * The database password for one deploy. It can be handed over once (`take`), for the one step that needs it, and
 * then it's gone. It never prints: `String()`, JSON and `util.inspect` all say "[hidden]".
 */
export class DeployPassword {
  #value: string | null;

  constructor(value: string) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error('The database password must be 1 to 200 characters, with no control characters.');
    }
    this.#value = value;
  }

  /** The value, once. After this (or `drop`) it's gone, and a second `take` throws. */
  take(): string {
    const v = this.#value;
    if (v === null) throw new Error('The database password was already used or dropped.');
    this.#value = null;
    return v;
  }

  /** Forget it without using it. */
  drop(): void {
    this.#value = null;
  }

  get held(): boolean {
    return this.#value !== null;
  }

  toString(): string {
    return HIDDEN;
  }

  toJSON(): string {
    return HIDDEN;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `DeployPassword ${HIDDEN}`;
  }
}

// ── Inputs ───────────────────────────────────────────────────────────────────

/** The machine-local values a run needs, from the owner's own machine (never from the recipe, which is public). */
export interface RunnerLocal {
  /** The site's git folder, absolute. */
  repoPath: string;
  /** The deploy state file, absolute. */
  stateFile: string;
  /** The office's Cloudflare account id (32 hex): wrangler must be signed in to it. */
  cloudflareAccountId: string;
  /** Where the database is, for migrations; `null` when this PC has no database settings (migrations then refuse). */
  database: { ref: string; pooler: string; caFile: string } | null;
  /** `<Icathos home>/sites`: the run records and the per-site lock live here. */
  recordDir: string;
}

const ABS = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length <= 400 && /^([A-Za-z]:[\\/]|\/)/.test(p) && !/[\u0000-\u001f]/.test(p);

/** Validate untrusted local settings for the runner; `null` when they aren't usable. */
export function parseRunnerLocal(v: unknown): RunnerLocal | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!ABS(o.repoPath) || !ABS(o.stateFile) || !ABS(o.recordDir)) return null;
  if (typeof o.cloudflareAccountId !== 'string' || !/^[0-9a-f]{32}$/i.test(o.cloudflareAccountId)) return null;
  let database: RunnerLocal['database'] = null;
  if (o.database !== null && o.database !== undefined) {
    const d = o.database as Record<string, unknown>;
    if (typeof d !== 'object' || typeof d.ref !== 'string' || !/^[a-z0-9]{6,40}$/.test(d.ref)) return null;
    if (typeof d.pooler !== 'string' || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d.pooler) || d.pooler.length > 253) return null;
    if (!ABS(d.caFile)) return null;
    database = { ref: d.ref, pooler: d.pooler, caFile: d.caFile };
  }
  return { repoPath: o.repoPath, stateFile: o.stateFile, cloudflareAccountId: o.cloudflareAccountId.toLowerCase(), database, recordDir: o.recordDir };
}

/** One click on Deploy (or Deploy web only), after the owner route's checks. */
export interface DeployRequest {
  siteId: string;
  scope: 'all' | 'web';
  /** The commit going live, as the owner saw it (7 to 40 hex). */
  commit: string;
  /** What the owner typed: "<site> <short commit>". */
  confirm: string;
  /** The owner's account, from the session (never a typed name). */
  by: { id: string; name: string };
  /** For a deploy with migrations waiting: the second confirmation, and the password (Decision 17 (a)). */
  migrations: { confirmed: boolean; password: DeployPassword } | null;
  /**
   * The owner route's own rule, asked afresh right before each changing step (fuzyb/agent-office#63's `ownerGate`
   * and `fromDesktop`, as in fuzyb/agent-office#73): `null` while the caller is still the named owner, on the
   * desktop with this office run's proof; otherwise why not. A run can last many minutes (an install, a build), and
   * the owner can be changed, cleared or revoked at the terminal meanwhile.
   */
  recheck(): { code: string; message: string } | null;
}

// ── Effects ──────────────────────────────────────────────────────────────────

export interface ExecResult {
  code: number;
  /** stdout and stderr together, bounded by the real effects. */
  out: string;
}

export interface RunnerDeps {
  /** Run one recipe program with an argument list: no shell. `repo` is the site's folder, `cwd` the step's. */
  exec(exe: Exe, args: readonly string[], o: { repo: string; cwd: string; env: Readonly<Record<string, string>>; timeoutMs: number }): Promise<ExecResult>;
  readText(path: string, maxBytes: number): Promise<string>;
  /** Write a whole file or nothing (a temporary file, then a rename). */
  writeTextAtomic(path: string, text: string): Promise<void>;
  /** Append one line to the run record. Throws when it can't. */
  append(path: string, line: string): Promise<void>;
  /** Take the site's lock (an exclusive file). Returns its release, or `null` when it's held. */
  lock(path: string): Promise<(() => Promise<void>) | null>;
  /** Processes (Expo preview servers) holding files in `dir`; `null` when it can't tell. Never stops anything. */
  holders(dir: string): Promise<{ pid: number; name: string }[] | null>;
  /** One GET (the recipe's live checks). At most `maxBytes` of the body (4 KB by default). */
  get(url: string, timeoutMs: number, maxBytes?: number): Promise<{ status: number; body: string | null }>;
  /**
   * Check 1: whether any `*.js` file under `dir` contains `needle`. Read only, bounded (files and bytes), symlinks not
   * followed, nothing outside `dir`; file contents never leave it. `null` when it can't tell (missing, over a bound).
   */
  scanBuilt(dir: string, needle: string): Promise<{ found: boolean; files: number } | null>;
  /** Check 2: the file names in `dir` (names only, no symlinks); `null` when it can't be read. */
  fileNames(dir: string): Promise<string[] | null>;
  /** The office's environment, to pick the allowed variables from. */
  baseEnv(): Readonly<Record<string, string | undefined>>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

// ── Outputs ──────────────────────────────────────────────────────────────────

export type RunEvent =
  | { t: 'step'; id: string; title: string; state: 'running' | 'done' | 'skipped' | 'failed'; detail: string | null }
  | { t: 'line'; step: string; text: string }
  | { t: 'check'; id: string; label: string; where: string; state: CheckResult['state']; detail: string | null };

export type DeployCode = 'deployed' | 'nothing-to-deploy' | 'refused' | 'busy' | 'failed' | 'check-failed';

export interface CheckResult {
  id: string;
  label: string;
  where: string;
  /** A rollback has no new bundle to verify; it must never report that check as up. */
  state: HealthState | 'not-applicable';
  detail: string | null;
}

export interface DeployResult {
  ok: boolean;
  code: DeployCode;
  /** Plain words, for the card. */
  message: string;
  runId: string;
  /** What went live: the part, the commit and its new Worker version (null when it couldn't be read). */
  deployed: { part: string; commit: string; versionId: string | null }[];
  /** The recorded rollback points, one per part this run was going to deploy. */
  rollbackPoints: { part: string; versionId: string }[];
  checks: CheckResult[];
  /** True when something deployed and the run didn't end `deployed` (a check, a later step or a re-check failed): the card offers Roll back (S4-D3). */
  rollbackOffered: boolean;
  /** The last migration this run applied, or `null`. Migrations are never rolled back, so the card always says this. */
  migrated: string | null;
  /** False when a line of the run record couldn't be written after a program had run (the run then stops before the next change). */
  recordComplete: boolean;
}

// ── Rules ────────────────────────────────────────────────────────────────────

/** The variables a program gets from the office's environment: what it needs to find itself and the owner's sign-ins. */
export const ENV_ALLOWED: readonly string[] = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'windir', 'ComSpec', 'OS',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
];

/** Never passed on, even if a future allow-list named them. */
const ENV_NEVER = /^(HQ_|AGENT_OFFICE_|GH_|GITHUB_|CLOUDFLARE_|CF_|DATABASE|SUPABASE|EXPO_PUBLIC_|API_LOGIN|NPM_TOKEN|NODE_OPTIONS$)|TOKEN|SECRET|PASSWORD|PASSWD|KEY/i;

/** The environment every program runs with: only the allowed variables, plus fixed ones that keep git and npm quiet. */
export function cleanEnv(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_ALLOWED) {
    const v = base[k];
    if (typeof v === 'string' && !ENV_NEVER.test(k)) env[k] = v;
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', CI: '1', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' };
}

/** The owner route's rule: "<site> <short commit>", spaces and case aside. */
export function confirmOk(siteId: string, commit: string, typed: string): boolean {
  return typed.trim().replace(/\s+/g, ' ').toLowerCase() === `${siteId} ${commit.slice(0, 7)}`.toLowerCase();
}

/**
 * The live version from `wrangler deployments status`: the one version at 100%. A split (gradual) deployment, or
 * none, is `null`: there's no single version to roll back to.
 */
export function liveVersion(out: string): string | null {
  const at100 = [...out.matchAll(/\(\s*100%\s*\)\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)].map((m) => m[1].toLowerCase());
  const split = /\(\s*(?!100%)[0-9]{1,2}%\s*\)/.test(out);
  if (split || new Set(at100).size !== 1) return null;
  return at100[0];
}

const TIMEOUTS: Partial<Record<RecipeStep['kind'], number>> = {
  git: 60_000, install: 15 * 60_000, account: 60_000, migrate: 5 * 60_000, 'rollback-point': 60_000, deploy: 5 * 60_000, build: 10 * 60_000,
};
const DEFAULT_TIMEOUT = 2 * 60_000;
/** How long a live check may take to come up after a deploy, and how often it's asked. */
export const CHECK_WAIT_MS = { 'json-ok': 120_000, 'json-db-up': 120_000, 'http-200': 300_000, 'html-references-bundle': 300_000 } as const;
export const CHECK_EVERY_MS = 5_000;
const CHECK_TIMEOUT = 10_000;
const STATE_MAX = 64 * 1024;
const LINES_KEPT = 40;
/** The migration output lines shown and kept, as "Update Galexii.ps1" shows them (lines 216). */
const MIGRATE_LINES = /^(Target|Applied|Nothing to apply|Roles|Failed)/;
const COMMIT = /^[0-9a-f]{7,40}$/;

// ── The run ──────────────────────────────────────────────────────────────────

class Stop extends Error {
  constructor(readonly code: DeployCode, message: string) {
    super(message);
  }
}

/**
 * Deploy one site, because the owner clicked. Never throws: every outcome is a `DeployResult`, and every step is in
 * the site's run record (`<recordDir>/<site>.jsonl`). `onEvent` streams the card's log (already scrubbed).
 */
export async function deploy(recipe: SiteRecipe, local: RunnerLocal, req: DeployRequest, deps: RunnerDeps, onEvent: (e: RunEvent) => void = () => {}): Promise<DeployResult> {
  const runId = `${recipe.id}-${deps.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const result: DeployResult = { ok: false, code: 'refused', message: '', runId, deployed: [], rollbackPoints: [], checks: [], rollbackOffered: false, migrated: null, recordComplete: true };
  const password = req.migrations?.password ?? null;
  const done = (code: DeployCode, message: string): DeployResult => {
    result.code = code;
    result.ok = code === 'deployed' || code === 'nothing-to-deploy';
    result.rollbackOffered = result.deployed.length > 0 && code !== 'deployed';
    // Whatever stopped the run, say plainly what this run already changed in production.
    const changed: string[] = [];
    if (result.migrated) changed.push(`the database was migrated to ${result.migrated}, which no button rolls back`);
    for (const d of result.deployed) changed.push(`${d.part} went live at ${d.commit}`);
    const notes = [
      code !== 'deployed' && changed.length ? `Already changed in this run: ${changed.join('; ')}.${result.rollbackOffered ? ' Roll back is offered for what went live; nothing was rolled back.' : ''}` : '',
      result.recordComplete ? '' : "The run record couldn't be fully written.",
    ].filter(Boolean);
    result.message = [message, ...notes].join(' ');
    return result;
  };

  try {
    // Before anything: the click itself.
    const problems = recipeProblems(recipe);
    if (problems.length) return done('refused', `The recipe isn't sound: ${problems[0]}. Nothing was deployed.`);
    if (req.siteId !== recipe.id) return done('refused', 'That deploy is for another site. Nothing was deployed.');
    if (req.scope !== 'all' && req.scope !== 'web') return done('refused', 'Deploy or Deploy web only. Nothing was deployed.');
    if (typeof req.commit !== 'string' || !COMMIT.test(req.commit)) return done('refused', "The commit going live isn't a commit. Nothing was deployed.");
    if (typeof req.confirm !== 'string' || !confirmOk(recipe.id, req.commit, req.confirm)) return done('refused', `Type "${recipe.id} ${req.commit.slice(0, 7)}" (the site and the commit going live) to confirm. Nothing was deployed.`);
    if (!req.by || typeof req.by.id !== 'string' || !req.by.id || typeof req.by.name !== 'string' || !req.by.name) return done('refused', 'A deploy needs the owner who clicked. Nothing was deployed.');
    if (typeof req.recheck !== 'function') return done('refused', "A deploy needs the owner route's re-check. Nothing was deployed.");
    const first = req.recheck();
    if (first) return done('refused', `${first.message} Nothing was deployed.`);

    const release = await deps.lock(join(local.recordDir, `${recipe.id}.lock`)).catch(() => null);
    if (!release) return done('busy', `A deploy of ${recipe.name} is already running (or one stopped without cleaning up: if none is running, remove ${recipe.id}.lock in the Icathos sites folder). Nothing was deployed.`);
    try {
      return await run(recipe, local, req, deps, onEvent, result, done, password);
    } finally {
      await release().catch(() => undefined);
    }
  } finally {
    // Decision 17 (a): whatever happened, the password is gone when the run ends.
    password?.drop();
  }
}

async function run(
  recipe: SiteRecipe, local: RunnerLocal, req: DeployRequest, deps: RunnerDeps, onEvent: (e: RunEvent) => void,
  result: DeployResult, done: (code: DeployCode, message: string) => DeployResult, password: DeployPassword | null,
): Promise<DeployResult> {
  const recordFile = join(local.recordDir, `${recipe.id}.jsonl`);
  const env = cleanEnv(deps.baseEnv());
  // While the migration step runs, its secret values are scrubbed from every line too.
  let secrets: string[] = [];
  const scrub = (line: string): string => {
    let out = line;
    for (const s of secrets) if (s) out = out.split(s).join(HIDDEN);
    out = out.split(local.cloudflareAccountId).join('[office account]');
    out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
    return redact(out, 300);
  };
  /** Whether `text` holds a secret value of this run, as typed or as JSON writes it. */
  const leaks = (text: string) => secrets.some((s) => s && (text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1))));
  // Every field below is already scrubbed or fixed text; a line that still holds a secret value is withheld whole.
  const record = async (kind: string, fields: Record<string, unknown> = {}) => {
    const at = new Date(deps.now()).toISOString();
    const line = JSON.stringify({ at, runId: result.runId, site: recipe.id, by: req.by.name, byId: req.by.id, kind, ...fields });
    await deps.append(recordFile, leaks(line) ? JSON.stringify({ at, runId: result.runId, site: recipe.id, kind, note: 'This line was withheld: it held a secret value.' }) : line);
  };
  /**
   * A line about something that already happened (a program ran, a part went live). If it can't be written, the run
   * goes on recording what changed in its result and state file, and stops before the next change (`guard` writes a
   * line that must succeed). It never throws, so a broken record can't hide a change that already happened.
   */
  const recordAfter = async (kind: string, fields: Record<string, unknown> = {}) => {
    try {
      await record(kind, fields);
    } catch {
      result.recordComplete = false;
    }
  };
  const step = (s: { id: string; title: string }, state: 'running' | 'done' | 'skipped' | 'failed', detail: string | null = null) => onEvent({ t: 'step', id: s.id, title: s.title, state, detail });

  /** Run one recipe command. Its output is scrubbed, streamed, and the last lines kept for the record. */
  const exec = async (s: RecipeStep | { id: string; kind: RecipeStep['kind'] }, c: Command, opts: { quiet?: boolean; filter?: RegExp; extraEnv?: Record<string, string> } = {}) => {
    const args = c.exe === 'git' ? [...GIT_SAFE, ...c.args] : [...c.args];
    const started = deps.now();
    let r: ExecResult;
    try {
      r = await deps.exec(c.exe, args, { repo: local.repoPath, cwd: c.cwd === '.' ? local.repoPath : join(local.repoPath, ...c.cwd.split('/')), env: opts.extraEnv ? { ...env, ...opts.extraEnv } : env, timeoutMs: TIMEOUTS[s.kind] ?? DEFAULT_TIMEOUT });
    } catch (e) {
      r = { code: -1, out: `It could not be started: ${e instanceof Error ? e.message : 'unknown error'}` };
    }
    const lines = r.out.split(/\r?\n/).filter((l) => l.trim() && (!opts.filter || opts.filter.test(l.trim()))).map(scrub);
    if (!opts.quiet) for (const text of lines) onEvent({ t: 'line', step: s.id, text });
    await recordAfter('command', { step: s.id, exe: c.exe, args: c.args.map((a) => redact(a, 80)), exit: r.code, ms: Math.max(0, deps.now() - started), lines: opts.quiet ? [] : lines.slice(-LINES_KEPT) });
    return r;
  };
  const git = async (id: string, args: string[]) => exec({ id, kind: 'git' }, { exe: 'git', args, cwd: '.' }, { quiet: true });
  const stepOf = (kind: RecipeStep['kind'], part: string | null = null) => recipe.steps.filter((s) => s.kind === kind && (part === null || s.part === part));

  /** The confirmed commit, once read (step 2). Every later change runs from exactly this commit or not at all. */
  let head = '';
  /** The site's folder is still exactly `head`, with nothing uncommitted (D-1). Throws a Stop with `why` otherwise. */
  const sameCommit = async (when: string, code: DeployCode) => {
    const h = await git('re-check', ['rev-parse', 'HEAD']);
    const now = h.out.trim().toLowerCase();
    if (h.code !== 0 || now !== head) {
      throw new Stop(code, `The site's folder moved off ${head.slice(0, 7)} during the run (it's at ${/^[0-9a-f]{40}$/.test(now) ? now.slice(0, 7) : 'an unreadable commit'}): ${when}.`);
    }
    const st = await git('re-check', ['status', '--porcelain']);
    if (st.code !== 0 || st.out.trim() !== '') throw new Stop(code, `The site's folder changed during the run (uncommitted changes appeared): ${when}.`);
  };
  /**
   * Right before each changing step: the owner route's rule, the exact commit and a clean folder, a record line that
   * must be written, and the owner rule once more, with nothing awaited between that and the step itself.
   */
  const guard = async (before: string) => {
    const ask = () => {
      const no = req.recheck();
      if (no) throw new Stop('refused', `${no.message} Stopped before ${before}.`);
    };
    ask();
    await sameCommit(`stopped before ${before}; only ${head.slice(0, 7)}, the commit you confirmed, is deployed`, 'refused');
    try {
      await record('guard', { before, head: head.slice(0, 7) });
    } catch {
      throw new Stop('refused', `The run record can't be written, so it stopped before ${before}.`);
    }
    ask();
  };

  try {
    await record('deploy-clicked', { scope: req.scope, commit: req.commit });
  } catch {
    return done('refused', "The run record couldn't be written, so nothing was deployed.");
  }

  try {
    // 1. Pre-checks: the folder isn't held by a preview server (named, never stopped: D-7).
    const pre = { id: 'pre-checks', title: 'Pre-checks' };
    step(pre, 'running');
    const held = await deps.holders(local.repoPath).catch(() => null);
    if (held === null) throw new Stop('refused', "It couldn't check for Expo preview servers holding the site's folder, so it didn't deploy.");
    if (held.length) throw new Stop('refused', `Expo preview servers are holding files in the site's folder (process ${held.map((h) => `${h.name} ${h.pid}`).join(', ')}). Stop them yourself, then deploy again. Icathos never stops processes.`);
    step(pre, 'done');

    // 2. main, fast-forward, from a clean folder, exactly the commit the owner confirmed (D-1).
    for (const s of stepOf('git')) {
      step(s, 'running');
      for (const c of s.commands) {
        const r = await exec(s, c, { quiet: c.args[0] === 'status' });
        if (c.args[0] === 'status') {
          if (r.code !== 0) throw new Stop('refused', "git couldn't read the folder's state, so it didn't deploy.");
          const dirty = r.out.split(/\r?\n/).filter((l) => l.trim()).length;
          if (dirty) throw new Stop('refused', `The site's folder has ${dirty} uncommitted change${dirty === 1 ? '' : 's'}. Commit or remove them; a deploy ships main only.`);
        } else if (r.code !== 0) {
          throw new Stop('refused', c.args[0] === 'pull' ? "main couldn't be brought up to date fast-forward, so it didn't deploy." : `git ${c.args[0]} failed (exit ${r.code}), so it didn't deploy.`);
        }
      }
      step(s, 'done');
    }
    const headR = await git('latest-main', ['rev-parse', 'HEAD']);
    const read = headR.out.trim().toLowerCase();
    if (headR.code !== 0 || !/^[0-9a-f]{40}$/.test(read)) throw new Stop('refused', "git couldn't say which commit main is at, so it didn't deploy.");
    if (!read.startsWith(req.commit.toLowerCase())) throw new Stop('refused', `main moved since you looked: it's at ${read.slice(0, 7)}, not ${req.commit.slice(0, 7)}. Look again, then deploy.`);
    head = read;
    const short = head.slice(0, 7);

    // 3. What's deployed now (the state file), and what goes live.
    let state: DeployState;
    try {
      const fact = parseDeployState(await deps.readText(local.stateFile, STATE_MAX), recipe);
      if (fact.kind !== 'known') throw new Error(fact.reason);
      state = fact.state;
    } catch {
      throw new Stop('refused', "The deploy state file couldn't be read, so what's live is unknown and it didn't deploy.");
    }
    const changedSince = async (part: SitePart): Promise<boolean> => {
      const last = state.commits[part.stateKey];
      if (!last) return true;
      const r = await git('what-goes-live', ['diff', '--no-ext-diff', '--no-textconv', '--name-only', `${last}..${head}`, ...(part.changedPaths ? ['--', ...part.changedPaths] : [])]);
      if (r.code !== 0) throw new Stop('refused', `git couldn't compare ${part.label} with its last deploy (${last}), so it didn't deploy.`);
      return r.out.trim() !== '';
    };
    let pending: string[] = [];
    if (recipe.migrations) {
      const r = await git('find-migrations', ['ls-tree', '--name-only', head, `${recipe.migrations.dir}/`]);
      if (r.code !== 0) throw new Stop('refused', "git couldn't list the migrations, so it didn't deploy.");
      const digits = recipe.migrations.digits;
      const last = state.lastMigration;
      if (!last) throw new Stop('refused', 'The state file records no applied migration, so which ones wait is unknown and it didn\'t deploy.');
      pending = r.out.split(/\r?\n/).map((l) => l.trim().split('/').pop() ?? '').filter((n) => new RegExp(`^[0-9]{${digits}}.*\\.sql$`).test(n)).filter((n) => n.slice(0, digits) > last).sort();
    }
    const migratePart = stepOf('migrate')[0]?.part ?? null;
    const parts: SitePart[] = [];
    for (const p of recipe.parts) {
      if (req.scope === 'web' && p.id !== 'web') continue;
      if ((await changedSince(p)) || (p.id === migratePart && pending.length > 0)) parts.push(p);
    }
    if (req.scope === 'web' && !recipe.parts.some((p) => p.id === 'web')) throw new Stop('refused', `${recipe.name} has no web part to deploy alone.`);
    const migrating = pending.length > 0 && migratePart !== null && parts.some((p) => p.id === migratePart);
    const from = parts.map((p) => state.commits[p.stateKey]).find((c): c is string => !!c);
    const log = await git('what-goes-live', ['log', '--no-merges', '--format=%h %s', '-n', from ? '20' : '1', from ? `${from}..${head}` : head]);
    try {
      await record('plan', { head: short, parts: parts.map((p) => p.id), migrations: migrating ? pending.map((n) => redact(n.replace(/\.sql$/, ''), 80)) : [], commits: log.code === 0 ? log.out.split(/\r?\n/).filter(Boolean).slice(0, 20).map((l) => redact(l, 120)) : [] });
    } catch {
      throw new Stop('refused', "The run record couldn't be written, so nothing was deployed.");
    }
    if (!parts.length) {
      password?.drop();
      return done('nothing-to-deploy', `Nothing new to deploy: ${req.scope === 'web' ? 'the web app is' : 'every part is'} already at ${short}.`);
    }

    // 4. Migrations need the second confirmation and the password now, before anything changes.
    if (migrating) {
      if (!req.migrations?.confirmed) throw new Stop('refused', `${pending.length} database migration${pending.length === 1 ? '' : 's'} wait. They change the production database and no button rolls them back: confirm that, and type the database password. Nothing was deployed.`);
      if (!password?.held) throw new Stop('refused', 'Migrations wait, and the database password is needed for that one step. Nothing was deployed.');
      if (!local.database) throw new Stop('refused', "This PC has no database settings for migrations. Nothing was deployed.");
    } else {
      password?.drop();
    }

    // 5. Tools, only when the package lock changed since the last web deploy.
    for (const s of stepOf('install')) {
      const since = recipe.packageStateKey ? state.commits[recipe.packageStateKey] : null;
      let need = !since;
      if (since && recipe.packageLock) {
        const r = await git(s.id, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', `${since}..${head}`, '--', recipe.packageLock]);
        if (r.code !== 0) throw new Stop('refused', "git couldn't compare the package lock, so it didn't deploy.");
        need = r.out.trim() !== '';
      }
      if (!need) {
        step(s, 'skipped', 'The package lock is unchanged.');
        continue;
      }
      await guard('installing the tools');
      step(s, 'running');
      for (const c of s.commands) if ((await exec(s, c)).code !== 0) throw new Stop('failed', 'Installing the tools failed. Nothing was deployed.');
      step(s, 'done');
    }

    // 6. The Cloudflare sign-in is the office's account (D-6). Its output (it names the signed-in person) isn't kept.
    for (const s of stepOf('account')) {
      step(s, 'running');
      for (const c of s.commands) {
        const r = await exec(s, c, { quiet: true });
        if (r.code !== 0) throw new Stop('refused', 'wrangler is not signed in. Sign in with "wrangler login" yourself, then deploy again. Nothing was deployed.');
        if (!r.out.toLowerCase().includes(local.cloudflareAccountId)) throw new Stop('refused', "wrangler is signed in to a different Cloudflare account, not the office's. Nothing was deployed.");
      }
      step(s, 'done');
    }

    // 7. The rollback point of every part this run deploys, recorded before anything changes (D-2).
    await guard('recording the rollback points');
    for (const p of parts) {
      const s = stepOf('rollback-point', p.id)[0] ?? { id: `${p.id}-rollback-point`, title: `Record the ${p.label} rollback point` };
      step(s, 'running');
      const r = await exec({ id: s.id, kind: 'rollback-point' }, p.versionStatus, { quiet: true });
      const versionId = r.code === 0 ? liveVersion(r.out) : null;
      if (!versionId) throw new Stop('refused', `${p.label}'s live version couldn't be read${r.code === 0 ? ' (no single version at 100%)' : ''}, so there's no rollback point and it didn't deploy (D-2).`);
      try {
        await record('rollback-point', { part: p.id, worker: p.worker, versionId, prevCommit: state.commits[p.stateKey] ?? null });
      } catch {
        throw new Stop('refused', "The rollback point couldn't be recorded, so it didn't deploy (D-2).");
      }
      result.rollbackPoints.push({ part: p.id, versionId });
      step(s, 'done', `Version ${versionId}`);
    }

    // 8. The recipe's changing steps, in its order: migrate, deploy, verify, build.
    const deploying = new Set(parts.map((p) => p.id));
    /** Per part, the page path of the entry bundle this run built (check 2). */
    const bundleRefs = new Map<string, string>();
    for (const s of recipe.steps) {
      if (!['migrate', 'deploy', 'build', 'verify'].includes(s.kind)) continue;
      if (s.part !== null && !deploying.has(s.part)) {
        step(s, 'skipped', req.scope === 'web' ? 'Web only.' : 'No changes for it.');
        continue;
      }
      if (s.kind === 'migrate') {
        if (!migrating) {
          step(s, 'skipped', 'No migrations wait.');
          continue;
        }
        await guard('the database migrations');
        step(s, 'running');
        // Decision 17 (a): the password goes into this one step's environment, and is dropped when it ends.
        const db = local.database!;
        const raw = password!.take();
        const enc = encodeURIComponent(raw);
        secrets = [raw, enc];
        let ok = true;
        try {
          for (const c of s.commands) {
            const extraEnv = { DATABASE_URL: `postgresql://postgres.${db.ref}:${enc}@${db.pooler}:5432/postgres`, DATABASE_CA_FILE: db.caFile };
            if ((await exec(s, c, { filter: MIGRATE_LINES, extraEnv })).code !== 0) ok = false;
            if (!ok) break;
          }
        } finally {
          secrets = [];
        }
        if (!ok) throw new Stop('failed', 'The migrations failed. Nothing was deployed after them, and the database may be partly migrated: look at the lines above.');
        const applied = pending[pending.length - 1].slice(0, recipe.migrations!.digits);
        result.migrated = applied;
        await writeState(deps, local.stateFile, recipe.migrations!.stateKey, applied, deps.now()).catch(() => recordAfter('state-not-written', { key: recipe.migrations!.stateKey }));
        await recordAfter('migrated', { last: applied });
        step(s, 'done');
        continue;
      }
      if (s.kind === 'build' || s.kind === 'deploy') {
        await guard(s.kind === 'build' ? `building ${s.part ?? 'the site'}` : `deploying ${s.part ?? 'the site'}`);
        step(s, 'running');
        for (const c of s.commands) {
          if ((await exec(s, c)).code !== 0) throw new Stop('failed', `${s.title} failed.${result.deployed.length ? '' : ' Nothing was deployed.'}`);
        }
        const built = s.kind === 'build' ? recipe.parts.find((x) => x.id === s.part)?.build : null;
        if (built) {
          const p = recipe.parts.find((x) => x.id === s.part)!;
          const nothingOf = `Nothing of ${p.label} was deployed.`;
          // Check 1 (the script's lines 251-253): the built JavaScript points at the production API.
          const api = recipe.checks.find((c) => c.id === built.mustReferenceOriginOf)!;
          const origin = new URL(api.url).origin;
          const out = join(local.repoPath, ...built.outDir.split('/'));
          const scan = await deps.scanBuilt(out, origin).catch(() => null);
          if (!scan?.found) {
            await recordAfter('build-checked', { part: p.id, pointsAtApi: false, files: scan?.files ?? null });
            throw new Stop('failed', `The built ${p.label} doesn't point at the production API (${new URL(api.url).host})${scan ? '' : ", or its build folder couldn't be read"}. ${nothingOf}`);
          }
          // Check 2's name: the build's one entry bundle.
          const names = await deps.fileNames(join(out, ...built.entryDir.split('/'))).catch(() => null);
          const entries = (names ?? []).filter((n) => ENTRY_BUNDLE.test(n));
          if (entries.length !== 1) {
            await recordAfter('build-checked', { part: p.id, pointsAtApi: true, entryBundles: entries.length });
            throw new Stop('failed', `The built ${p.label} has ${entries.length ? `${entries.length} entry bundles` : 'no entry bundle'}, not one, so its page can't be checked. ${nothingOf}`);
          }
          bundleRefs.set(p.id, `${built.entryUrl}${entries[0]}`);
          await recordAfter('build-checked', { part: p.id, pointsAtApi: true, files: scan.files, entryBundle: entries[0] });
          onEvent({ t: 'line', step: s.id, text: `OK: the build points at the production API, and its entry bundle is ${entries[0]}.` });
        }
        if (s.kind === 'deploy') {
          const p = recipe.parts.find((x) => x.id === s.part)!;
          const after = await exec({ id: s.id, kind: 'rollback-point' }, p.versionStatus, { quiet: true });
          const versionId = after.code === 0 ? liveVersion(after.out) : null;
          // It went live: kept in the result and the state file before anything else can fail.
          result.deployed.push({ part: p.id, commit: short, versionId });
          await writeState(deps, local.stateFile, p.stateKey, short, deps.now()).catch(() => recordAfter('state-not-written', { part: p.id }));
          await recordAfter('deployed', { part: p.id, worker: p.worker, commit: short, versionId });
          // The folder must still be that commit after the upload too, or what went live may not be exactly it.
          await sameCommit(`it changed while ${p.label} was deploying, so what went live may not be exactly ${short}`, 'failed');
        }
        step(s, 'done');
        continue;
      }
      // verify: the recipe's live checks for this part, asked until they're up or their wait runs out.
      step(s, 'running');
      const checks = recipe.checks.filter((c) => c.part === s.part);
      const results = await Promise.all(checks.map((c) => waitUp(c, deps, s.part === null ? null : bundleRefs.get(s.part) ?? null)));
      for (const c of results) {
        result.checks.push(c);
        onEvent({ t: 'check', ...c });
      }
      await recordAfter('checks', { part: s.part, checks: results.map((c) => ({ id: c.id, state: c.state, detail: c.detail })) });
      const down = results.filter((c) => c.state !== 'up');
      if (down.length) {
        step(s, 'failed', down.map((c) => `${c.label}: ${c.detail ?? c.state}`).join('; '));
        throw new Stop('check-failed', `Deployed, but a live check failed (${down.map((c) => c.label).join(', ')}). Roll back to the recorded version, or look first.`);
      }
      step(s, 'done');
    }

    await recordAfter('finished', { code: 'deployed', deployed: result.deployed, migrated: result.migrated });
    return done('deployed', `Deployed ${result.deployed.map((d) => d.part).join(' and ')} at ${short}, and the live checks passed.`);
  } catch (e) {
    const stop = e instanceof Stop ? e : new Stop('failed', `The run stopped: ${redact(e instanceof Error ? e.message : 'unknown error', 160)}.`);
    await recordAfter('finished', { code: stop.code, message: stop.message, deployed: result.deployed, migrated: result.migrated });
    return done(stop.code, stop.message);
  }
}

/**
 * One live check, asked every few seconds until it's up or its wait runs out. A bundle check (`bundleRef`, check 2)
 * reads up to 64 KB of the page and must find this run's bundle; a page still served from a cache is asked again.
 * A bundle check with no bundle from this run is never up: the run didn't build what the page should load.
 */
export async function waitUp(c: SiteRecipe['checks'][number], deps: RunnerDeps, bundleRef: string | null = null): Promise<CheckResult> {
  const base = { id: c.id, label: c.label, where: whereOf(c.url) };
  if (c.expect === 'html-references-bundle' && bundleRef === null) return { ...base, state: 'unknown', detail: "This run built no bundle for the page to load, so it wasn't checked." };
  const until = deps.now() + CHECK_WAIT_MS[c.expect];
  let last: CheckResult = { ...base, state: 'unknown', detail: 'Not checked.' };
  for (;;) {
    try {
      const page = c.expect === 'html-references-bundle';
      const r = await deps.get(c.url, CHECK_TIMEOUT, page ? BODY_MAX_PAGE : undefined);
      let body: unknown = null;
      if (page) body = r.body;
      else if (c.expect !== 'http-200' && r.body !== null) {
        try {
          body = JSON.parse(r.body);
        } catch {
          body = null;
        }
      }
      const j = judgeCheck(c, r.status, body, page ? bundleRef : null);
      last = { ...base, state: j.state, detail: j.detail };
    } catch {
      last = { ...base, state: 'unknown', detail: 'It could not be reached.' };
    }
    if (last.state === 'up' || deps.now() >= until) return last;
    await deps.sleep(CHECK_EVERY_MS);
  }
}

/** Set one key of the deploy state file, keeping every other key as it is (the same file "Update Galexii.ps1" keeps). */
export async function writeState(deps: RunnerDeps, file: string, key: string, value: string, now: number): Promise<void> {
  const o = JSON.parse((await deps.readText(file, STATE_MAX)).replace(/^﻿/, '')) as Record<string, unknown>;
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('not an object');
  o[key] = value;
  o.updatedAt = new Date(now).toISOString();
  await deps.writeTextAtomic(file, `${JSON.stringify(o, null, 2)}\n`);
}
