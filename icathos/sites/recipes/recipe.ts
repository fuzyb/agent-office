// A site recipe: how one website is deployed, as reviewed data plus fixed commands, never a shell
// string (icathos/docs/stage4-plan.md, section 4.2). Owned by the Backend desk.
//
// READ-ONLY in S4-D1. Nothing here runs a command. The Sites panel shows the recipe and the live
// version; the deploy runner that would run these commands is S4-D2, which needs Sky's OK.
//
// What a recipe may hold: public facts only. This repository is public, so a machine's folders,
// the Cloudflare account id and the database's address are NOT in a recipe. They are named as
// `local` keys and read at run time from the owner's own machine (see ../read.ts `SiteLocal`).
// `recipeProblems` refuses a recipe that holds a secret-shaped value, a URL with a query or
// credentials, or a command that is not a fixed list of plain arguments.
//
// Pure TypeScript, no Node or DOM imports.

/** The programs a recipe may name. Each runs with an argument list, never through a shell. */
export type Exe = 'git' | 'npm' | 'wrangler';
export const EXES: readonly Exe[] = ['git', 'npm', 'wrangler'];

/**
 * One fixed command. `cwd` is relative to the site's folder ("." for its root). An argument is
 * plain text or one of the named placeholders the runner fills in (`{versionId}`, `{range}`).
 */
export interface Command {
  exe: Exe;
  args: readonly string[];
  cwd: string;
}

export const PLACEHOLDERS = ['{versionId}', '{range}'] as const;

/** Values that differ per machine or are not public: read from the owner's machine at run time. */
export type LocalKey = 'repoPath' | 'stateFile' | 'cloudflareAccountId' | 'databaseConnection';

/** One deployable part of a site (a Cloudflare Worker). */
export interface SitePart {
  id: string;
  label: string;
  /** The Worker's name on Cloudflare. */
  worker: string;
  /** The folder it deploys from, relative to the site's folder. */
  dir: string;
  /** The wrangler environment, or `null` for the default one. */
  env: string | null;
  /** The key in the deploy state file that holds the commit this part last deployed. */
  stateKey: string;
  /** The paths whose changes make this part need a deploy; `null` means any change does. */
  changedPaths: readonly string[] | null;
  /** Reads the live Worker version (the rollback point). Not run by D1. */
  versionStatus: Command;
  /** Rolls back to `{versionId}`. Not run by D1. */
  rollback: Command;
  /**
   * What the part's build must say before it deploys, and how its page names the bundle (the deploy runner's checks
   * 1 and 2). Absent or `null` for a part with no build.
   */
  build?: PartBuild | null;
}

/** A part's build output, as the deploy runner checks it. */
export interface PartBuild {
  /** The build's output folder, relative to the site's folder. */
  outDir: string;
  /** Check 1: the live check whose origin (the production API) the built JavaScript must contain. */
  mustReferenceOriginOf: string;
  /** Check 2: the folder of the entry bundle (`entry-<hash>.js`), relative to `outDir`. */
  entryDir: string;
  /** Check 2: the path the page loads that folder from, e.g. "/_expo/static/js/web/". */
  entryUrl: string;
}

/**
 * A live check. GET only, no credentials, no redirects followed, at most 4 KB of the body read.
 * - `json-ok`: the body is JSON with `ok: true`;
 * - `json-db-up`: the body is JSON with `db: "up"`;
 * - `http-200`: the answer is 200;
 * - `html-references-bundle`: the answer is 200, and (during a deploy) its HTML loads the bundle this run built
 *   (the part's `build.entryUrl` + `entry-<hash>.js`; up to 64 KB of the page is read). The read-only status panel
 *   has no run, so it judges this as `http-200` and says the bundle is checked only during a deploy.
 */
export interface LiveCheck {
  id: string;
  label: string;
  part: string;
  url: string;
  expect: CheckKind;
}

export type CheckKind = 'json-ok' | 'json-db-up' | 'http-200' | 'html-references-bundle';
export const CHECK_KINDS: readonly CheckKind[] = ['json-ok', 'json-db-up', 'http-200', 'html-references-bundle'];

/** The name of a built entry bundle: what check 2 looks for on the page. */
export const ENTRY_BUNDLE = /^entry-[0-9a-f]{16,64}\.js$/;
/** A page path a bundle folder is served from: starts and ends with "/", plain segments only. */
const ENTRY_URL = /^\/([A-Za-z0-9_][A-Za-z0-9._-]*\/)+$/;

export type StepKind =
  | 'precheck' | 'git' | 'migrations-check' | 'install' | 'account' | 'confirm'
  | 'migrate' | 'rollback-point' | 'deploy' | 'build' | 'verify' | 'record';

/** One step, in order, mapped from the site's existing deploy script. */
export interface RecipeStep {
  n: number;
  id: string;
  kind: StepKind;
  title: string;
  /** The part it is for, or `null` when it is for the whole site. */
  part: string | null;
  /** The commands, in order; empty when the step only reads files or decides. */
  commands: readonly Command[];
  /** When it runs, in plain words. */
  when: string;
  /** Where it comes from in the script it was mapped from (file and lines). */
  source: string;
  /** How Icathos's runner differs from the script here, and on whose decision; `null` when it doesn't. */
  change: string | null;
  /** A secret the step needs from the owner, typed per deploy and never stored (plan Decision 17). */
  secret: 'database-password' | null;
}

export interface SiteRecipe {
  id: string;
  name: string;
  /** owner/name on GitHub. */
  repo: string;
  /** The only branch a deploy ships (D-1). */
  branch: 'main';
  /** The machine-local values it needs. */
  local: readonly LocalKey[];
  /** The script it was mapped from, read only. */
  mappedFrom: string;
  parts: readonly SitePart[];
  /** Database migrations, or `null` when the site has none. */
  migrations: { dir: string; stateKey: string; digits: number } | null;
  /** The lock file whose change means `npm ci` runs; `null` for none. */
  packageLock: string | null;
  /** The state file's key for the commit the lock file was last installed at. */
  packageStateKey: string | null;
  checks: readonly LiveCheck[];
  steps: readonly RecipeStep[];
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const ARG = /^[A-Za-z0-9@._/:=,+-]{1,200}$/;
/** Relative to the site's folder; no segment starts with "." or "-", so no ".." and no option-like path. */
const REL = /^(\.|[A-Za-z0-9_@][A-Za-z0-9._@-]*(\/[A-Za-z0-9_@][A-Za-z0-9._@-]*)*)$/;
const STATE_KEY = /^[A-Za-z][A-Za-z0-9]{0,40}$/;
const LOCAL_KEYS: readonly LocalKey[] = ['repoPath', 'stateFile', 'cloudflareAccountId', 'databaseConnection'];
const STEP_KINDS: readonly StepKind[] = [
  'precheck', 'git', 'migrations-check', 'install', 'account', 'confirm', 'migrate', 'rollback-point', 'deploy', 'build', 'verify', 'record',
];

/**
 * Secret-shaped values a recipe must never hold: tokens, keys, connection strings, query
 * credentials, and 32-hex ids (a Cloudflare account id is one: it stays on the owner's machine).
 */
export const SECRET_SHAPES: readonly RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{16,}/, /github_pat_/i, /\bsk-[A-Za-z0-9]{16,}/, /\bxox[abprs]-/, /\bAKIA[0-9A-Z]{12,}/,
  /postgres(ql)?:\/\//i, /mysql:\/\//i, /[?&](token|key|password|secret|sig|signature|auth)=/i,
  /\b(password|passwd|api[_-]?key|secret|bearer)\s*[:=]/i, /\bBearer\s+[A-Za-z0-9._-]{8,}/, /\b[0-9a-f]{32}\b/i,
  /[A-Za-z]:\\/, /\/Users\/|\/home\//,
];

/** The first secret shape found in `text`, or `null`. */
export function secretShape(text: string): RegExp | null {
  return SECRET_SHAPES.find((re) => re.test(text)) ?? null;
}

/** A live URL a recipe may name: https, no credentials, no query, no fragment. */
export function isLiveUrl(v: string): boolean {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && u.username === '' && u.password === '' && u.search === '' && u.hash === '' && !v.includes('?') && !v.includes('#');
}

function commandProblem(c: Command, where: string): string | null {
  if (!EXES.includes(c.exe)) return `${where}: ${String(c.exe)} is not a program a recipe may run`;
  if (!REL.test(c.cwd) || c.cwd.split('/').includes('..')) return `${where}: the folder ${c.cwd} is not inside the site's folder`;
  if (c.args.length === 0 || c.args.length > 20) return `${where}: a command needs 1 to 20 arguments`;
  for (const a of c.args) {
    if (!(PLACEHOLDERS as readonly string[]).includes(a) && !ARG.test(a)) return `${where}: the argument ${JSON.stringify(a)} is not plain text`;
  }
  return null;
}

/** Everything wrong with a recipe, in plain words; empty when it is sound. */
export function recipeProblems(r: SiteRecipe): string[] {
  const out: string[] = [];
  if (!SLUG.test(r.id)) out.push('the id is not a slug');
  if (!r.name.trim()) out.push('no name');
  if (!REPO.test(r.repo)) out.push('the repo is not owner/name');
  if (r.branch !== 'main') out.push('a deploy only ships main');
  for (const k of r.local) if (!LOCAL_KEYS.includes(k)) out.push(`unknown local key ${String(k)}`);
  if (!r.local.includes('repoPath') || !r.local.includes('stateFile')) out.push('a recipe needs the site folder and its state file from the local machine');
  const parts = new Set<string>();
  for (const p of r.parts) {
    if (!SLUG.test(p.id) || parts.has(p.id)) out.push(`part ${p.id}: bad or repeated id`);
    parts.add(p.id);
    if (!SLUG.test(p.worker)) out.push(`part ${p.id}: the Worker name is not a slug`);
    if (!REL.test(p.dir) || p.dir.split('/').includes('..')) out.push(`part ${p.id}: its folder is not inside the site's folder`);
    if (!STATE_KEY.test(p.stateKey)) out.push(`part ${p.id}: bad state key`);
    for (const path of p.changedPaths ?? []) if (!REL.test(path) || path === '.') out.push(`part ${p.id}: bad changed path ${path}`);
    for (const [name, c] of [['version status', p.versionStatus], ['rollback', p.rollback]] as const) {
      const problem = commandProblem(c, `part ${p.id} ${name}`);
      if (problem) out.push(problem);
    }
    if (!p.rollback.args.includes('{versionId}')) out.push(`part ${p.id}: the rollback names no recorded version`);
  }
  if (parts.size === 0) out.push('no parts');
  if (r.migrations && (!REL.test(r.migrations.dir) || !STATE_KEY.test(r.migrations.stateKey) || r.migrations.digits < 1 || r.migrations.digits > 8)) out.push('bad migrations');
  if (r.packageLock !== null && !REL.test(r.packageLock)) out.push('bad package lock path');
  if ((r.packageLock === null) !== (r.packageStateKey === null)) out.push('the package lock and its state key go together');
  const checks = new Set<string>();
  for (const c of r.checks) {
    if (!SLUG.test(c.id) || checks.has(c.id)) out.push(`check ${c.id}: bad or repeated id`);
    checks.add(c.id);
    if (!parts.has(c.part)) out.push(`check ${c.id}: no part ${c.part}`);
    if (!isLiveUrl(c.url)) out.push(`check ${c.id}: the URL must be https with no credentials, query or fragment`);
    if (!CHECK_KINDS.includes(c.expect)) out.push(`check ${c.id}: unknown kind`);
    // The bundle check needs the part's build: it's a page check of a part that builds one.
    if (c.expect === 'html-references-bundle' && !r.parts.find((p) => p.id === c.part)?.build) out.push(`check ${c.id}: a bundle check needs its part's build`);
  }
  for (const p of r.parts) {
    const b = p.build;
    if (!b) continue;
    const rel = (v: string) => REL.test(v) && v !== '.' && !v.split('/').includes('..');
    if (!rel(b.outDir)) out.push(`part ${p.id}: the build folder is not inside the site's folder`);
    if (!rel(b.entryDir)) out.push(`part ${p.id}: the entry bundle folder is not inside the build folder`);
    if (!ENTRY_URL.test(b.entryUrl) || b.entryUrl.split('/').includes('..')) out.push(`part ${p.id}: the entry bundle's page path is not a plain path`);
    const api = r.checks.find((c) => c.id === b.mustReferenceOriginOf);
    if (!api) out.push(`part ${p.id}: the build must point at check ${b.mustReferenceOriginOf}, which doesn't exist`);
  }
  r.steps.forEach((s, i) => {
    if (s.n !== i + 1) out.push(`step ${s.id}: numbered ${s.n}, expected ${i + 1}`);
    if (!SLUG.test(s.id)) out.push(`step ${s.n}: bad id`);
    if (!STEP_KINDS.includes(s.kind)) out.push(`step ${s.id}: unknown kind`);
    if (s.part !== null && !parts.has(s.part)) out.push(`step ${s.id}: no part ${s.part}`);
    s.commands.forEach((c, j) => {
      const problem = commandProblem(c, `step ${s.id} command ${j + 1}`);
      if (problem) out.push(problem);
    });
  });
  const shape = secretShape(JSON.stringify(r));
  if (shape) out.push(`the recipe holds a secret-shaped or machine-local value (${String(shape)})`);
  return out;
}
