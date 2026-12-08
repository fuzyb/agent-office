// Agent Office's read-only observer feed (GET /api/observer, src/server/observer.ts) as the Icathos
// adapters accept it: its wire shapes, their validation, and the epoch/seq cursor. Shared by the v1
// LiveAdapter and the LiveTrackAdapter, which read the same frames for different streams.
//
// Every frame is validated; anything malformed is refused whole. Fields and lists added after
// Stage 2 are optional, so an older observer still works and what it does not send stays unknown.
// Imports only (type-only) src/shared, like the rest of the server.

import type { Provider } from '../api/model.js';
import type { WorkerStatus } from '../../src/shared/protocol/workers.js';

export interface ObsWorker {
  id: string; floor: string; name: string; role: string | null; provider: string | null; status: WorkerStatus;
  waitingSince: number | null; workingSince: number | null; exitCode: number | null; createdAt: number;
  // Stage 3 (absent from an older observer: unknown)
  taskName?: string | null;
  pr?: number | null;
  lastSaid?: { text: string; at: number } | null;
  checklist?: { done: number; total: number } | null;
  /** The owner's hold on new turns (workers/pause.ts), a yes or no only. */
  paused?: boolean;
}
export interface ObsTask {
  id: string; floor: string; status: 'queued' | 'running' | 'done'; workerId: string | null;
  // Stage 3 (absent from an older observer)
  title?: string | null;
  pr?: number | null;
}
export interface ObsFloor { id: string; name: string; repo: string | null }
/** Only what the adapters read of a pull request; the observer's other fields are not needed here. */
export interface ObsPull { floor: string; number: number; checks: 'pass' | 'fail' | 'pending' | 'none'; title?: string }
export type ObsQaState = 'awaiting' | 'failed' | 'needs-review' | 'blocked' | 'ready';
export type ObsRisk = 'ci-workflow' | 'install' | 'dependencies' | 'security' | 'source' | 'tests' | 'docs' | 'other' | 'unknown';
/** One open pull request in a floor's QA (S4-M5), in the observer's whitelisted fields. */
export interface ObsQaPr {
  floor: string; number: number; sha: string; state: ObsQaState; reviewsNeeded: number;
  reviews: { reviewer: string; provider: Provider | null; at: number }[];
  changesAsked: boolean;
  checks: { passed: number; failed: number; pending: number; missing: number; exact: boolean };
  risk: ObsRisk[]; ownerOnly: string[]; updatedAt: string;
}
export interface ObsLimits { windows: { label: string; pct: number; resetsAt?: number }[]; at: number }
/** A floor's meeting room: its current (or last) meeting, in the observer's whitelisted fields. */
export interface ObsMeeting {
  floor: string; id: string; title: string; pattern: string; status: 'running' | 'done' | 'stopped';
  seats: { workerId: string | null; name: string | null; part: string }[];
  round: number; rounds: number; startedAt: number; finishedAt: number | null;
}
/** Update & Restart (the one-click launcher's L6, src/server/icathos-update.ts), in the observer's whitelisted fields. */
export type ObsUpdateState = 'idle' | 'checking' | 'preparing' | 'waiting-idle' | 'restarting' | 'failed';
export interface ObsUpdate {
  current: string | null;
  state: ObsUpdateState;
  offer: { sha: string; commits: { sha: string; title: string }[]; more: boolean } | null;
  notOffered: { reason: 'checks-not-passed' | 'checks-unknown' | 'rolled-back' | 'error'; message: string } | null;
  sha: string | null;
  message: string | null;
  waitingOn: string[];
  checkedAt: number | null;
}
export type ObsEvent =
  | { t: 'worker'; worker: ObsWorker }
  | { t: 'worker.gone'; id: string }
  | { t: 'tasks'; floor: string; tasks: ObsTask[] }
  | { t: 'limits'; provider: Provider; limits: ObsLimits | null }
  | { t: 'floor'; floor: ObsFloor }
  | { t: 'floor.gone'; id: string }
  | { t: 'pulls'; floor: string; pulls: ObsPull[] }
  | { t: 'meeting'; floor: string; meeting: ObsMeeting | null }
  | { t: 'qa'; floor: string; prs: ObsQaPr[] }
  | { t: 'update'; update: ObsUpdate | null };
export interface ObsEnvelope { epoch: string; seq: number; event: ObsEvent }
export interface ObsSnapshot {
  epoch: string; seq: number; workers: ObsWorker[]; tasks: ObsTask[]; limits: Record<Provider, ObsLimits | null>;
  floors: ObsFloor[]; pulls: ObsPull[]; meetings: ObsMeeting[];
  /** `null`: an older observer without the QA list (approvals not in the feed). */
  qa: ObsQaPr[] | null;
  /** `null`: no update service in this office (not started by the launcher), or an older observer. */
  update: ObsUpdate | null;
}

const STATUSES: readonly string[] = ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'];
/** The observer's own caps (src/server/observer.ts): anything over them is not its frame. */
const MAX_SEATS = 8;
const MAX_REVIEWS = 8;
const MAX_REASONS = 12;
const QA_STATES: readonly string[] = ['awaiting', 'failed', 'needs-review', 'blocked', 'ready'];
const RISKS: readonly string[] = ['ci-workflow', 'install', 'dependencies', 'security', 'source', 'tests', 'docs', 'other', 'unknown'];
/** The latest time a JavaScript Date can hold: past it, `toISOString()` throws (a time is checked before it is converted). */
const MAX_DATE_MS = 8.64e15;
const isMsTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= MAX_DATE_MS;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v: unknown, max = 200): v is string | null => v === null || (typeof v === 'string' && v.length <= max);
const optNum = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const optCount = (v: unknown): v is number | null => v === null || isCount(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
/** A Stage 3 field: absent (an older observer) or valid. */
const optional = (v: unknown, ok: (x: unknown) => boolean): boolean => v === undefined || ok(v);

function asSaid(v: unknown): boolean {
  return v === null || (isObj(v) && typeof v.text === 'string' && v.text.length > 0 && v.text.length <= 500 && isNum(v.at));
}
function asChecklist(v: unknown): boolean {
  return v === null || (isObj(v) && isCount(v.done) && isCount(v.total) && v.total > 0 && v.done <= v.total);
}

function asWorker(v: unknown): ObsWorker | null {
  if (!isObj(v) || !isStr(v.id) || !isStr(v.floor) || typeof v.name !== 'string' || !optStr(v.role) || !optStr(v.provider)) return null;
  if (typeof v.status !== 'string' || !STATUSES.includes(v.status)) return null;
  if (!optNum(v.waitingSince) || !optNum(v.workingSince) || !optNum(v.exitCode) || !isNum(v.createdAt)) return null;
  if (!optional(v.taskName, optStr) || !optional(v.pr, optCount) || !optional(v.lastSaid, asSaid) || !optional(v.checklist, asChecklist)) return null;
  if (!optional(v.paused, isBool)) return null;
  return v as unknown as ObsWorker;
}
function asTask(v: unknown): ObsTask | null {
  if (!isObj(v) || !isStr(v.id) || !isStr(v.floor) || !(v.status === 'queued' || v.status === 'running' || v.status === 'done')) return null;
  if (!optional(v.title, optStr) || !optional(v.pr, optCount)) return null;
  return v.workerId === null || isStr(v.workerId) ? (v as unknown as ObsTask) : null;
}
function asFloor(v: unknown): ObsFloor | null {
  return isObj(v) && isStr(v.id) && typeof v.name === 'string' && v.name.length <= 200 && optStr(v.repo) ? (v as unknown as ObsFloor) : null;
}
function asPull(v: unknown): ObsPull | null {
  if (!isObj(v) || !isStr(v.floor) || !isCount(v.number) || v.number === 0) return null;
  const c = v.checks;
  if (!optional(v.title, (t) => typeof t === 'string' && t.length <= 200)) return null;
  return c === 'pass' || c === 'fail' || c === 'pending' || c === 'none' ? (v as unknown as ObsPull) : null;
}
function asQaReview(v: unknown): boolean {
  return isObj(v) && isStr(v.reviewer, 60) && (v.provider === null || v.provider === 'claude' || v.provider === 'codex') && isMsTime(v.at);
}
function asQaPr(v: unknown): ObsQaPr | null {
  if (!isObj(v) || !isStr(v.floor) || !isCount(v.number) || v.number === 0) return null;
  if (typeof v.sha !== 'string' || !/^[0-9a-f]{40}$/.test(v.sha) || typeof v.state !== 'string' || !QA_STATES.includes(v.state)) return null;
  if (!Number.isSafeInteger(v.reviewsNeeded) || (v.reviewsNeeded as number) < 1 || (v.reviewsNeeded as number) > MAX_REVIEWS) return null;
  if (!Array.isArray(v.reviews) || v.reviews.length > MAX_REVIEWS || !v.reviews.every(asQaReview) || !isBool(v.changesAsked)) return null;
  const k = v.checks;
  if (!isObj(k) || ![k.passed, k.failed, k.pending, k.missing].every(isCount) || !isBool(k.exact)) return null;
  if (!Array.isArray(v.risk) || !v.risk.every((r) => typeof r === 'string' && RISKS.includes(r))) return null;
  if (!Array.isArray(v.ownerOnly) || v.ownerOnly.length > MAX_REASONS || !v.ownerOnly.every((r) => isStr(r, 300))) return null;
  return typeof v.updatedAt === 'string' && v.updatedAt.length <= 40 ? (v as unknown as ObsQaPr) : null;
}
function asSeat(v: unknown): ObsMeeting['seats'][number] | null {
  if (!isObj(v) || !(v.workerId === null || isStr(v.workerId)) || !optStr(v.name, 60)) return null;
  return typeof v.part === 'string' && v.part.length <= 40 ? (v as unknown as ObsMeeting['seats'][number]) : null;
}
function asMeeting(v: unknown): ObsMeeting | null {
  if (!isObj(v) || !isStr(v.floor) || !isStr(v.id, 64) || typeof v.title !== 'string' || v.title.length > 120) return null;
  if (typeof v.pattern !== 'string' || v.pattern.length > 20) return null;
  if (!(v.status === 'running' || v.status === 'done' || v.status === 'stopped')) return null;
  if (!isCount(v.round) || !isCount(v.rounds) || !isNum(v.startedAt) || !optNum(v.finishedAt)) return null;
  if (!Array.isArray(v.seats) || v.seats.length > MAX_SEATS || !v.seats.every((s) => asSeat(s))) return null;
  return v as unknown as ObsMeeting;
}
function listOf<T>(v: unknown, one: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.map(one);
  return out.every(Boolean) ? (out as T[]) : null;
}
function asLimits(v: unknown): ObsLimits | null | undefined {
  if (v === null) return null;
  if (!isObj(v) || !isNum(v.at) || !Array.isArray(v.windows)) return undefined;
  const ok = v.windows.every((w) => isObj(w) && typeof w.label === 'string' && isNum(w.pct) && (w.resetsAt === undefined || isNum(w.resetsAt)));
  return ok ? (v as unknown as ObsLimits) : undefined;
}
function asEvent(v: unknown): ObsEvent | null {
  if (!isObj(v)) return null;
  if (v.t === 'worker') { const w = asWorker(v.worker); return w ? { t: 'worker', worker: w } : null; }
  if (v.t === 'worker.gone') return isStr(v.id) ? { t: 'worker.gone', id: v.id } : null;
  if (v.t === 'tasks') {
    const tasks = listOf(v.tasks, asTask);
    return isStr(v.floor) && tasks ? { t: 'tasks', floor: v.floor, tasks } : null;
  }
  if (v.t === 'limits' && (v.provider === 'claude' || v.provider === 'codex')) {
    const l = asLimits(v.limits);
    return l === undefined ? null : { t: 'limits', provider: v.provider, limits: l };
  }
  if (v.t === 'floor') { const f = asFloor(v.floor); return f ? { t: 'floor', floor: f } : null; }
  if (v.t === 'floor.gone') return isStr(v.id) ? { t: 'floor.gone', id: v.id } : null;
  if (v.t === 'pulls') {
    const pulls = listOf(v.pulls, asPull);
    return isStr(v.floor) && pulls ? { t: 'pulls', floor: v.floor, pulls } : null;
  }
  if (v.t === 'meeting' && isStr(v.floor)) {
    if (v.meeting === null) return { t: 'meeting', floor: v.floor, meeting: null };
    const m = asMeeting(v.meeting);
    return m && m.floor === v.floor ? { t: 'meeting', floor: v.floor, meeting: m } : null;
  }
  if (v.t === 'qa' && isStr(v.floor)) {
    const prs = listOf(v.prs, asQaPr);
    return prs && prs.every((p) => p.floor === v.floor) ? { t: 'qa', floor: v.floor, prs } : null;
  }
  if (v.t === 'update' && Object.keys(v).length === 2 && Object.hasOwn(v, 'update')) {
    const u = asUpdate(v.update);
    return u === undefined ? null : { t: 'update', update: u };
  }
  // Any other event type, known or not, is not this feed's: the frame is refused whole.
  return null;
}

// Update & Restart: the observer's own caps (src/server/observer.ts projectUpdate). Anything over them is refused.
const UPDATE_STATES: readonly string[] = ['idle', 'checking', 'preparing', 'waiting-idle', 'restarting', 'failed'];
const NOT_OFFERED: readonly string[] = ['checks-not-passed', 'checks-unknown', 'rolled-back', 'error'];
const MAX_COMMITS = 30;
const MAX_WAITING = 20;
const SHA = /^[0-9a-f]{40}$/;
const isSha = (v: unknown): v is string => typeof v === 'string' && SHA.test(v);
const optSha = (v: unknown): v is string | null => v === null || isSha(v);
const UPDATE_KEYS = ['current', 'state', 'offer', 'notOffered', 'sha', 'message', 'waitingOn', 'checkedAt'];
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/** Update & Restart's state: exactly its fields, each in its bounds; null as itself; undefined when it isn't one. */
export function asUpdate(v: unknown): ObsUpdate | null | undefined {
  if (v === null) return null;
  if (!isObj(v) || !exactKeys(v, UPDATE_KEYS)) return undefined;
  if (!optSha(v.current) || typeof v.state !== 'string' || !UPDATE_STATES.includes(v.state) || !optSha(v.sha)) return undefined;
  if (!optStr(v.message, 500) || !(v.checkedAt === null || isMsTime(v.checkedAt))) return undefined;
  if (!Array.isArray(v.waitingOn) || v.waitingOn.length > MAX_WAITING || !v.waitingOn.every((n) => isStr(n, 100))) return undefined;
  let offer: ObsUpdate['offer'] = null;
  if (v.offer !== null) {
    const o = v.offer;
    if (!isObj(o) || !exactKeys(o, ['sha', 'commits', 'more']) || !isSha(o.sha) || !isBool(o.more) || !Array.isArray(o.commits) || o.commits.length > MAX_COMMITS) return undefined;
    const commits: { sha: string; title: string }[] = [];
    for (const c of o.commits) {
      if (!isObj(c) || !exactKeys(c, ['sha', 'title']) || !isSha(c.sha) || typeof c.title !== 'string' || c.title.length > 200) return undefined;
      commits.push({ sha: c.sha, title: c.title });
    }
    offer = { sha: o.sha, commits, more: o.more };
  }
  let notOffered: ObsUpdate['notOffered'] = null;
  if (v.notOffered !== null) {
    const n = v.notOffered;
    if (!isObj(n) || !exactKeys(n, ['reason', 'message']) || typeof n.reason !== 'string' || !NOT_OFFERED.includes(n.reason) || typeof n.message !== 'string' || n.message.length > 300) return undefined;
    notOffered = { reason: n.reason as NonNullable<ObsUpdate['notOffered']>['reason'], message: n.message };
  }
  return {
    current: v.current, state: v.state as ObsUpdateState, offer, notOffered, sha: v.sha, message: v.message,
    waitingOn: [...(v.waitingOn as string[])], checkedAt: v.checkedAt as number | null,
  };
}
function asEnvelope(v: unknown): ObsEnvelope | null {
  if (!isObj(v) || !isStr(v.epoch, 64) || !Number.isSafeInteger(v.seq)) return null;
  const event = asEvent(v.event);
  return event ? { epoch: v.epoch, seq: v.seq as number, event } : null;
}
function asSnapshot(v: unknown): ObsSnapshot | null {
  if (!isObj(v) || !isStr(v.epoch, 64) || !Number.isSafeInteger(v.seq) || !Array.isArray(v.workers) || !Array.isArray(v.tasks) || !isObj(v.limits)) return null;
  const workers = listOf(v.workers, asWorker);
  const tasks = listOf(v.tasks, asTask);
  const claude = asLimits(v.limits.claude ?? null);
  const codex = asLimits(v.limits.codex ?? null);
  // Stage 3 lists: absent from an older observer (none known), else every entry valid.
  const floors = v.floors === undefined ? [] : listOf(v.floors, asFloor);
  const pulls = v.pulls === undefined ? [] : listOf(v.pulls, asPull);
  const meetings = v.meetings === undefined ? [] : listOf(v.meetings, asMeeting);
  // Stage 4 (S4-M5): absent from an older observer, which is not "no approvals" but "not in the feed".
  const qa = v.qa === undefined ? null : listOf(v.qa, asQaPr);
  // L6: absent from an older observer, which is "no update service", like an office not started by the launcher.
  const update = v.update === undefined ? null : asUpdate(v.update);
  if (!workers || !tasks || claude === undefined || codex === undefined || !floors || !pulls || !meetings || (v.qa !== undefined && !qa) || update === undefined) return null;
  return { epoch: v.epoch, seq: v.seq as number, workers, tasks, limits: { claude, codex }, floors, pulls, meetings, qa, update };
}

export type IngestResult = 'ok' | 'resync' | 'invalid';

/** What an adapter does with the observer's frames once they are validated and in order. */
export interface ObserverSink {
  /** A fresh observer snapshot: replace everything. */
  rebuild(s: ObsSnapshot): void;
  /** The next observer event, in order. */
  apply(e: ObsEvent): void;
}

/**
 * Where an adapter is in the observer's stream. Transport-neutral: whoever reads the SSE stream
 * passes each frame to `ingest(event, data)` and, on reconnect, sends `resume()` as `?resume=`.
 * A gap or another observer epoch answers 'resync' (reconnect without resuming).
 */
export class ObserverCursor {
  private at: { epoch: string; seq: number } | null = null;

  /** What to send as `?resume=` when reconnecting to the observer; null means "send a snapshot". */
  resume(): string | null {
    return this.at ? `${this.at.epoch}:${this.at.seq}` : null;
  }

  /** One SSE frame: `event` is the SSE event name, `data` the parsed JSON. */
  ingest(event: string, data: unknown, sink: ObserverSink): IngestResult {
    if (event === 'snapshot') {
      const s = asSnapshot(data);
      if (!s) return 'invalid';
      this.at = { epoch: s.epoch, seq: s.seq };
      sink.rebuild(s);
      return 'ok';
    }
    if (event !== 'events' || !Array.isArray(data)) return 'invalid';
    const envs = data.map(asEnvelope);
    if (!envs.every(Boolean)) return 'invalid';
    for (const env of envs as ObsEnvelope[]) {
      if (!this.at || env.epoch !== this.at.epoch) return 'resync';
      if (env.seq <= this.at.seq) continue; // a duplicate after a resume
      if (env.seq !== this.at.seq + 1) return 'resync';
      sink.apply(env.event);
      this.at = { epoch: env.epoch, seq: env.seq };
    }
    return 'ok';
  }
}
