// Icathos's Update & Restart, L6: the update process. The office (src/server/icathos-update.ts) forks this file, once
// per step, with an IPC channel and no shell, as it forks the Sites deploy process. It runs one step, answers once,
// and exits. A build and self-test that runs for many minutes shouldn't run inside the office's own event loop.
//
// The steps (one message each, never argv, the environment or a file):
//   - check:   fetch main into the launcher's cache clone and say whether its tip is offered (release.ts
//              checkForUpdate). Decision 14 (main's checks passed on that commit) is the office's to answer, with its
//              own GitHub reader, after this returns.
//   - prepare: stage, build and self-test that commit beside the running release (release.ts prepareUpdate). Refuses a
//              package or Electron change (Decision 15). Never switches anything.
//   - request: write the restart request (restart.ts) for the launcher, only once the request passes the launcher's own
//              judgement here too.
//
// prepare and request are the owner's (`app.update`: owner only, desktop only, typed short SHA, at the route). The
// owner rule is asked AGAIN before every change and after every wait (`recheck`): this process's IPC channel to the
// office must still be open (a stopped office fails it), and the office itself answers its own rule, at that moment,
// for the account that clicked: `ownerGate('app.update', …)` with its accounts file read afresh and the click's
// desktop proof compared with this office run's key. So the proof never leaves the office process, and nothing of
// src/ is imported here (this folder is also built on its own, for the launcher).
//
// Nothing is printed. The update record (updates.jsonl) is release.ts's: SHAs, steps, results, redacted first lines.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, run } from './process.js';
import {
  checkForUpdate, defaultSteps, gitArgs, isSha, launcherHome, MAIN_REF, prepareUpdate, readCurrent, readRecords, rolledBackShas,
  type CheckOptions, type CheckResult, type LauncherHome, type PrepareResult, type Step,
} from './release.js';
import { judgeRestartRequest, writeRestartRequest, type RequestFacts } from './restart.js';

/** Who the update record names for the office's update steps. */
export const UPDATE_WHO = 'icathos-update';
/** How long the office has to answer one re-check before the step stops. */
export const RECHECK_MS = 15_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The launcher home a message names, when it is one: an absolute `<LocalAppData>\Icathos` folder. */
export function homeFrom(v: unknown): LauncherHome | null {
  if (!text(v, 400) || !path.isAbsolute(v)) return null;
  const home = launcherHome(path.dirname(path.resolve(v)));
  return home.home.toLowerCase() === path.resolve(v).toLowerCase() ? home : null;
}

export interface Refusal {
  code: string;
  message: string;
}

/** A refusal as the office answers a re-check: null, or a bounded code and message. Anything else is a refusal. */
export function refusalOf(v: unknown): Refusal | null | undefined {
  if (v === null) return null;
  if (isObj(v) && text(v.code, 40) && text(v.message, 500)) return { code: v.code, message: v.message };
  return undefined;
}

// ── The messages ────────────────────────────────────────────────────────────────

export interface OwnerStep {
  t: 'prepare' | 'request';
  home: LauncherHome;
  sha: string;
  /** The owner's account name, for the record and the request (the office checks the account itself). */
  by: string;
}

/** A prepare or request message, checked: exactly these keys; null for anything else. */
export function parseOwnerStep(m: unknown): OwnerStep | null {
  if (!isObj(m) || (m.t !== 'prepare' && m.t !== 'request')) return null;
  const keys = ['t', 'home', 'sha', 'by'];
  if (Object.keys(m).length !== keys.length || !keys.every((k) => Object.hasOwn(m, k))) return null;
  const home = homeFrom(m.home);
  if (!home || !isSha(m.sha) || !text(m.by, 200)) return null;
  return { t: m.t, home, sha: m.sha, by: m.by };
}

/**
 * What one step answers the office. `code` is one of a few words. `message` is the full answer, which may hold a raw
 * output line (and so a local path): the office keeps it in its own local log and never publishes it; what the feed
 * shows is the office's fixed text for `code` (and `step`). See src/server/icathos-update.ts `publicMessage`.
 */
export interface StepResult {
  ok: boolean;
  code: string;
  message: string;
  /** A failed prepare: the release manager's step that failed (`stage`, `build:client`, `icathos:test`, …). */
  step?: string;
  /** check only: what it found. */
  check?: CheckResult;
}

export interface ChildDeps {
  connected(): boolean;
  /** Ask the office its owner rule for this click, now: null when it still holds, else why not. */
  askOwner(): Promise<Refusal | null>;
  check(o: Pick<CheckOptions, 'cacheRepo' | 'current' | 'rolledBack'>): Promise<CheckResult>;
  prepare(o: { home: LauncherHome; sha: string; who: string; steps: readonly Step[] }): Promise<PrepareResult>;
  /** The cache clone's main tip, read now (no fetch). */
  tip(cacheRepo: string): Promise<string | null>;
  releaseExists(home: LauncherHome, sha: string): boolean;
  steps(): readonly Step[];
  now(): number;
}

const refused = (message: string): StepResult => ({ ok: false, code: 'refused', message });
const OFFICE_GONE: Refusal = { code: 'office-gone', message: 'The office this update came from has stopped.' };

/** The owner rule, asked again: the channel first (no channel, no answer), then the office's own answer. */
export async function recheck(deps: Pick<ChildDeps, 'connected' | 'askOwner'>): Promise<Refusal | null> {
  if (!deps.connected()) return OFFICE_GONE;
  try {
    const no = await deps.askOwner();
    return deps.connected() ? no : OFFICE_GONE;
  } catch {
    return OFFICE_GONE;
  }
}

/** check: whether main's tip is offered (before Decision 14, which the office answers). */
export async function handleCheck(raw: unknown, deps: ChildDeps): Promise<StepResult> {
  if (!isObj(raw) || raw.t !== 'check' || Object.keys(raw).length !== 2) return refused("The update process didn't get a readable check.");
  const home = homeFrom(raw.home);
  if (!home) return refused("The launcher's folder isn't an Icathos folder, so nothing is checked.");
  let current: string | null;
  try {
    current = readCurrent(home.currentFile)?.sha ?? null;
  } catch {
    return refused("current.json can't be read, so nothing is checked.");
  }
  const check = await deps.check({ cacheRepo: home.cacheRepo, current, rolledBack: rolledBackShas(readRecords(home.recordFile)) });
  return { ok: check.kind !== 'error', code: check.kind, message: check.kind === 'error' ? check.message : '', check };
}

/** prepare: stage, build and self-test `sha`, with the owner rule asked before and after. Never switches. */
export async function handlePrepare(m: OwnerStep, deps: ChildDeps): Promise<StepResult> {
  const before = await recheck(deps);
  if (before) return { ok: false, code: before.code, message: `${before.message} Nothing was prepared.` };
  const r = await deps.prepare({ home: m.home, sha: m.sha, who: UPDATE_WHO, steps: deps.steps() });
  const after = await recheck(deps);
  if (after) return { ok: false, code: after.code, message: `${after.message} The prepared version is kept, but nothing restarts.` };
  if (r.kind === 'ready') return { ok: true, code: 'ready', message: `${m.sha.slice(0, 7)} is built and tested.` };
  if (r.kind === 'refused') return { ok: false, code: r.reason, message: r.message };
  // The full line is for the office's local log only (it can hold a path); the step name is what may be shown.
  return { ok: false, code: 'failed', step: r.step, message: `The update didn't pass ${r.step}${r.line ? `: ${r.line}` : ''}. Nothing was switched.` };
}

/** request: write the restart request, once it passes the launcher's own judgement and, last, the owner rule. */
export async function handleRequest(m: OwnerStep, deps: ChildDeps): Promise<StepResult> {
  const tip = await deps.tip(m.home.cacheRepo);
  let current;
  try {
    current = readCurrent(m.home.currentFile);
  } catch {
    return refused("current.json can't be read, so nothing restarts.");
  }
  const records = readRecords(m.home.recordFile);
  const facts: RequestFacts = { now: deps.now(), current, records, tip, rolledBack: rolledBackShas(records), releaseExists: (sha) => deps.releaseExists(m.home, sha) };
  const verdict = judgeRestartRequest({ sha: m.sha, at: new Date(deps.now()).toISOString(), by: m.by, id: '0'.repeat(32) }, facts);
  if (!verdict.ok) return refused(`The restart wasn't asked for: ${verdict.reason}.`);
  // The owner rule, after every wait above and right before the one change: nothing is awaited after this answer.
  const no = await recheck(deps);
  if (no) return { ok: false, code: no.code, message: `${no.message} Nothing restarts.` };
  writeRestartRequest(m.home.home, { sha: m.sha, by: m.by }, deps.now);
  return { ok: true, code: 'requested', message: `Icathos restarts into ${m.sha.slice(0, 7)}.` };
}

/** One message to one answer. Never throws. */
export async function handleMessage(raw: unknown, deps: ChildDeps): Promise<StepResult> {
  try {
    if (isObj(raw) && raw.t === 'check') return await handleCheck(raw, deps);
    const m = parseOwnerStep(raw);
    if (!m) return refused("The update process didn't get a readable step. Nothing was done.");
    return m.t === 'prepare' ? await handlePrepare(m, deps) : await handleRequest(m, deps);
  } catch {
    return { ok: false, code: 'failed', message: 'The update process failed before it finished. Nothing was switched.' };
  }
}

// ── The real process ────────────────────────────────────────────────────────────

/** The cache clone's main tip, from git, with the launcher's clean environment and no prompt. */
async function readTip(cacheRepo: string): Promise<string | null> {
  const res = await run('git', gitArgs(['rev-parse', '--verify', '--quiet', `${MAIN_REF}^{commit}`]), { cwd: cacheRepo, env: cleanEnv(process.env), timeoutMs: 60_000 });
  const out = res.stdout.trim();
  return res.code === 0 && isSha(out) ? out : null;
}

/** Asks the office over IPC: `{t:'recheck', n}`, answered `{t:'recheck', n, refusal}`. No answer in time is a refusal. */
function ipcAskOwner(): () => Promise<Refusal | null> {
  let n = 0;
  return () => new Promise<Refusal | null>((resolve) => {
    const id = ++n;
    let done = false;
    const finish = (v: Refusal | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.off('message', onMessage);
      process.off('disconnect', onGone);
      resolve(v);
    };
    const onMessage = (m: unknown) => {
      if (!isObj(m) || m.t !== 'recheck' || m.n !== id) return;
      const r = refusalOf(m.refusal);
      finish(r === undefined ? { code: 'refused', message: 'The office answered the owner check with something unreadable.' } : r);
    };
    const onGone = () => finish(OFFICE_GONE);
    const timer = setTimeout(() => finish({ code: 'refused', message: "The office didn't answer the owner check in time." }), RECHECK_MS);
    process.on('message', onMessage);
    process.once('disconnect', onGone);
    try {
      process.send!({ t: 'recheck', n: id });
    } catch {
      finish(OFFICE_GONE);
    }
  });
}

export function nodeChildDeps(): ChildDeps {
  return {
    connected: () => process.connected === true,
    askOwner: ipcAskOwner(),
    check: (o) => checkForUpdate({ ...o, checksPassed: async () => true }),
    prepare: (o) => prepareUpdate(o),
    tip: readTip,
    releaseExists: (home, sha) => isSha(sha) && existsSync(path.join(home.releasesDir, sha)),
    // The host's Node runs the release's build and tests (this process runs on it: the office forked it).
    steps: () => defaultSteps(process.execPath),
    now: () => Date.now(),
  };
}

/** Started by the office's fork: one step message, one answer, exit. */
function main(): void {
  if (typeof process.send !== 'function') {
    process.exitCode = 2; // only ever started by the office, with an IPC channel
    return;
  }
  const quit = setTimeout(() => process.exit(1), 30_000); // no message came
  const onStep = (msg: unknown) => {
    if (isObj(msg) && msg.t === 'recheck') return; // a re-check answer, for ipcAskOwner
    process.off('message', onStep);
    clearTimeout(quit);
    void handleMessage(msg, nodeChildDeps()).then((result) => {
      if (!process.connected) return process.exit(0);
      process.send!({ t: 'result', result }, () => process.exit(0));
    });
  };
  process.on('message', onStep);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
