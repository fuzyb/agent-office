// What the Sites panel shows for one site: the live version, what is waiting, and health
// (icathos/docs/stage4-plan.md, section 4.2). Read-only. Owned by the Backend desk.
//
// Rules:
// - A fact nobody read is `unknown`, with the reason, never a guess or a default. Each part's
//   live Worker version is always unknown in S4-D1, because reading it means running wrangler,
//   and D1 runs no wrangler.
// - Nothing secret ever reaches it. Commit titles and check details pass through `redact`, a URL is
//   shown without query or credentials, and a check's response body is never kept, only whether it
//   said what the recipe expects.
//
// Pure TypeScript, no Node or DOM imports.

import type { LiveCheck, SiteRecipe } from './recipes/recipe.js';

export type Iso = string;

export type Known<T> = { kind: 'known' } & T;
export interface Unknown { kind: 'unknown'; reason: string }
export type Fact<T> = Known<T> | Unknown;

export const unknown = (reason: string): Unknown => ({ kind: 'unknown', reason });

/** The keys of the deploy state file this panel reads. Any other key (a lock hash, ...) is ignored. */
export interface DeployState {
  /** Commit per state key (e.g. lastApiCommit, lastWebCommit): a short or full lowercase SHA, or null when absent. */
  commits: Record<string, string | null>;
  lastMigration: string | null;
  /** As the state file says it; shown as written. */
  updatedAt: string | null;
}

export interface Commit {
  sha: string;
  title: string;
}

export interface PartStatus {
  id: string;
  label: string;
  worker: string;
  /** The commit it last deployed, from the state file. */
  deployed: Fact<{ sha: string }>;
  /** The live Worker version id: always unknown in D1 (it needs wrangler). */
  version: Fact<{ id: string }>;
  /** Commits on main since its last deploy that it would ship, newest first. */
  waiting: Fact<{ commits: Commit[]; more: boolean }>;
}

export type HealthState = 'up' | 'down' | 'unknown';

export interface HealthStatus {
  id: string;
  label: string;
  part: string;
  /** Host and path only. */
  where: string;
  state: HealthState;
  status: number | null;
  ms: number | null;
  at: Iso | null;
  /** Why it is down or unknown, in plain words; `null` when up. */
  detail: string | null;
}

export interface SiteStatus {
  id: string;
  name: string;
  repo: string;
  branch: string;
  /** When this status was read. */
  readAt: Iso;
  /** The newest main this PC knows, and when this PC last fetched it. */
  main: Fact<{ sha: string; fetchedAt: Iso | null }>;
  state: Fact<{ updatedAt: string | null }>;
  parts: PartStatus[];
  migrations: Fact<{ last: string; pending: string[] }> | null;
  packages: Fact<{ changed: boolean }> | null;
  health: HealthStatus[];
  /** What the recipe would do, for the panel's "How a deploy runs" list. */
  steps: { n: number; title: string; change: string | null }[];
  /** `fixture` for sample data; `live` when read from this PC and the live URLs. */
  origin: { kind: 'fixture' | 'live'; label: string };
  /**
   * What Roll back would restore, from the site's run record (S4-D3): the last deploy's recorded rollback points.
   * `null` when nothing is recorded to roll back to; absent when the record wasn't read. Roll back is only offered.
   */
  rollback?: RollbackOffer | null;
}

/** The last deploy that put something live, and the versions it recorded before it did (S4-D3). */
export interface RollbackOffer {
  /** The deploy run it undoes. */
  runId: string;
  /** When that deploy was clicked. */
  at: Iso;
  /** Each part that went live in that run: the version to go back to, and the commits. */
  parts: { part: string; label: string; versionId: string; deployedCommit: string; prevCommit: string | null }[];
  /** The last migration that run applied, if any. No button rolls a migration back. */
  migrated: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN_ID = /^[a-z0-9-]{1,100}$/;

/**
 * What Roll back would restore, from the run record's text (`<site>.jsonl`, written by runner.ts). Pure. The last run
 * that put a part live counts; its parts are those with both a `deployed` line and a recorded `rollback-point` (a
 * Worker version id) in that run. Nothing when that run was already rolled back. Lines that aren't exactly what the
 * runner writes are skipped: the offer is never guessed.
 */
export function rollbackOfferOf(recordText: string, recipe: SiteRecipe): RollbackOffer | null {
  const lines: Record<string, unknown>[] = [];
  for (const raw of recordText.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    try {
      const v = JSON.parse(raw) as unknown;
      if (typeof v === 'object' && v !== null && !Array.isArray(v) && (v as Record<string, unknown>).site === recipe.id) lines.push(v as Record<string, unknown>);
    } catch {
      // a torn or damaged line is skipped
    }
  }
  const runOf = (l: Record<string, unknown>) => (typeof l.runId === 'string' && RUN_ID.test(l.runId) ? l.runId : null);
  let last: string | null = null;
  for (const l of lines) if (l.kind === 'deployed' && runOf(l)) last = runOf(l);
  if (!last) return null;
  if (lines.some((l) => l.kind === 'rollback-finished' && l.forRunId === last && l.code === 'rolled-back')) return null;
  const run = lines.filter((l) => runOf(l) === last);
  const parts: RollbackOffer['parts'] = [];
  for (const p of recipe.parts) {
    const point = run.find((l) => l.kind === 'rollback-point' && l.part === p.id);
    const went = run.find((l) => l.kind === 'deployed' && l.part === p.id);
    if (!point || !went || typeof point.versionId !== 'string' || !UUID.test(point.versionId) || typeof went.commit !== 'string' || !COMMIT.test(went.commit)) continue;
    const prev = typeof point.prevCommit === 'string' && COMMIT.test(point.prevCommit) ? point.prevCommit : null;
    parts.push({ part: p.id, label: p.label, versionId: point.versionId, deployedCommit: went.commit, prevCommit: prev });
  }
  if (!parts.length) return null;
  const clicked = run.find((l) => l.kind === 'deploy-clicked');
  const migrated = run.find((l) => l.kind === 'migrated' && typeof l.last === 'string' && /^[0-9]{1,8}$/.test(l.last));
  return { runId: last, at: typeof clicked?.at === 'string' ? clicked.at : typeof run[0].at === 'string' ? run[0].at : '', parts, migrated: migrated ? (migrated.last as string) : null };
}

// ── Redaction ────────────────────────────────────────────────────────────────

const REDACTIONS: readonly [RegExp, string][] = [
  [/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, '[hidden token]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[hidden key]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, '[hidden token]'],
  [/\bAKIA[0-9A-Z]{12,}/g, '[hidden key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [hidden]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[hidden]@'],
  [/([?&](?:token|key|password|passwd|secret|sig|signature|auth|access_token|apikey|api_key)=)[^\s&#]+/gi, '$1[hidden]'],
  [/\b(password|passwd|pwd|secret|api[_-]?key|token)(\s*[:=]\s*)\S+/gi, '$1$2[hidden]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[hidden token]'],
];

/** `text` with anything secret-shaped hidden, trimmed to `max` characters. */
export function redact(text: string, max = 200): string {
  let out = text.replace(/[\u0000-\u001f\u007f]/g, ' ');
  for (const [re, by] of REDACTIONS) out = out.replace(re, by);
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/** A live URL as the panel shows it: host and path, no scheme, query, fragment or credentials. */
export function whereOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return 'unknown address';
  }
}

// ── The state file ───────────────────────────────────────────────────────────

const COMMIT = /^[0-9a-f]{7,40}$/;

/**
 * Read the deploy state file's text. Only the recipe's own keys are read, and each must look like
 * what it is: a commit (7 to 40 lowercase hex), a migration number (the recipe's digits). Anything
 * else is left as absent, never passed on.
 */
export function parseDeployState(text: string, recipe: SiteRecipe): Fact<{ state: DeployState }> {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return unknown('The deploy state file is not valid JSON.');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return unknown('The deploy state file is not a JSON object.');
  const o = v as Record<string, unknown>;
  const commits: Record<string, string | null> = {};
  for (const p of recipe.parts) {
    const c = o[p.stateKey];
    commits[p.stateKey] = typeof c === 'string' && COMMIT.test(c) ? c : null;
  }
  const digits = recipe.migrations?.digits ?? 0;
  const m = recipe.migrations ? o[recipe.migrations.stateKey] : undefined;
  const lastMigration = typeof m === 'string' && new RegExp(`^[0-9]{${digits}}$`).test(m) ? m : null;
  const u = o.updatedAt;
  const updatedAt = typeof u === 'string' && /^[0-9T:.+\-Z ]{1,40}$/.test(u) ? u : null;
  return { kind: 'known', state: { commits, lastMigration, updatedAt } };
}

// ── Live checks ──────────────────────────────────────────────────────────────

export const BUNDLE_ONLY_IN_DEPLOY = 'It answers. Whether it loads the newest bundle is checked only during a deploy.';

/**
 * What a live check's answer means, from its status and (for JSON checks) its parsed body. Pure.
 * For `html-references-bundle`, `bundleRef` is the path this run's page must load (`entryUrl` + the entry file) and
 * `body` the page's text. Without a `bundleRef` (the read-only panel), it is judged as `http-200`, and says so.
 */
export function judgeCheck(check: LiveCheck, status: number, body: unknown, bundleRef: string | null = null): { state: HealthState; detail: string | null } {
  if (status !== 200) return { state: 'down', detail: status >= 300 && status < 400 ? `It redirects (HTTP ${status}); redirects are not followed.` : `HTTP ${status}` };
  const o = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  switch (check.expect) {
    case 'http-200':
      return { state: 'up', detail: null };
    case 'html-references-bundle':
      if (bundleRef === null) return { state: 'up', detail: BUNDLE_ONLY_IN_DEPLOY };
      // The exact path in a src or href attribute: quoted, so a longer name that merely contains it doesn't count.
      return typeof body === 'string' && (body.includes(`"${bundleRef}"`) || body.includes(`'${bundleRef}'`))
        ? { state: 'up', detail: null }
        : { state: 'down', detail: `It answers, but the page doesn't load this deploy's bundle (${redact(bundleRef.split('/').pop() ?? '', 80)}) yet.` };
    case 'json-ok':
      return o?.ok === true ? { state: 'up', detail: null } : { state: 'down', detail: 'It answered, but not {"ok":true}.' };
    case 'json-db-up':
      return o?.db === 'up' ? { state: 'up', detail: null } : { state: 'down', detail: `The database answered "${redact(String(o?.db ?? 'nothing'), 20)}".` };
  }
}

export const VERSION_UNKNOWN = "Reading the live Worker version needs wrangler, which the status reader never runs. A deploy records each version in the site's run record.";

/** A status where everything is unknown, for a site that could not be read at all. */
export function unreadStatus(recipe: SiteRecipe, readAt: Iso, reason: string, origin: SiteStatus['origin']): SiteStatus {
  return {
    id: recipe.id, name: recipe.name, repo: recipe.repo, branch: recipe.branch, readAt, origin,
    main: unknown(reason), state: unknown(reason),
    parts: recipe.parts.map((p) => ({ id: p.id, label: p.label, worker: p.worker, deployed: unknown(reason), version: unknown(VERSION_UNKNOWN), waiting: unknown(reason) })),
    migrations: recipe.migrations ? unknown(reason) : null,
    packages: recipe.packageLock ? unknown(reason) : null,
    health: recipe.checks.map((c) => ({ id: c.id, label: c.label, part: c.part, where: whereOf(c.url), state: 'unknown', status: null, ms: null, at: null, detail: 'Not checked.' })),
    steps: stepsOf(recipe),
  };
}

export function stepsOf(recipe: SiteRecipe): SiteStatus['steps'] {
  return recipe.steps.map((s) => ({ n: s.n, title: s.title, change: s.change }));
}
