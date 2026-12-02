// Roll back (S4-D3; icathos/docs/stage4-plan.md section 4.2 step 7): put each part of a site's last deploy back on
// the Worker version the runner recorded before that deploy changed anything. Owned by the Backend desk. Merging it
// needs Sky's OK, after two security-lens reviews.
//
// What it will and won't do:
// - **Only on the owner's own click, and only offered.** `rollback()` is the only entry, and it needs the owner route's
//   typed confirmation (the site's id, the route's `site.rollback` rule). Nothing calls it by itself: a failed live
//   check after a deploy offers Roll back (runner.ts), and never runs it (Decision 19). There's no timer or retry.
// - **Only to a recorded version.** The target is the last deploy's `rollback-point` in the site's run record
//   (`rollbackOfferOf`, status.ts), a Worker version id. Nothing else, nothing typed.
// - **Re-checked at the effect** (as the deploy is): right before each part rolls back, the owner route's rule again
//   (`recheck`), then a record line that must be written, then the rule once more with nothing awaited before the
//   command. The site's lock is the deploy's: a rollback and a deploy never run together.
// - **Then verified:** the live version must be the recorded one afterwards, and the part's live checks are asked.
// - **Migrations are never rolled back.** The answer says which migration the database stays at.
// - **No password.** A rollback needs none; the request has no field for one (Decision 17 (a) is the deploy's).
//
// Every effect is injected (`RunnerDeps`, the runner's own); the tests use a stub wrangler and network only.

import { join } from 'node:path';
import type { Command, RecipeStep, SiteRecipe } from './recipes/recipe.js';
import { recipeProblems } from './recipes/recipe.js';
import { cleanEnv, liveVersion, waitUp, writeState, type CheckResult, type ExecResult, type RunEvent, type RunnerDeps, type RunnerLocal } from './runner.js';
import { redact, rollbackOfferOf, whereOf, type RollbackOffer } from './status.js';

/** One click on Roll back, after the owner route's checks. */
export interface RollbackRequest {
  siteId: string;
  /** What the owner typed: the site's id. */
  confirm: string;
  /** The owner's account, from the session (never a typed name). */
  by: { id: string; name: string };
  /** The owner route's own rule, asked afresh right before each change: `null` while the caller may still. */
  recheck(): { code: string; message: string } | null;
}

export type RollbackCode = 'rolled-back' | 'nothing-to-roll-back' | 'refused' | 'busy' | 'failed' | 'check-failed';

export interface RollbackResult {
  ok: boolean;
  code: RollbackCode;
  message: string;
  runId: string;
  /** The deploy run it rolled back, when there was one. */
  forRunId: string | null;
  /** Each part now on its recorded version (`already` when it was on it before this click). */
  rolledBack: { part: string; versionId: string; already: boolean }[];
  checks: CheckResult[];
  /** The migration the database stays at: no button rolls it back. */
  migrated: string | null;
  recordComplete: boolean;
}

const RECORD_MAX = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIMEOUTS = { account: 60_000, status: 60_000, rollback: 5 * 60_000 };

/** The owner route's rule for the rollback confirmation: the site's id, spaces and case aside. */
export function rollbackConfirmOk(siteId: string, typed: string): boolean {
  return typed.trim().replace(/\s+/g, ' ').toLowerCase() === siteId.toLowerCase();
}

class Stop extends Error {
  constructor(readonly code: RollbackCode, message: string) {
    super(message);
  }
}

/** Roll a site back to its last deploy's recorded versions, because the owner clicked. Never throws. */
export async function rollback(recipe: SiteRecipe, local: RunnerLocal, req: RollbackRequest, deps: RunnerDeps, onEvent: (e: RunEvent) => void = () => {}): Promise<RollbackResult> {
  const runId = `${recipe.id}-rb-${deps.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const result: RollbackResult = { ok: false, code: 'refused', message: '', runId, forRunId: null, rolledBack: [], checks: [], migrated: null, recordComplete: true };
  const done = (code: RollbackCode, message: string): RollbackResult => {
    result.code = code;
    result.ok = code === 'rolled-back' || code === 'nothing-to-roll-back';
    const notes = [
      code !== 'rolled-back' && result.rolledBack.some((r) => !r.already) ? `Already rolled back in this click: ${result.rolledBack.filter((r) => !r.already).map((r) => r.part).join(' and ')}.` : '',
      result.migrated ? `The database stays at migration ${result.migrated}: no button rolls a migration back.` : '',
      result.recordComplete ? '' : "The run record couldn't be fully written.",
    ].filter(Boolean);
    result.message = [message, ...notes].join(' ');
    return result;
  };

  const problems = recipeProblems(recipe);
  if (problems.length) return done('refused', `The recipe isn't sound: ${problems[0]}. Nothing was rolled back.`);
  if (req.siteId !== recipe.id) return done('refused', 'That rollback is for another site. Nothing was rolled back.');
  if (typeof req.confirm !== 'string' || !rollbackConfirmOk(recipe.id, req.confirm)) return done('refused', `Type "${recipe.id}" to confirm the rollback. Nothing was rolled back.`);
  if (!req.by || typeof req.by.id !== 'string' || !req.by.id || typeof req.by.name !== 'string' || !req.by.name) return done('refused', 'A rollback needs the owner who clicked. Nothing was rolled back.');
  if (typeof req.recheck !== 'function') return done('refused', "A rollback needs the owner route's re-check. Nothing was rolled back.");
  const first = req.recheck();
  if (first) return done('refused', `${first.message} Nothing was rolled back.`);

  // The deploy's own lock: a rollback and a deploy of one site never run together.
  const release = await deps.lock(join(local.recordDir, `${recipe.id}.lock`)).catch(() => null);
  if (!release) return done('busy', `A deploy or rollback of ${recipe.name} is already running. Nothing was rolled back.`);
  try {
    return await run(recipe, local, req, deps, onEvent, result, done);
  } finally {
    await release().catch(() => undefined);
  }
}

async function run(
  recipe: SiteRecipe, local: RunnerLocal, req: RollbackRequest, deps: RunnerDeps, onEvent: (e: RunEvent) => void,
  result: RollbackResult, done: (code: RollbackCode, message: string) => RollbackResult,
): Promise<RollbackResult> {
  const recordFile = join(local.recordDir, `${recipe.id}.jsonl`);
  const env = cleanEnv(deps.baseEnv());
  const scrub = (line: string) => redact(line.split(local.cloudflareAccountId).join('[office account]').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'), 300);
  const record = async (kind: string, fields: Record<string, unknown> = {}) => {
    await deps.append(recordFile, JSON.stringify({ at: new Date(deps.now()).toISOString(), runId: result.runId, site: recipe.id, by: req.by.name, byId: req.by.id, kind, ...fields }));
  };
  /** A line about something that already happened: never thrown, so a broken record can't hide a change. */
  const recordAfter = async (kind: string, fields: Record<string, unknown> = {}) => {
    try {
      await record(kind, fields);
    } catch {
      result.recordComplete = false;
    }
  };
  const step = (id: string, title: string, state: 'running' | 'done' | 'skipped' | 'failed', detail: string | null = null) => onEvent({ t: 'step', id, title, state, detail });
  const exec = async (id: string, c: Command, timeoutMs: number, quiet: boolean): Promise<ExecResult> => {
    let r: ExecResult;
    try {
      r = await deps.exec(c.exe, [...c.args], { repo: local.repoPath, cwd: c.cwd === '.' ? local.repoPath : join(local.repoPath, ...c.cwd.split('/')), env, timeoutMs });
    } catch (e) {
      r = { code: -1, out: `It could not be started: ${e instanceof Error ? e.message : 'unknown error'}` };
    }
    const lines = r.out.split(/\r?\n/).filter((l) => l.trim()).map(scrub);
    if (!quiet) for (const text of lines) onEvent({ t: 'line', step: id, text });
    await recordAfter('command', { step: id, exe: c.exe, args: c.args.map((a) => redact(a, 80)), exit: r.code, lines: quiet ? [] : lines.slice(-40) });
    return r;
  };
  /** Right before a change: the owner route's rule, a record line that must be written, and the rule once more. */
  const guard = async (before: string) => {
    const ask = () => {
      const no = req.recheck();
      if (no) throw new Stop('refused', `${no.message} Stopped before ${before}.`);
    };
    ask();
    try {
      await record('guard', { before });
    } catch {
      throw new Stop('refused', `The run record can't be written, so it stopped before ${before}.`);
    }
    ask();
  };

  // What to roll back to: the last deploy's recorded versions. Read before anything is written.
  let offer: RollbackOffer | null;
  try {
    offer = rollbackOfferOf(await deps.readText(recordFile, RECORD_MAX), recipe);
  } catch {
    offer = null;
  }
  if (!offer) return done('nothing-to-roll-back', `No recorded rollback point for ${recipe.name}: no deploy since the last rollback put anything live. Nothing was rolled back.`);
  result.forRunId = offer.runId;
  result.migrated = offer.migrated;

  try {
    await record('rollback-clicked', { forRunId: offer.runId, parts: offer.parts.map((p) => ({ part: p.part, versionId: p.versionId })) });
  } catch {
    return done('refused', "The run record couldn't be written, so nothing was rolled back.");
  }

  try {
    // The Cloudflare sign-in is the office's account (D-6). What it prints (the signed-in person) isn't kept.
    for (const s of recipe.steps.filter((x: RecipeStep) => x.kind === 'account')) {
      step(s.id, s.title, 'running');
      for (const c of s.commands) {
        const r = await exec(s.id, c, TIMEOUTS.account, true);
        if (r.code !== 0) throw new Stop('refused', 'wrangler is not signed in. Sign in with "wrangler login" yourself, then roll back again. Nothing was rolled back.');
        if (!r.out.toLowerCase().includes(local.cloudflareAccountId)) throw new Stop('refused', "wrangler is signed in to a different Cloudflare account, not the office's. Nothing was rolled back.");
      }
      step(s.id, s.title, 'done');
    }

    // Each part, in the reverse of the deploy's order (the web app before the API it calls).
    const order = [...offer.parts].sort((a, b) => recipe.parts.findIndex((p) => p.id === b.part) - recipe.parts.findIndex((p) => p.id === a.part));
    for (const o of order) {
      const p = recipe.parts.find((x) => x.id === o.part)!;
      const id = `${p.id}-rollback`;
      const title = `Roll back ${p.label}`;
      if (!UUID.test(o.versionId)) throw new Stop('failed', `${p.label}'s recorded version isn't a version id, so it wasn't rolled back.`);
      const now = await exec(id, p.versionStatus, TIMEOUTS.status, true);
      const live = now.code === 0 ? liveVersion(now.out) : null;
      if (!live) throw new Stop('failed', `${p.label}'s live version couldn't be read, so it wasn't rolled back.`);
      await recordAfter('rollback-from', { part: p.id, worker: p.worker, from: live, to: o.versionId });
      if (live === o.versionId) {
        result.rolledBack.push({ part: p.id, versionId: o.versionId, already: true });
        step(id, title, 'skipped', `${p.label} is already on version ${o.versionId}.`);
        continue;
      }
      await guard(`rolling back ${p.label}`);
      step(id, title, 'running');
      const cmd: Command = { ...p.rollback, args: p.rollback.args.map((a) => (a === '{versionId}' ? o.versionId : a)) };
      const r = await exec(id, cmd, TIMEOUTS.rollback, false);
      if (r.code !== 0) throw new Stop('failed', `Rolling back ${p.label} failed (exit ${r.code}).`);
      // It must now be live on exactly the recorded version.
      const after = await exec(id, p.versionStatus, TIMEOUTS.status, true);
      const nowLive = after.code === 0 ? liveVersion(after.out) : null;
      if (nowLive !== o.versionId) throw new Stop('failed', `${p.label} was asked to roll back, but its live version is ${nowLive ?? 'unreadable'}, not the recorded ${o.versionId}. Look at it on Cloudflare.`);
      result.rolledBack.push({ part: p.id, versionId: o.versionId, already: false });
      if (o.prevCommit) await writeState(deps, local.stateFile, p.stateKey, o.prevCommit, deps.now()).catch(() => recordAfter('state-not-written', { part: p.id }));
      await recordAfter('rolled-back', { part: p.id, worker: p.worker, versionId: o.versionId, commit: o.prevCommit, forRunId: offer.runId });
      step(id, title, 'done', `Version ${o.versionId}`);
    }

    // The live checks of what was rolled back.
    const rolled = new Set(result.rolledBack.map((r) => r.part));
    const checks = recipe.checks.filter((c) => rolled.has(c.part));
    // Every page must still answer HTTP 200. Only the new-bundle reference is inapplicable:
    // a rollback restores a recorded Worker version rather than building a new bundle.
    result.checks = (await Promise.all(checks.map(async (c): Promise<CheckResult[]> => {
      if (c.expect !== 'html-references-bundle') return [await waitUp(c, deps)];
      const page = await waitUp({ ...c, expect: 'http-200' }, deps);
      return [page, { id: c.id + '-bundle', label: c.label + ' bundle reference', where: whereOf(c.url), state: 'not-applicable', detail: 'not applicable (rollback)' }];
    }))).flat();
    for (const c of result.checks) onEvent({ t: 'check', ...c });
    await recordAfter('checks', { checks: result.checks.map((c) => ({ id: c.id, state: c.state, detail: c.detail })) });
    const down = result.checks.filter((c) => c.state !== 'up' && c.state !== 'not-applicable');
    if (down.length) throw new Stop('check-failed', `Rolled back to the recorded versions, but a live check failed (${down.map((c) => c.label).join(', ')}). Look at the site; nothing more was changed.`);

    await recordAfter('rollback-finished', { forRunId: offer.runId, code: 'rolled-back', rolledBack: result.rolledBack });
    return done('rolled-back', `Rolled back ${result.rolledBack.map((r) => r.part).join(' and ')} to the versions recorded before the deploy, and the applicable live checks passed.`);
  } catch (e) {
    const stop = e instanceof Stop ? e : new Stop('failed', `The rollback stopped: ${redact(e instanceof Error ? e.message : 'unknown error', 160)}.`);
    await recordAfter('rollback-finished', { forRunId: offer.runId, code: stop.code, message: stop.message, rolledBack: result.rolledBack });
    return done(stop.code, stop.message);
  }
}
