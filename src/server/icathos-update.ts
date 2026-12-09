// Update & Restart (the one-click launcher design, L6; icathos/docs/stage4-plan.md §3.2): the office's side.
//
// Only an office started by the Icathos launcher has it: the launcher passes its home (%LOCALAPPDATA%\Icathos) as
// ICATHOS_LAUNCHER_HOME through the app to the office, and the release manager's files are there. An office started
// any other way (a hand-run checkout, before the first staged release) has no update service, and `app.update`
// answers not-available there, saying why.
//
// - **Check** (at start, then every six hours): the update process (icathos/launcher/update-child.ts) fetches main into
//   the launcher's cache clone and says whether its tip is offered. Decision 14 is answered HERE, with GitHub's own
//   checks of that exact commit on fuzyb/agent-office: a tip whose checks haven't all passed isn't offered.
// - **Run** (the owner's `app.update`, after the route's gates: owner, desktop only with this run's proof, the typed
//   short SHA): only the offered SHA, one at a time. The route is answered at once ("accepted"); the work goes on in
//   the background, and the feed (observer.ts) shows where it stands:
//     1. main's checks are asked again for that commit;
//     2. prepare (stage, build, self-test) in the update process, which asks this office's owner rule before and after;
//     3. Restart when idle (the default, Decision 16): wait until no worker is mid-turn, asking the owner rule each time;
//        Restart now: no wait;
//     4. the owner rule once more, then the update process writes the restart request for the launcher, after asking
//        the owner rule again itself, right before.
//   Every step's refusal stops the run; nothing is switched by this office (the launcher switches, gates and rolls
//   back: L8 and the stub).
// - **Restarting**: while it waits for the launcher, it looks at the launcher's update record (`updates.jsonl`) every
//   few seconds (a stat, then only the file's tail). A `refused` or `failed` restart line for that SHA, from after the
//   request, ends it as `failed` with the launcher's reason, but only a reason that is one of the launcher's own fixed
//   texts; any other text in the file is never shown.
// - **The owner rule** is always this office's own, asked at that moment: `ownerGate('app.update', …)` with the
//   accounts file as it is now, the click's network facts, and the click's desktop proof compared with this run's key.
//   The update process asks for it over its IPC channel, so the proof never leaves this process.
// - **The update process's environment** is the deploy process's allow-list (icathos-deploy.ts `childEnv`): no token,
//   secret or office variable. Its git uses the owner's existing credential helper without prompting (release.ts).
// - Nothing about an update is logged here but the step and the result code. The record is the release manager's.

import { fork as nodeFork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { childEnv } from './icathos-deploy.js';
import type { Refusal } from './http/routes/icathos-owner.js';

// ── What the observer feed carries (observer.ts setUpdate) ───────────────────────

/** Where Update & Restart stands (icathos-update.ts, the one-click launcher's L6). */
export type ObservedUpdateState = 'idle' | 'checking' | 'preparing' | 'waiting-idle' | 'restarting' | 'failed';
export const UPDATE_STATES: readonly ObservedUpdateState[] = ['idle', 'checking', 'preparing', 'waiting-idle', 'restarting', 'failed'];
/** Why main's latest commit isn't offered. */
export type ObservedNotOffered = 'checks-not-passed' | 'checks-unknown' | 'rolled-back' | 'error';
export const NOT_OFFERED_REASONS: readonly ObservedNotOffered[] = ['checks-not-passed', 'checks-unknown', 'rolled-back', 'error'];

/**
 * Update & Restart, as any signed-in viewer may read it: only SHAs, the public repository's commit titles (redacted
 * where they look like a secret), the owner-facing message, and the names of workers mid-turn (which the feed shows
 * anyway). Null in the snapshot when this office has no update service (it wasn't started by the Icathos launcher).
 */
export interface ObservedUpdate {
  /** The running release (null before the launcher's first install). */
  current: string | null;
  state: ObservedUpdateState;
  /** Main's latest commit, when it is offered: its SHA and What's new. */
  offer: { sha: string; commits: { sha: string; title: string }[]; more: boolean } | null;
  notOffered: { reason: ObservedNotOffered; message: string } | null;
  /** The version being prepared or restarted into. */
  sha: string | null;
  /** The last outcome or what is happening now, for the owner. */
  message: string | null;
  /** Restart when idle: the workers it waits for. */
  waitingOn: string[];
  /** When main was last checked (ms). */
  checkedAt: number | null;
}

const SHA40 = /^[0-9a-f]{40}$/;
const shaOrNull = (v: unknown) => (typeof v === 'string' && SHA40.test(v) ? v : null);
const bounded = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max) : '');

/**
 * A second guard on what the feed says (any signed-in viewer reads it): the service publishes only its own fixed texts
 * (`publicMessage`), and anything shaped like a local path or a secret is replaced all the same. Paths: a drive
 * (`C:\…`, `C:/…`), a share (`\\host\…`), a home or system folder (`/Users/…`, `/home/…`, `/root/…`, `/tmp/…`, `/var/…`,
 * `/private/…`), or `~/…`. Secrets: GitHub, Anthropic and Slack token shapes, `name=value` secrets, credentials in URLs,
 * and any run of 40 or more token characters that isn't a full commit SHA.
 */
export function scrubPublic(text: string): string {
  return text
    .replace(/\b[A-Za-z]:[\\/][^\s'"`<>|]*/g, '[path]')
    .replace(/\\\\[^\s'"`<>|]+/g, '[path]')
    .replace(/(^|[\s'"`(=:])(\/(?:Users|home|root|tmp|var|private|mnt|opt|etc)\/[^\s'"`<>|]*|~\/[^\s'"`<>|]*)/g, '$1[path]')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,})/g, '[redacted]')
    .replace(/\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|claim)[A-Za-z0-9_]*)(["']?\s*[=:]\s*["']?)[^\s"',;]+/gi, '$1$2[redacted]')
    .replace(/[A-Za-z0-9_-]{40,}/g, (m) => (SHA40.test(m) ? m : '[redacted]'));
}
const publicText = (v: unknown, max: number) => scrubPublic(bounded(v, max * 2)).slice(0, max);

/** Update & Restart's state as the feed carries it: only the known fields, each bounded (as the app reads them). */
export function projectUpdate(u: ObservedUpdate | null): ObservedUpdate | null {
  if (!u) return null;
  const offerSha = shaOrNull(u.offer?.sha);
  return {
    current: shaOrNull(u.current),
    state: UPDATE_STATES.includes(u.state) ? u.state : 'idle',
    offer: u.offer && offerSha ? {
      sha: offerSha,
      commits: u.offer.commits.slice(0, 30).filter((c) => SHA40.test(c.sha)).map((c) => ({ sha: c.sha, title: bounded(c.title, 200) })),
      more: u.offer.more === true || u.offer.commits.length > 30,
    } : null,
    notOffered: u.notOffered && NOT_OFFERED_REASONS.includes(u.notOffered.reason) ? { reason: u.notOffered.reason, message: publicText(u.notOffered.message, 300) } : null,
    sha: shaOrNull(u.sha),
    message: u.message === null ? null : publicText(u.message, 500),
    waitingOn: u.waitingOn.slice(0, 20).map((n) => bounded(n, 100)).filter(Boolean),
    // A time a Date can hold (at most 8.64e15 ms), as the app's wire parser requires.
    checkedAt: typeof u.checkedAt === 'number' && Number.isSafeInteger(u.checkedAt) && u.checkedAt > 0 && u.checkedAt <= 8.64e15 ? u.checkedAt : null,
  };
}

// ── The service ──────────────────────────────────────────────────────────────────

/** The update process's entry, from the app's root. */
export const UPDATE_CHILD = path.join('icathos', 'launcher', 'update-child.ts');
/** The repository releases come from (icathos/launcher/release.ts OFFICE_REPO_URL): its main's checks are Decision 14's. */
export const OFFICE_REPO = 'fuzyb/agent-office';
export const CHECK_FIRST_MS = 15_000;
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
export const IDLE_POLL_MS = 15_000;
/** The longest a prepare may take (the release's own build and self-test), and any other step. */
export const PREPARE_TIMEOUT_MS = 60 * 60_000;
export const STEP_TIMEOUT_MS = 10 * 60_000;
/** The longest list of mid-turn workers the feed names. */
export const MAX_WAITING = 20;

const SHA = /^[0-9a-f]{40}$/;
const short = (sha: string) => sha.slice(0, 7);

/**
 * The launcher home this office was started from: ICATHOS_LAUNCHER_HOME, when it is an absolute folder named Icathos
 * holding the release manager's current.json; else null (no update service).
 */
export function launcherHomeOf(env: Readonly<Record<string, string | undefined>>, exists: (p: string) => boolean = existsSync): string | null {
  const v = env.ICATHOS_LAUNCHER_HOME;
  if (!v || v.length > 400 || !path.isAbsolute(v)) return null;
  const home = path.resolve(v);
  if (path.basename(home).toLowerCase() !== 'icathos') return null;
  return exists(path.join(home, 'current.json')) ? home : null;
}

/** One owner click on Update, after the route's checks. */
export interface UpdateClick {
  sha: string;
  when: 'idle' | 'now';
  /** The owner's account, from the session. */
  by: { id: string; name: string };
  /** The request's network facts (`desktopNetwork`), fixed once it arrived. */
  network: boolean;
  /** The desktop proof the request presented, compared with this run's key at every re-check. */
  proof: string;
}

/** What the route answers an `app.update` that reached the service. */
export interface UpdateAnswer {
  ok: boolean;
  code: string;
  message: string;
}

export interface AppUpdates {
  /** Where Update & Restart stands now (as the feed shows it). */
  status(): ObservedUpdate;
  /** The owner's click: accepted (and run in the background) or refused at once. */
  run(click: UpdateClick): UpdateAnswer;
  /** Ask whether main's tip is offered. Skipped while an update is under way. */
  check(): Promise<void>;
  /** Check soon, then every six hours. */
  start(): void;
  stop(): void;
  /** The background run, for the tests: settles when it stops. */
  settled(): Promise<void>;
}

/** A step's answer from the update process, re-shaped field by field: nothing it sends passes through unchecked. */
export interface StepAnswer {
  ok: boolean;
  code: string;
  /** The process's full answer: for the office's local log only, never the feed (it can hold a raw output line). */
  message: string;
  /** A failed prepare: the release manager's step name (`stage`, `build:client`, `icathos:test`, …), as the feed may say it. */
  step?: string;
  check?: CheckAnswer;
}

/** The feed's text for a step that didn't succeed: fixed by its code (and step name); never the process's own words. */
const STEP_TEXT: Readonly<Record<string, string>> = {
  'packages-changed': 'This update changes packages; installing them is yours to run (the Icathos install script). Nothing was switched.',
  'electron-changed': 'This update changes the Electron version; installing it is yours to run (the Icathos install script). Nothing was switched.',
  'no-package-store': "This version's packages aren't installed; installing them is yours to run (the Icathos install script). Nothing was switched.",
  'no-current': "There's no installed release to update from; the first install is yours to run. Nothing was switched.",
  'not-main-tip': "That version is no longer main's latest commit. Nothing was switched.",
  'bad-sha': 'That version is not a full commit SHA. Nothing was switched.',
  'folder-taken': "A folder for this version exists and isn't a clean copy of it; it's kept for you to look at. Nothing was switched.",
  'not-owner': 'The owner check refused it at that point (the owner changed, or the account is gone). Nothing restarts.',
  'desktop-only': "The owner check refused it at that point (it wasn't this office's desktop app). Nothing restarts.",
  'office-gone': 'The office stopped before the update finished. Nothing restarts.',
};
const STEP_NAME = /^[a-z][a-z0-9:-]{0,39}$/;

/** What the feed says about a step that didn't succeed. The full answer goes to the office's local log instead. */
export function publicMessage(a: StepAnswer, phase: 'prepare' | 'request'): string {
  if (a.code === 'failed' && a.step) return `The update didn't pass ${a.step}. The details are in the update record. Nothing was switched.`;
  const fixed = STEP_TEXT[a.code];
  if (fixed) return fixed;
  return phase === 'prepare'
    ? "The update couldn't be prepared. The details are in the office's log. Nothing was switched."
    : "The restart couldn't be asked for. The details are in the office's log. Nothing restarts.";
}
export type CheckAnswer =
  | { kind: 'offer'; current: string | null; tip: string; commits: { sha: string; title: string }[]; more: boolean }
  | { kind: 'up-to-date'; current: string | null; tip: string }
  | { kind: 'not-offered'; current: string | null; tip: string; reason: 'rolled-back' | 'checks-not-passed' | 'checks-unknown'; message: string }
  | { kind: 'error'; message: string };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max) : '');
const shaOr = (v: unknown) => (typeof v === 'string' && SHA.test(v) ? v : null);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkOf(v: unknown): CheckAnswer | null {
  if (!isObj(v)) return null;
  if (v.kind === 'error') return { kind: 'error', message: str(v.message, 300) };
  const tip = shaOr(v.tip);
  const current = shaOr(v.current);
  if (!tip) return null;
  if (v.kind === 'up-to-date') return { kind: 'up-to-date', current, tip };
  if (v.kind === 'not-offered' && (v.reason === 'rolled-back' || v.reason === 'checks-not-passed' || v.reason === 'checks-unknown')) {
    return { kind: 'not-offered', current, tip, reason: v.reason, message: str(v.message, 300) };
  }
  if (v.kind === 'offer' && Array.isArray(v.commits)) {
    const commits = v.commits.slice(0, 200).filter(isObj).filter((c) => shaOr(c.sha)).map((c) => ({ sha: c.sha as string, title: str(c.title, 200) }));
    return { kind: 'offer', current, tip, commits, more: v.more === true };
  }
  return null;
}

export function stepAnswerOf(v: unknown): StepAnswer | null {
  if (!isObj(v) || typeof v.ok !== 'boolean' || typeof v.code !== 'string' || typeof v.message !== 'string') return null;
  const a: StepAnswer = { ok: v.ok, code: str(v.code, 40), message: str(v.message, 500) };
  if (typeof v.step === 'string' && STEP_NAME.test(v.step)) a.step = v.step;
  if (v.check !== undefined) {
    const c = checkOf(v.check);
    if (!c) return null;
    a.check = c;
  }
  return a;
}

/** Decision 14: whether every check GitHub has for exactly this commit has passed (at least one; none pending or failed). */
export function checksPassedOf(runs: { status: string; conclusion: string }[], statuses: { state: string }[]): boolean {
  if (runs.length + statuses.length === 0) return false;
  const runOk = (r: { status: string; conclusion: string }) => r.status.toLowerCase() === 'completed' && ['success', 'neutral', 'skipped'].includes(r.conclusion.toLowerCase());
  return runs.every(runOk) && statuses.every((s) => s.state.toLowerCase() === 'success');
}

/**
 * Decision 14 from GitHub, for one commit of fuzyb/agent-office: its check runs and commit statuses, read-only, through
 * the office's own `gh` (the machine's sign-in; nothing stored). A throw (gh missing, signed out, offline) is "unknown".
 */
export function ghChecksPassed(gh: (args: string[]) => Promise<string>): (sha: string) => Promise<boolean> {
  const lines = (out: string) => out.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  return async (sha) => {
    if (!SHA.test(sha)) return false;
    const [runs, statuses] = await Promise.all([
      gh(['api', `repos/${OFFICE_REPO}/commits/${sha}/check-runs?per_page=100`, '--paginate', '--jq', '.check_runs[] | {status, conclusion}']),
      gh(['api', `repos/${OFFICE_REPO}/commits/${sha}/status`, '--jq', '.statuses[] | {state}']),
    ]);
    return checksPassedOf(
      lines(runs).map((r) => ({ status: String(r.status ?? ''), conclusion: String(r.conclusion ?? '') })),
      lines(statuses).map((s) => ({ state: String(s.state ?? '') })),
    );
  };
}

/** The names of the workers mid-turn (working, or waiting on an answer in their terminal), as Restart when idle waits for. */
export function midTurnNames(floors: Iterable<{ workers: { list(): { kind: string; status: string; name: string }[] } }>): string[] {
  const out: string[] = [];
  for (const f of floors) for (const w of f.workers.list()) if (w.kind === 'agent' && (w.status === 'working' || w.status === 'needs_input')) out.push(w.name);
  return out.slice(0, MAX_WAITING);
}

// ── The launcher's answer to the restart request (icathos/launcher/supervise.ts, L8) ──

/** The launcher's update record, in its home (icathos/launcher/release.ts `recordFile`). */
export const RECORD_FILE = 'updates.jsonl';
/** How often Restarting looks at the record, and how much of its end is read (the newest lines). */
export const RESTART_POLL_MS = 3000;
export const RECORD_TAIL_BYTES = 64 * 1024;
/** The launcher's refusal while attached, word for word (supervise.ts ATTACHED_REFUSAL). */
export const LAUNCHER_ATTACHED_REFUSAL = 'This office was started outside Icathos. Close it when idle, open Icathos, then update.';
/** The launcher's fixed restart reasons (supervise.ts RESTART_REASONS): with the above, the only reasons the feed repeats. */
export const LAUNCHER_RESTART_REASONS: readonly string[] = [
  "the restart request isn't readable",
  'the restart request is from before Icathos was opened',
  "current.json can't be read",
  'that version has no Electron program',
  "the app couldn't be asked to close, so nothing was switched",
  "the app didn't close in time, so nothing was switched",
  "the office didn't leave the port, so nothing was switched",
  'current.json changed while the app closed, so nothing was switched',
  "current.json couldn't be switched, so nothing was switched",
];

export interface RestartOutcome {
  result: 'refused' | 'failed' | 'ok';
  /** The launcher's reason, only when it is one of its fixed texts; else null. */
  reason: string | null;
}

/**
 * The newest launcher restart line for `sha` at or after `since` (ms) in the record's tail. `partialStart`: the tail
 * begins mid-file, so its first line is cut. A last line without its newline is still being written. Malformed lines
 * are skipped.
 */
export function restartOutcomeOf(tail: string, sha: string, since: number, partialStart = false): RestartOutcome | null {
  const lines = tail.split('\n');
  lines.pop(); // after the last newline: nothing, or a line still being written
  if (partialStart) lines.shift();
  for (let i = lines.length - 1; i >= 0; i--) {
    let v: unknown;
    try {
      v = JSON.parse(lines[i]!);
    } catch {
      continue;
    }
    if (!isObj(v) || v.who !== 'launcher' || v.step !== 'restart' || v.to !== sha || typeof v.at !== 'string') continue;
    if (!(Date.parse(v.at) >= since)) continue;
    if (v.result !== 'refused' && v.result !== 'failed' && v.result !== 'ok') continue;
    const known = typeof v.reason === 'string' && (v.reason === LAUNCHER_ATTACHED_REFUSAL || LAUNCHER_RESTART_REASONS.includes(v.reason));
    return { result: v.result, reason: known ? (v.reason as string) : null };
  }
  return null;
}

/** The feed's text for the launcher's refused or failed restart: its fixed reason, or a fixed sentence. */
export function restartFailedText(o: RestartOutcome, sha: string): string {
  if (o.reason === LAUNCHER_ATTACHED_REFUSAL) return o.reason;
  const what = o.result === 'refused' ? `The Icathos launcher refused the restart into ${short(sha)}` : `The Icathos launcher couldn't restart into ${short(sha)}`;
  return o.reason ? `${what}: ${o.reason}.` : `${what}. The details are in the update record.`;
}

/** The record's last `max` bytes, when it is a file whose size or time changed since `seen`; else null. Never throws. */
export function readRecordTail(file: string, seen: { sig: string | null }, max = RECORD_TAIL_BYTES): { text: string; partialStart: boolean } | null {
  try {
    const st = statSync(file);
    const sig = `${st.size}:${st.mtimeMs}`;
    if (!st.isFile() || sig === seen.sig) return null;
    seen.sig = sig;
    const start = Math.max(0, st.size - max);
    const buf = Buffer.alloc(st.size - start);
    const fd = openSync(file, 'r');
    try {
      const n = readSync(fd, buf, 0, buf.length, start);
      return { text: buf.subarray(0, n).toString('utf8'), partialStart: start > 0 };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

type Fork = (file: string, args: readonly string[], o: ForkOptions) => ChildProcess;

export interface UpdaterDeps {
  appRoot: string;
  launcherHome: string;
  fork?: Fork;
  env?: Readonly<Record<string, string | undefined>>;
  /** Decision 14 for a commit of main: a throw means "unknown". */
  checksPassed(sha: string): Promise<boolean>;
  /** The workers mid-turn now (names). */
  midTurn(): string[];
  /** This office's owner rule for the click, now: null, or the refusal. */
  owner(click: UpdateClick): Refusal | null;
  /** Hand the state to the feed. */
  publish(u: ObservedUpdate): void;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** Timers: run `fn` after `ms`, or every `ms`; each returns its cancel. */
  after?(ms: number, fn: () => void): () => void;
  every?(ms: number, fn: () => void): () => void;
  log?(line: string): void;
}

export function appUpdater(d: UpdaterDeps): AppUpdates {
  const fork = d.fork ?? nodeFork;
  const env = d.env ?? process.env;
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()));
  const after = d.after ?? ((ms: number, fn: () => void) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
  const every = d.every ?? ((ms: number, fn: () => void) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t); });
  const log = d.log ?? ((line: string) => console.log(`  icathos update: ${line}`));

  let state: ObservedUpdate = { current: null, state: 'idle', offer: null, notOffered: null, sha: null, message: null, waitingOn: [], checkedAt: null };
  let job: Promise<void> = Promise.resolve();
  let stopped = false;
  const cancels: (() => void)[] = [];
  /** Restarting's look at the launcher's record: its cancel while it runs. */
  let unwatch: (() => void) | null = null;
  const stopWatch = () => {
    unwatch?.();
    unwatch = null;
  };
  const set = (patch: Partial<ObservedUpdate>) => {
    state = { ...state, ...patch };
    if (state.state !== 'restarting') stopWatch();
    d.publish(state);
  };
  /** While Restarting into `sha` (asked at `since`): the launcher's refused or failed restart ends it as failed. */
  const watchRestart = (sha: string, since: number) => {
    stopWatch();
    const file = path.join(d.launcherHome, RECORD_FILE);
    const seen = { sig: null as string | null };
    unwatch = every(RESTART_POLL_MS, () => {
      if (stopped || state.state !== 'restarting' || state.sha !== sha) return stopWatch();
      const tail = readRecordTail(file, seen);
      const o = tail && restartOutcomeOf(tail.text, sha, since, tail.partialStart);
      if (!o || o.result === 'ok') return; // ok: the app is closing
      set({ state: 'failed', waitingOn: [], message: restartFailedText(o, sha) });
      log(`update to ${short(sha)}: the launcher ${o.result} the restart`);
    });
  };
  const busy = () => state.state === 'checking' || state.state === 'preparing' || state.state === 'waiting-idle' || state.state === 'restarting';

  /** One step in a fresh update process; the click (if any) answers its owner re-checks. Never throws. */
  const step = (msg: Record<string, unknown>, timeoutMs: number, click: UpdateClick | null): Promise<StepAnswer> => new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess;
    const fail = (message: string): StepAnswer => ({ ok: false, code: 'failed', message });
    const settle = (a: StepAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(a);
    };
    const timer = setTimeout(() => {
      settle(fail('The update process took too long, so it was stopped. Nothing was switched.'));
      try {
        child?.kill();
      } catch {
        /* gone */
      }
    }, timeoutMs);
    timer.unref?.();
    try {
      child = fork(path.join(d.appRoot, UPDATE_CHILD), [], {
        cwd: d.appRoot, execArgv: ['--import', 'tsx'], env: childEnv(env), stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'json', windowsHide: true,
      });
    } catch {
      return settle(fail("The update process couldn't be started. Nothing was switched."));
    }
    child.on('message', (m: unknown) => {
      if (!isObj(m)) return;
      if (m.t === 'recheck' && Number.isSafeInteger(m.n)) {
        // The owner rule, asked by the process before a change: this office's answer at this moment.
        const refusal = click && !stopped ? d.owner(click) : { status: 403, code: 'not-owner', message: 'No owner click is behind this step.' };
        try {
          child.send({ t: 'recheck', n: m.n, refusal: refusal ? { code: refusal.code, message: refusal.message } : null });
        } catch {
          /* the process has gone; its own re-check fails */
        }
        return;
      }
      if (m.t === 'result') settle(stepAnswerOf(m.result) ?? fail('The update process answered something unreadable. Nothing was switched.'));
    });
    child.on('error', () => settle(fail("The update process couldn't be started. Nothing was switched.")));
    child.on('exit', () => settle(fail('The update process stopped without an answer. Nothing was switched.')));
    try {
      child.send(msg, (err) => {
        if (err) settle(fail("The update process couldn't be given its step. Nothing was switched."));
      });
    } catch {
      settle(fail("The update process couldn't be given its step. Nothing was switched."));
    }
  });

  const check = async (): Promise<void> => {
    if (busy() || stopped) return;
    set({ state: 'checking' });
    const a = await step({ t: 'check', home: d.launcherHome }, STEP_TIMEOUT_MS, null);
    const c = a.check;
    const patch: Partial<ObservedUpdate> = { state: 'idle', checkedAt: now() };
    if (!c || c.kind === 'error') {
      // The process's words (git's own error, which can name a local path) go to the local log, never the feed.
      log(`check failed: ${c?.message || a.message || 'no answer'}`);
      Object.assign(patch, { offer: null, notOffered: { reason: 'error', message: "Main couldn't be checked (offline, or the update cache isn't usable). The details are in the office's log." } });
    } else {
      patch.current = c.current;
      if (c.kind === 'up-to-date') Object.assign(patch, { offer: null, notOffered: null });
      else if (c.kind === 'not-offered') {
        // The office's own text for each reason, from the commit alone: nothing the process wrote.
        const message = c.reason === 'rolled-back'
          ? `${short(c.tip)} didn't start last time; it's offered again once main moves.`
          : c.reason === 'checks-unknown' ? `Couldn't confirm that main's checks passed on ${short(c.tip)}.` : `Main's checks haven't all passed on ${short(c.tip)}.`;
        Object.assign(patch, { offer: null, notOffered: { reason: c.reason, message } });
      }
      else {
        let passed: boolean | null;
        try {
          passed = (await d.checksPassed(c.tip)) === true;
        } catch {
          passed = null;
        }
        if (passed) Object.assign(patch, { offer: { sha: c.tip, commits: c.commits.slice(0, 30), more: c.more || c.commits.length > 30 }, notOffered: null });
        else Object.assign(patch, {
          offer: null,
          notOffered: passed === null
            ? { reason: 'checks-unknown', message: `Couldn't confirm that main's checks passed on ${short(c.tip)}.` }
            : { reason: 'checks-not-passed', message: `Main's checks haven't all passed on ${short(c.tip)}.` },
        });
      }
    }
    if (stopped) return;
    set(patch);
    log(`checked main: ${patch.offer ? `offering ${short((patch.offer as { sha: string }).sha)}` : patch.notOffered ? (patch.notOffered as { reason: string }).reason : 'up to date'}`);
  };

  const flow = async (click: UpdateClick): Promise<void> => {
    const failWith = (message: string) => {
      set({ state: 'failed', message, waitingOn: [] });
      log(`update to ${short(click.sha)}: failed`);
    };
    /** A step that didn't succeed: the office's fixed text on the feed; the process's full answer in the local log. */
    const stepFailed = (a: StepAnswer, phase: 'prepare' | 'request') => {
      log(`update to ${short(click.sha)}: ${phase} ${a.code}${a.step ? ` (${a.step})` : ''}: ${a.message}`);
      failWith(publicMessage(a, phase));
    };
    const ownerNo = () => {
      const no = d.owner(click);
      return no ? `${no.message} Nothing restarts.` : null;
    };
    let passed = false;
    try {
      passed = (await d.checksPassed(click.sha)) === true;
    } catch {
      passed = false;
    }
    if (stopped) return;
    if (!passed) return failWith(`Main's checks haven't all passed on ${short(click.sha)} (or couldn't be read), so it isn't installed.`);
    let no = ownerNo();
    if (no) return failWith(no);
    const prepared = await step({ t: 'prepare', home: d.launcherHome, sha: click.sha, by: click.by.name }, PREPARE_TIMEOUT_MS, click);
    if (stopped) return;
    if (!prepared.ok) return stepFailed(prepared, 'prepare');
    if (click.when === 'idle') {
      for (;;) {
        no = ownerNo();
        if (no) return failWith(no);
        const names = d.midTurn();
        if (!names.length) break;
        set({ state: 'waiting-idle', waitingOn: names, message: `${short(click.sha)} is built and tested. Waiting until no worker is mid-turn: ${names.join(', ')}.` });
        await sleep(IDLE_POLL_MS);
        if (stopped) return;
      }
    }
    no = ownerNo();
    if (no) return failWith(no);
    const askedAt = now();
    const asked = await step({ t: 'request', home: d.launcherHome, sha: click.sha, by: click.by.name }, STEP_TIMEOUT_MS, click);
    if (stopped) return;
    if (!asked.ok) return stepFailed(asked, 'request');
    set({ state: 'restarting', waitingOn: [], message: `${short(click.sha)} is ready. The Icathos launcher closes the app and opens the new version.` });
    log(`update to ${short(click.sha)}: restart requested`);
    watchRestart(click.sha, askedAt);
  };

  return {
    status: () => structuredClone(state),
    run(click) {
      if (!SHA.test(click.sha)) return { ok: false, code: 'refused', message: 'An update names a full commit SHA. Nothing was started.' };
      if (busy()) return { ok: false, code: 'busy', message: `An update is already under way (${state.state}). Nothing new was started.` };
      if (!state.offer || state.offer.sha !== click.sha) {
        return { ok: false, code: 'refused', message: state.offer ? `Only the offered version, ${short(state.offer.sha)}, can be installed now. Nothing was started.` : "No version is offered now (main is up to date, or its checks haven't passed). Nothing was started." };
      }
      const no = d.owner(click);
      if (no) return { ok: false, code: no.code, message: no.message };
      set({ state: 'preparing', sha: click.sha, waitingOn: [], message: `Building and testing ${short(click.sha)} while Icathos keeps running. Then it restarts ${click.when === 'idle' ? 'when no worker is mid-turn' : 'at once'}.` });
      log(`update to ${short(click.sha)} (${click.when}): accepted`);
      job = flow(click).catch(() => {
        set({ state: 'failed', waitingOn: [], message: 'The update stopped unexpectedly. Nothing was switched.' });
      });
      return { ok: true, code: 'accepted', message: state.message ?? '' };
    },
    check,
    start() {
      cancels.push(after(CHECK_FIRST_MS, () => void check()), every(CHECK_EVERY_MS, () => void check()));
    },
    stop() {
      stopped = true;
      stopWatch();
      for (const c of cancels.splice(0)) c();
    },
    settled: () => job,
  };
}
