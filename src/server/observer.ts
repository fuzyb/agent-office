// A read-only feed of the office for Icathos: worker states, the queue's task links and the plan
// limits, with its own epoch and sequence numbers so a reconnecting reader can resume.
//
// It only watches. It never wakes a worker, never marks a floor arrived, never joins anyone to a
// floor and never takes a command. It keeps a whitelisted projection of each worker and task:
// no prompt, terminal output, worktree path, session id, task summary, usage, cost, token or
// credential is ever stored or sent (see `projectWorker` and `projectTask`).
//
// Stage 3 additions (owner decisions A, E and F, fuzyb/ai-operations-hq#26 7331868919), all still
// whitelisted: a queue task's title; a worker's task name and PR number; the floors' names and
// repositories; each floor's pull requests (number, title, state, draft, checks, branch, update
// time: never the body, author or labels); a worker's last reply from its own transcript
// (`workers.icathos.lastSaid`, cleaned of secrets) and its handoff's definition-of-done counts
// (`workers.icathos.checklist`). The two last are read only while someone watches, from the floor's own
// worker manager; nothing here reads a file.
//
// Stage 3 wiring: each worker's paused flag (workers/pause.ts, a yes or no only), and each floor's
// meeting room as Icathos's stand-ups: the current meeting's id, title, pattern, status, rounds,
// times and seats (worker id, name, part), from the room's own broadcast and, on sync, its state.
// Never the meeting's prompt, notes, output, preview, worktree, tokens, cost, review or caller.
//
// Stage 4, S4-M5 (the shape Sky approved, icathos/docs/stage4-m5-shape.md; fuzyb/ai-operations-hq#26
// 7338967549): each floor's QA list, one `ObservedQaPr` per open pull request the QA service assessed, from
// its own `qa.state` broadcast and, on sync, its state. Only the head, the state, the reviews that count at
// that head (a worker's name, or "A person (recorded in the office)"), whether changes were asked, the check
// counts, the risk categories, the owner-only reasons (worked out here from the file list the office already
// holds, with its own isGovernance and financialReasons) and the update time. Never the reasons text, a
// review's summary, reference, id or `by`, a review that doesn't count, the assignment, the authors, the
// policy, check names or links, the URL, body or author, the file list itself, a diff, or the merge store.
//
// Office types only: no import from icathos/ (tsconfig.server.json's rootDir is src).

import { randomBytes } from 'node:crypto';
import { financialReasons } from '../shared/financial.js';
import { isGovernance } from '../shared/merge.js';
import { FILES_SEEN_MAX } from '../shared/qa.js';
import type { GhPull, Meeting, PlanLimits, PlanWindow, PrAssessment, QaState, QueueTask, RiskCategory, ServerMsg, WorkerInfo } from '../shared/protocol.js';

export type ObserverProvider = 'claude' | 'codex';

/** A worker's last reply, as the observer may send it (already cleaned; see workers/last-message.ts). */
export interface ObservedSaid {
  text: string;
  at: number;
}

/** Definition-of-done items ticked out of the total, in the worker's own handoff. */
export interface ObservedChecklist {
  done: number;
  total: number;
}

/** What Icathos may know about a worker. Nothing else is ever stored. */
export interface ObservedWorker {
  id: string;
  floor: string;
  name: string;
  role: string | null;
  provider: string | null;
  status: WorkerInfo['status'];
  waitingSince: number | null;
  workingSince: number | null;
  exitCode: number | null;
  createdAt: number;
  /** The few words the office's namer gave its task (never the summary, prompt or activity). */
  taskName: string | null;
  /** Its pull request's number (the floor says which repository). */
  pr: number | null;
  lastSaid: ObservedSaid | null;
  checklist: ObservedChecklist | null;
  /** Paused by a person (workers/pause.ts): it takes no new turn. Never who paused it or when. */
  paused: boolean;
}

/** One seat at a meeting: its worker (when known) and its part. */
export interface ObservedSeat {
  workerId: string | null;
  name: string | null;
  part: string;
}

/**
 * The meeting in a floor's meeting room (a gathering a person called), for Icathos's stand-ups. Never its
 * prompt, notes, output file, preview, worktree, tokens, cost, review or who called it.
 */
export interface ObservedMeeting {
  floor: string;
  id: string;
  title: string;
  pattern: string;
  status: 'running' | 'done' | 'stopped';
  seats: ObservedSeat[];
  round: number;
  rounds: number;
  startedAt: number;
  finishedAt: number | null;
}

/** A queue task's link to a worker, and its title. No prompt or branch. */
export interface ObservedTask {
  id: string;
  floor: string;
  status: QueueTask['status'];
  workerId: string | null;
  title: string | null;
  pr: number | null;
}

/** A floor: a project (an Icathos district). Never its folder or branch. */
export interface ObservedFloor {
  id: string;
  name: string;
  repo: string | null;
}

/** A pull request on a floor's board. Never its body, author or labels. */
export interface ObservedPull {
  floor: string;
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  checks: GhPull['checks'];
  headRefName: string;
  updatedAt: string;
}

/** A review that counts at the pull request's head: who (a worker's name, or a person, unnamed), its agent and when. */
export interface ObservedQaReview {
  reviewer: string;
  provider: ObserverProvider | null;
  at: number;
}

/** Where an open pull request stands in the floor's QA (S4-M5). Nothing else of the QA service is ever stored. */
export interface ObservedQaPr {
  floor: string;
  number: number;
  /** The head commit everything below is about. */
  sha: string;
  state: QaState;
  reviewsNeeded: number;
  /** Only the reviews that count at this head. */
  reviews: ObservedQaReview[];
  changesAsked: boolean;
  /** Counts only: never check names or links. `exact`: counted on this exact commit, asked of GitHub by its SHA. */
  checks: { passed: number; failed: number; pending: number; missing: number; exact: boolean };
  risk: RiskCategory[];
  /** Why only the owner may merge it, in plain words. */
  ownerOnly: string[];
  updatedAt: string;
}

export interface ObservedLimits {
  windows: PlanWindow[];
  /** When they were read (ms); 0 before the first read. */
  at: number;
}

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

export interface ObserverSnapshot {
  epoch: string;
  seq: number;
  workers: ObservedWorker[];
  tasks: ObservedTask[];
  limits: Record<ObserverProvider, ObservedLimits | null>;
  floors: ObservedFloor[];
  pulls: ObservedPull[];
  /** Each floor's current meeting (running, or the last one until the room is cleared). */
  meetings: ObservedMeeting[];
  /** Each floor's QA list: its open pull requests, where each stands. */
  qa: ObservedQaPr[];
  /** Update & Restart; null in an office without the update service. */
  update: ObservedUpdate | null;
}

export type ObserverEvent =
  | { t: 'worker'; worker: ObservedWorker }
  | { t: 'worker.gone'; id: string }
  | { t: 'tasks'; floor: string; tasks: ObservedTask[] }
  | { t: 'limits'; provider: ObserverProvider; limits: ObservedLimits | null }
  | { t: 'floor'; floor: ObservedFloor }
  | { t: 'floor.gone'; id: string }
  | { t: 'pulls'; floor: string; pulls: ObservedPull[] }
  /** A floor's meeting room changed; `meeting: null` when it was cleared. */
  | { t: 'meeting'; floor: string; meeting: ObservedMeeting | null }
  /** A floor's QA list changed (the whole list; empty when it has none). */
  | { t: 'qa'; floor: string; prs: ObservedQaPr[] }
  /** Update & Restart changed (the whole state). */
  | { t: 'update'; update: ObservedUpdate | null };

export interface ObserverEnvelope {
  epoch: string;
  seq: number;
  event: ObserverEvent;
}

/** What the observer may ask a floor's workers for: the list, and the two read-only Icathos reads. */
export interface ObservableWorkers {
  list(): WorkerInfo[];
  /** The two reads (workers/icathos-reads.ts); absent on a floor that has none. */
  icathos?: {
    lastSaid(id: string): ObservedSaid | null;
    checklist(id: string): ObservedChecklist | null;
  };
}

/** What the observer may read of a pull request's facts: its changed-file list and whether it is a fork. */
export interface ObservedExtras {
  files?: string[];
  fork?: boolean;
}

/** A floor as the observer may read it: its name, its worker list and reads, its queue, its meeting room and its QA. */
export interface ObservableFloor {
  id: string;
  def?: { name: string; repo?: string };
  workers: ObservableWorkers;
  queue: { state(): { tasks: QueueTask[] } };
  meetings?: { state(): { current: Meeting | null } };
  /** The QA service's assessments (read only: never assign, attest, reassess or offer). */
  qa?: { state(): { prs: PrAssessment[] } };
  /** The facts the office already holds for each pull request (read only: never its ops). */
  github?: { extras(n: number): ObservedExtras | undefined };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : null);
const prNumber = (pr: unknown): number | null => {
  const n = pr && typeof pr === 'object' ? (pr as { number?: unknown }).number : undefined;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** The whitelist. Shells are not workers Icathos shows, so they are left out entirely. */
export function projectWorker(floor: string, w: WorkerInfo, extra?: { lastSaid: ObservedSaid | null; checklist: ObservedChecklist | null }): ObservedWorker | null {
  if (w.kind !== 'agent') return null;
  return {
    id: String(w.id),
    floor,
    name: text(w.name, 60) ?? '',
    role: text(w.role, 40),
    provider: text(w.provider, 20),
    status: w.status,
    waitingSince: num(w.waitingSince),
    workingSince: num(w.workingSince),
    exitCode: num(w.exitCode),
    createdAt: num(w.createdAt) ?? 0,
    taskName: text(w.task?.name, 80),
    pr: prNumber(w.pr),
    lastSaid: projectSaid(extra?.lastSaid),
    checklist: projectChecklist(extra?.checklist),
    paused: !!w.paused,
  };
}

const MEETING_STATUSES: readonly ObservedMeeting['status'][] = ['running', 'done', 'stopped'];
const MAX_SEATS = 8;

/** The meeting room's current meeting, whitelisted; null when there is none (or it isn't a meeting record). */
export function projectMeeting(floor: string, m: Meeting | null | undefined): ObservedMeeting | null {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id || !MEETING_STATUSES.includes(m.status)) return null;
  const startedAt = num(m.startedAt);
  if (startedAt === null) return null;
  const seats = (Array.isArray(m.seats) ? m.seats : []).slice(0, MAX_SEATS).map((s) => ({
    workerId: typeof s?.workerId === 'string' && s.workerId ? String(s.workerId) : null,
    name: text(s?.workerName, 60),
    part: text(s?.role, 40) ?? '',
  }));
  return {
    floor, id: String(m.id).slice(0, 64), title: text(m.title, 120) ?? '', pattern: text(m.pattern, 20) ?? '', status: m.status, seats,
    round: num(m.round) ?? 0, rounds: num(m.rounds) ?? 0, startedAt, finishedAt: num(m.finishedAt),
  };
}

const QA_STATES: readonly QaState[] = ['awaiting', 'failed', 'needs-review', 'blocked', 'ready'];
const RISKS: readonly RiskCategory[] = ['ci-workflow', 'install', 'dependencies', 'security', 'source', 'tests', 'docs', 'other', 'unknown'];
const SHA = /^[0-9a-f]{40}$/;
const MAX_REVIEWS = 8;
const MAX_REASONS = 12;
const MAX_REASON = 300;
/** The name a person's recorded review shows: its `by` is the connection's own, self-asserted name (Decision 3). */
export const PERSON_REVIEWER = 'A person (recorded in the office)';
const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const some = (list: readonly string[], n = 4) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;

/**
 * Why only the owner may merge a pull request, in plain words, from what the office already holds: its changed-file
 * list and fork flag (`extras`) and its title. The office's own rules, imported: isGovernance, financialReasons.
 */
export function ownerOnlyReasons(a: Pick<PrAssessment, 'title' | 'fork'>, extras: ObservedExtras | undefined): string[] {
  const files = Array.isArray(extras?.files) ? extras.files.filter((f): f is string => typeof f === 'string') : undefined;
  const why: string[] = [];
  if (!files || files.length === 0 || files.length >= FILES_SEEN_MAX) why.push('its file list is incomplete: merge it on GitHub');
  if (a.fork === true || extras?.fork === true) why.push('it comes from a fork: merge it on GitHub');
  const rules = (files ?? []).filter(isGovernance);
  if (rules.length) why.push(`it changes files only the owner merges: ${some(rules)}`);
  why.push(...financialReasons({ files, title: typeof a.title === 'string' ? a.title : undefined }));
  return why.slice(0, MAX_REASONS).map((r) => r.slice(0, MAX_REASON));
}

/** One pull request's QA assessment, whitelisted; null when it isn't a true one (bad number, head or state). */
export function projectQaPr(floor: string, a: PrAssessment, extras: ObservedExtras | undefined): ObservedQaPr | null {
  if (!a || typeof a !== 'object' || !Number.isSafeInteger(a.number) || a.number <= 0) return null;
  if (typeof a.sha !== 'string' || !SHA.test(a.sha) || !QA_STATES.includes(a.state)) return null;
  const need = a.reviewsNeeded;
  if (!Number.isSafeInteger(need) || need < 1 || need > MAX_REVIEWS) return null;
  const evidence = Array.isArray(a.evidence) ? a.evidence : [];
  const reviews: ObservedQaReview[] = [];
  for (const e of evidence) {
    if (!e || e.status !== 'counts' || e.sha !== a.sha || reviews.length >= MAX_REVIEWS) continue;
    const at = num(e.at);
    if (at === null || at <= 0) continue;
    const worker = e.kind === 'worker';
    const provider = worker && (e.reviewerProvider === 'claude' || e.reviewerProvider === 'codex') ? e.reviewerProvider : null;
    reviews.push({ reviewer: worker ? (text(e.reviewerName, 60) ?? 'A worker') : PERSON_REVIEWER, provider, at });
  }
  const c = a.checks;
  return {
    floor, number: a.number, sha: a.sha, state: a.state, reviewsNeeded: need, reviews,
    changesAsked: evidence.some((e) => e?.status === 'not-approval' && e.verdict === 'changes' && e.sha === a.sha),
    checks: { passed: count(c?.passed), failed: count(c?.failed), pending: count(c?.pending), missing: Array.isArray(c?.missing) ? c.missing.length : 0, exact: c?.source === 'commit' },
    risk: [...new Set((Array.isArray(a.risk) ? a.risk : []).filter((r) => RISKS.includes(r)))],
    ownerOnly: ownerOnlyReasons(a, extras),
    updatedAt: text(a.updatedAt, 40) ?? '',
  };
}

export function projectSaid(s: unknown): ObservedSaid | null {
  if (!s || typeof s !== 'object') return null;
  const t = text((s as { text?: unknown }).text, 500);
  const at = num((s as { at?: unknown }).at);
  return t && at !== null ? { text: t, at } : null;
}

export function projectChecklist(c: unknown): ObservedChecklist | null {
  if (!c || typeof c !== 'object') return null;
  const done = num((c as { done?: unknown }).done);
  const total = num((c as { total?: unknown }).total);
  if (done === null || total === null || !Number.isInteger(done) || !Number.isInteger(total) || total <= 0 || done < 0 || done > total) return null;
  return { done, total };
}

export function projectTask(floor: string, t: QueueTask): ObservedTask {
  return {
    id: String(t.id), floor, status: t.status, workerId: t.workerId ? String(t.workerId) : null,
    title: text(t.title, 120), pr: prNumber(t.pr),
  };
}

export function projectFloor(f: ObservableFloor): ObservedFloor {
  return { id: String(f.id), name: text(f.def?.name, 80) ?? String(f.id), repo: text(f.def?.repo, 140) };
}

export function projectPull(floor: string, p: GhPull): ObservedPull | null {
  if (!Number.isSafeInteger(p.number) || p.number <= 0) return null;
  const checks: GhPull['checks'] = p.checks === 'pass' || p.checks === 'fail' || p.checks === 'pending' ? p.checks : 'none';
  return {
    floor, number: p.number, title: text(p.title, 200) ?? '', state: text(p.state, 20) ?? '', isDraft: p.isDraft === true,
    checks, headRefName: text(p.headRefName, 120) ?? '', updatedAt: text(p.updatedAt, 40) ?? '',
  };
}

export function projectLimits(l: PlanLimits | null | undefined): ObservedLimits | null {
  if (!l || !l.at) return null;
  return { windows: l.windows.map((w) => ({ label: w.label, pct: w.pct, ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}) })), at: l.at };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const SHA40 = /^[0-9a-f]{40}$/;
const shaOrNull = (v: unknown) => (typeof v === 'string' && SHA40.test(v) ? v : null);
const bounded = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max) : '');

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
    notOffered: u.notOffered && NOT_OFFERED_REASONS.includes(u.notOffered.reason) ? { reason: u.notOffered.reason, message: bounded(u.notOffered.message, 300) } : null,
    sha: shaOrNull(u.sha),
    message: u.message === null ? null : bounded(u.message, 500),
    waitingOn: u.waitingOn.slice(0, 20).map((n) => bounded(n, 100)).filter(Boolean),
    // A time a Date can hold (at most 8.64e15 ms), as the app's wire parser requires.
    checkedAt: typeof u.checkedAt === 'number' && Number.isSafeInteger(u.checkedAt) && u.checkedAt > 0 && u.checkedAt <= 8.64e15 ? u.checkedAt : null,
  };
}

export class Observer {
  readonly epoch: string;
  private seq = 0;
  private workers = new Map<string, ObservedWorker>();
  private tasks = new Map<string, ObservedTask[]>();
  private floors = new Map<string, ObservedFloor>();
  private pulls = new Map<string, ObservedPull[]>();
  private meetings = new Map<string, ObservedMeeting>();
  private qa = new Map<string, ObservedQaPr[]>();
  /** The floors' pull-request facts, as last handed to `sync` (for the owner-only reasons on a live update). */
  private extras = new Map<string, NonNullable<ObservableFloor['github']>>();
  private limits: Record<ObserverProvider, ObservedLimits | null> = { claude: null, codex: null };
  private update: ObservedUpdate | null = null;
  private log: ObserverEnvelope[] = [];
  private listeners = new Set<(env: ObserverEnvelope) => void>();
  /** The floors' worker reads, as last handed to `sync` (for the reads on a live update). */
  private reads = new Map<string, ObservableWorkers>();

  constructor(private readonly logLimit = 500, epoch?: string) {
    this.epoch = epoch ?? randomBytes(6).toString('hex');
  }

  /** The tap on every floor's messages (office/floors.ts). Picks out only what it observes. */
  see(floor: string, msg: ServerMsg): void {
    if (msg.t === 'worker.update') this.putWorker(floor, msg.worker, this.watching());
    else if (msg.t === 'worker.remove') this.dropWorker(msg.workerId);
    else if (msg.t === 'queue') this.putTasks(floor, msg.state.tasks);
    else if (msg.t === 'gh.pulls') this.putPulls(floor, msg.state.items);
    else if (msg.t === 'meeting') this.putMeeting(floor, msg.state?.current ?? null);
    else if (msg.t === 'qa.state') this.putQa(floor, msg.state?.prs ?? []);
  }

  setLimits(provider: ObserverProvider, limits: PlanLimits | null): void {
    const next = projectLimits(limits);
    if (same(next, this.limits[provider])) return;
    this.limits[provider] = next;
    this.emit({ t: 'limits', provider, limits: next });
  }

  /** Update & Restart's state (icathos-update.ts), projected to exactly the fields the feed carries. */
  setUpdate(update: ObservedUpdate | null): void {
    const next = projectUpdate(update);
    if (same(next, this.update)) return;
    this.update = next;
    this.emit({ t: 'update', update: next });
  }

  /**
   * Reconciles with the floors as they are now, reading only their names, their worker lists and
   * reads, and their queues. Used when a reader connects (and while one stays connected), so
   * workers that have not changed since the office started are known too.
   */
  sync(floors: Iterable<ObservableFloor>): void {
    const present = new Set<string>();
    const floorIds = new Set<string>();
    for (const f of floors) {
      floorIds.add(f.id);
      this.reads.set(f.id, f.workers);
      this.putFloor(projectFloor(f));
      for (const w of f.workers.list()) {
        if (w.kind === 'agent') present.add(String(w.id));
        this.putWorker(f.id, w, true);
      }
      this.putTasks(f.id, f.queue.state().tasks);
      this.putMeeting(f.id, f.meetings?.state().current ?? null);
      if (f.github) this.extras.set(f.id, f.github);
      this.putQa(f.id, f.qa?.state().prs ?? []);
    }
    for (const id of [...this.workers.keys()]) if (!present.has(id)) this.dropWorker(id);
    for (const id of [...this.tasks.keys()]) if (!floorIds.has(id)) this.putTasks(id, []);
    for (const id of [...this.pulls.keys()]) if (!floorIds.has(id)) this.putPulls(id, []);
    for (const id of [...this.meetings.keys()]) if (!floorIds.has(id)) this.putMeeting(id, null);
    for (const id of [...this.qa.keys()]) if (!floorIds.has(id)) this.putQa(id, []);
    for (const id of [...this.floors.keys()]) {
      if (floorIds.has(id)) continue;
      this.floors.delete(id);
      this.reads.delete(id);
      this.extras.delete(id);
      this.emit({ t: 'floor.gone', id });
    }
  }

  snapshot(): ObserverSnapshot {
    return structuredClone({
      epoch: this.epoch,
      seq: this.seq,
      workers: [...this.workers.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
      tasks: [...this.tasks.values()].flat(),
      limits: this.limits,
      floors: [...this.floors.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
      pulls: [...this.pulls.values()].flat(),
      meetings: [...this.meetings.values()].sort((a, b) => (a.floor < b.floor ? -1 : 1)),
      qa: [...this.qa.values()].flat(),
      update: this.update,
    });
  }

  /** Events after `seq` in `epoch` (possibly none), or null when a snapshot is needed instead. */
  since(epoch: string, seq: number): ObserverEnvelope[] | null {
    if (epoch !== this.epoch || seq > this.seq || seq < 0) return null;
    if (seq === this.seq) return [];
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null;
    return structuredClone(this.log.filter((e) => e.seq > seq));
  }

  subscribe(fn: (env: ObserverEnvelope) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Whether any reader is connected (the limit readers poll only then). */
  watching(): boolean {
    return this.listeners.size > 0;
  }

  /**
   * `read`: ask the floor's workers for the last reply and the checklist now (on sync, or while
   * someone watches). Otherwise the last ones known are kept, so nothing changes by not reading.
   */
  private putWorker(floor: string, w: WorkerInfo, read: boolean): void {
    if (w.kind !== 'agent') return;
    const id = String(w.id);
    const prev = this.workers.get(id);
    const reads = read ? this.reads.get(floor)?.icathos : undefined;
    const extra = reads
      ? { lastSaid: reads.lastSaid(id) ?? null, checklist: reads.checklist(id) ?? null }
      : { lastSaid: prev?.lastSaid ?? null, checklist: prev?.checklist ?? null };
    const next = projectWorker(floor, w, extra);
    if (!next) return;
    if (same(next, prev)) return;
    this.workers.set(next.id, next);
    this.emit({ t: 'worker', worker: next });
  }

  private dropWorker(id: string): void {
    if (!this.workers.delete(String(id))) return;
    this.emit({ t: 'worker.gone', id: String(id) });
  }

  private putTasks(floor: string, tasks: QueueTask[]): void {
    const next = tasks.map((t) => projectTask(floor, t));
    if (same(next, this.tasks.get(floor) ?? [])) return;
    if (next.length) this.tasks.set(floor, next);
    else this.tasks.delete(floor);
    this.emit({ t: 'tasks', floor, tasks: next });
  }

  private putFloor(next: ObservedFloor): void {
    if (same(next, this.floors.get(next.id))) return;
    this.floors.set(next.id, next);
    this.emit({ t: 'floor', floor: next });
  }

  private putPulls(floor: string, items: GhPull[]): void {
    const next = (Array.isArray(items) ? items : []).map((p) => projectPull(floor, p)).filter((p): p is ObservedPull => !!p);
    if (same(next, this.pulls.get(floor) ?? [])) return;
    if (next.length) this.pulls.set(floor, next);
    else this.pulls.delete(floor);
    this.emit({ t: 'pulls', floor, pulls: next });
  }

  /** A floor's meeting room: its current meeting (or its last one, until the room is cleared), else none. */
  private putMeeting(floor: string, m: Meeting | null): void {
    const next = projectMeeting(floor, m);
    if (same(next, this.meetings.get(floor) ?? null)) return;
    if (next) this.meetings.set(floor, next);
    else this.meetings.delete(floor);
    this.emit({ t: 'meeting', floor, meeting: next });
  }

  /** A floor's QA list: each open pull request the QA service assessed, whitelisted, by number. */
  private putQa(floor: string, prs: PrAssessment[]): void {
    const gh = this.extras.get(floor);
    const next = (Array.isArray(prs) ? prs : [])
      .map((a) => projectQaPr(floor, a, gh?.extras(a?.number)))
      .filter((p): p is ObservedQaPr => !!p)
      .sort((a, b) => a.number - b.number);
    if (same(next, this.qa.get(floor) ?? [])) return;
    if (next.length) this.qa.set(floor, next);
    else this.qa.delete(floor);
    this.emit({ t: 'qa', floor, prs: next });
  }

  private emit(event: ObserverEvent): void {
    const env: ObserverEnvelope = { epoch: this.epoch, seq: ++this.seq, event: structuredClone(event) };
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(structuredClone(env));
  }
}
