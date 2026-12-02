// LIVE backend adapter: the Icathos read model built from Agent Office's read-only observer feed
// (GET /api/observer, src/server/observer.ts). Worker states are the office's real hook-driven
// states; nothing here animates, guesses or fakes one.
//
// Read-only: every command answers `not-available` (talk and pause come with their own office
// route). Missing facts stay unknown. From the Stage 3 observer fields (owner decisions A, E and F):
// a queue task's title, PR and checks; its progress, from its worker's definition-of-done
// checklist; and a worker's last reply. An older observer without them still works, and they stay
// unknown. Floors and pull requests are kept for those mappings; the rest of Stage 3's data goes to
// the track stream.
//
// Transport-neutral: whoever reads the SSE stream passes each frame to `ingest(event, data)` and,
// on reconnect, sends `observerResume()` as `?resume=`. Frames are validated; anything malformed
// is dropped. A gap or another observer epoch answers 'resync' (reconnect without resuming).
// Imports only icathos/api, office-status.ts and (type-only) src/shared, like the rest of the server.

import { applyEvent, type IcathosEvent, type ReadonlyEnvelope, type ReadonlySnapshot } from '../api/events.js';
import {
  API_VERSION, type ChecksState, type DataOrigin, type Progress, type Provider, type ProviderUsage, type Task, type TaskColumn,
  type UsageWindow, type Worker,
} from '../api/model.js';
import { own, type DeepReadonly } from '../api/own.js';
import type { Command, CommandResult } from '../api/protocol.js';
import { assertTimeZone, computeTodayShare, type WeeklyReading } from '../api/usage.js';
import type { BackendAdapter } from './adapter.js';
import { stateFromOffice } from './office-status.js';
import type { WorkerStatus } from '../../src/shared/protocol/workers.js';

export const LIVE_ORIGIN: DataOrigin = Object.freeze({ kind: 'live', label: 'Agent Office (live, read-only)' });

/** The observer's wire shapes, as this adapter accepts them (validated in `ingest`). */
interface ObsWorker {
  id: string; floor: string; name: string; role: string | null; provider: string | null; status: WorkerStatus;
  waitingSince: number | null; workingSince: number | null; exitCode: number | null; createdAt: number;
  // Stage 3 (absent from an older observer: unknown)
  taskName?: string | null;
  pr?: number | null;
  lastSaid?: { text: string; at: number } | null;
  checklist?: { done: number; total: number } | null;
}
interface ObsTask {
  id: string; floor: string; status: 'queued' | 'running' | 'done'; workerId: string | null;
  // Stage 3 (absent from an older observer)
  title?: string | null;
  pr?: number | null;
}
interface ObsFloor { id: string; name: string; repo: string | null }
/** Only what this adapter reads of a pull request; the observer's other fields are not needed here. */
interface ObsPull { floor: string; number: number; checks: 'pass' | 'fail' | 'pending' | 'none' }
interface ObsLimits { windows: { label: string; pct: number; resetsAt?: number }[]; at: number }
type ObsEvent =
  | { t: 'worker'; worker: ObsWorker }
  | { t: 'worker.gone'; id: string }
  | { t: 'tasks'; floor: string; tasks: ObsTask[] }
  | { t: 'limits'; provider: Provider; limits: ObsLimits | null }
  | { t: 'floor'; floor: ObsFloor }
  | { t: 'floor.gone'; id: string }
  | { t: 'pulls'; floor: string; pulls: ObsPull[] };
interface ObsEnvelope { epoch: string; seq: number; event: ObsEvent }
interface ObsSnapshot {
  epoch: string; seq: number; workers: ObsWorker[]; tasks: ObsTask[]; limits: Record<Provider, ObsLimits | null>;
  floors: ObsFloor[]; pulls: ObsPull[];
}

const STATUSES: readonly string[] = ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'];
const COLUMN: Record<ObsTask['status'], TaskColumn> = { queued: 'todo', running: 'in-progress', done: 'done' };
const CHECKS: Record<ObsPull['checks'], ChecksState> = { pass: 'passing', fail: 'failing', pending: 'pending', none: 'none' };
const SOURCE = {
  claude: { kind: 'provider', label: "Claude Code's plan limits (get_usage)" },
  codex: { kind: 'provider', label: 'Codex account/rateLimits/read' },
} as const;
const UNKNOWN_WINDOW: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= 200);
const optNum = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const optCount = (v: unknown): v is number | null => v === null || isCount(v);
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
  return c === 'pass' || c === 'fail' || c === 'pending' || c === 'none' ? (v as unknown as ObsPull) : null;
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
  return null;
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
  if (!workers || !tasks || claude === undefined || codex === undefined || !floors || !pulls) return null;
  return { epoch: v.epoch, seq: v.seq as number, workers, tasks, limits: { claude, codex }, floors, pulls };
}

export interface LiveAdapterOptions {
  now: () => number;
  /** The owner's IANA time zone, for "today". */
  timeZone: string;
  staleAfterMs?: number;
  logLimit?: number;
}

export type IngestResult = 'ok' | 'resync' | 'invalid';

export class LiveAdapter implements BackendAdapter {
  private snap: ReadonlySnapshot;
  private log: ReadonlyEnvelope[] = [];
  private readonly listeners = new Set<(env: ReadonlyEnvelope) => void>();
  private readonly readings = new Map<Provider, WeeklyReading[]>();
  private obs: { epoch: string; seq: number } | null = null;
  private generation = 0;
  /** The observer's own task → worker links (kept even while the worker isn't shown). */
  private readonly links = new Map<string, string | null>();
  /** The observer's own records, for the Stage 3 mappings: titles, PRs, checks and checklists. */
  private readonly obsTasks = new Map<string, ObsTask>();
  private readonly checklists = new Map<string, { done: number; total: number } | null>();
  private readonly floorRepos = new Map<string, string | null>();
  private readonly pullChecks = new Map<string, Map<number, ObsPull['checks']>>();
  private readonly staleAfterMs: number;
  private readonly logLimit: number;

  constructor(private readonly opts: LiveAdapterOptions) {
    assertTimeZone(opts.timeZone);
    this.staleAfterMs = opts.staleAfterMs ?? 10 * 60 * 1000;
    this.logLimit = opts.logLimit ?? 500;
    this.snap = this.blank('live-unconnected');
  }

  // ── BackendAdapter ─────────────────────────────────────────────────────────

  snapshot(): ReadonlySnapshot {
    return this.snap;
  }

  eventsSince(epoch: string, seq: number): readonly ReadonlyEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq) return null;
    if (seq === this.snap.seq) return Object.freeze([]);
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null;
    return Object.freeze(this.log.filter((e) => e.seq > seq));
  }

  subscribe(listener: (env: ReadonlyEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Read-only: nothing is sent to the office from here. */
  command(c: Command): CommandResult {
    const message = c.type === 'worker.pause' || c.type === 'worker.resume'
      ? 'Pause is planned for Stage 3; the live office cannot pause a worker yet.'
      : 'Read-only in Stage 2: the live office takes no commands from Icathos yet.';
    return { ok: false, code: 'not-available', message };
  }

  // ── The observer feed ──────────────────────────────────────────────────────

  /** What to send as `?resume=` when reconnecting to the observer; null means "send a snapshot". */
  observerResume(): string | null {
    return this.obs ? `${this.obs.epoch}:${this.obs.seq}` : null;
  }

  /** One SSE frame from the observer: `event` is the SSE event name, `data` the parsed JSON. */
  ingest(event: string, data: unknown): IngestResult {
    if (event === 'snapshot') {
      const s = asSnapshot(data);
      if (!s) return 'invalid';
      this.rebuild(s);
      return 'ok';
    }
    if (event !== 'events' || !Array.isArray(data)) return 'invalid';
    const envs = data.map(asEnvelope);
    if (!envs.every(Boolean)) return 'invalid';
    for (const env of envs as ObsEnvelope[]) {
      if (!this.obs || env.epoch !== this.obs.epoch) return 'resync';
      if (env.seq <= this.obs.seq) continue; // a duplicate after a resume
      if (env.seq !== this.obs.seq + 1) return 'resync';
      this.apply(env.event);
      this.obs = { epoch: env.epoch, seq: env.seq };
    }
    return 'ok';
  }

  /** Recompute time-dependent readouts (today's share after midnight); emits only on change. */
  tick(): void {
    for (const u of this.snap.usage) {
      const next = this.usageOf(u.provider, u.session, u.weekly);
      if (JSON.stringify(next.today) !== JSON.stringify(u.today)) this.emit({ type: 'usage.updated', usage: next });
    }
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private blank(epoch: string): ReadonlySnapshot {
    return own({
      apiVersion: API_VERSION, epoch, seq: 0, generatedAt: this.iso(), origin: LIVE_ORIGIN, workers: [], tasks: [],
      usage: (['claude', 'codex'] as Provider[]).map((p) => this.usageOf(p, UNKNOWN_WINDOW, UNKNOWN_WINDOW)),
    });
  }

  /**
   * A fresh observer snapshot replaces everything under a new epoch, rebuilt as events, so every
   * connected client sees a foreign-epoch push and resyncs to the new state (usage is always
   * re-announced, so there is at least one such event).
   */
  private rebuild(s: ObsSnapshot): void {
    this.generation++;
    this.snap = this.blank(`live-${s.epoch}-${this.generation}`);
    this.log = [];
    this.readings.clear();
    this.links.clear();
    this.obsTasks.clear();
    this.checklists.clear();
    this.floorRepos.clear();
    this.pullChecks.clear();
    this.obs = { epoch: s.epoch, seq: s.seq };
    for (const f of s.floors) this.floorRepos.set(f.id, f.repo);
    for (const floor of new Set(s.pulls.map((p) => p.floor))) this.pullChecks.set(floor, checksOf(s.pulls.filter((p) => p.floor === floor)));
    for (const w of s.workers) this.putWorker(w);
    for (const floor of new Set(s.tasks.map((t) => t.floor))) this.putTasks(floor, s.tasks.filter((t) => t.floor === floor));
    for (const p of ['claude', 'codex'] as Provider[]) this.putLimits(p, s.limits[p], true);
  }

  private apply(e: ObsEvent): void {
    if (e.t === 'worker') this.putWorker(e.worker);
    else if (e.t === 'worker.gone') {
      this.checklists.delete(e.id);
      if (this.snap.workers.some((w) => w.id === e.id)) this.emit({ type: 'worker.left', workerId: e.id });
    } else if (e.t === 'tasks') this.putTasks(e.floor, e.tasks);
    else if (e.t === 'limits') this.putLimits(e.provider, e.limits, false);
    else if (e.t === 'floor') {
      this.floorRepos.set(e.floor.id, e.floor.repo);
      this.refreshTasks(e.floor.id);
    } else if (e.t === 'floor.gone') {
      this.floorRepos.delete(e.id);
      this.pullChecks.delete(e.id);
      this.refreshTasks(e.id);
    } else {
      this.pullChecks.set(e.floor, checksOf(e.pulls));
      this.refreshTasks(e.floor);
    }
  }

  private putWorker(o: ObsWorker): void {
    const provider: Provider | null = o.provider === 'claude' || o.provider === 'codex' ? o.provider : null;
    const current = this.snap.workers.find((w) => w.id === o.id);
    const before = this.checklists.get(o.id) ?? null;
    const checklist = o.checklist ?? null;
    this.checklists.set(o.id, checklist);
    const checklistChanged = JSON.stringify(before) !== JSON.stringify(checklist);
    if (!provider) {
      // Not a Claude or Codex worker (or an old record with no provider): not shown.
      if (current) this.emit({ type: 'worker.left', workerId: o.id });
      return;
    }
    const nowIso = this.iso();
    const lastMessage = o.lastSaid?.text ?? null;
    const { state, blocker } = stateFromOffice(o.status, { exitCode: o.exitCode ?? undefined, waitingSince: o.waitingSince ?? undefined }, nowIso);
    const identity = { name: o.name, role: o.role || 'general-worker', provider, district: o.floor };
    if (!current || current.name !== identity.name || current.role !== identity.role || current.provider !== identity.provider || current.district !== identity.district) {
      const since = state === 'working' && o.workingSince ? o.workingSince : (state === 'needs-you' || state === 'done') && o.waitingSince ? o.waitingSince : null;
      const worker: Omit<Worker, 'taskId'> = {
        id: o.id, ...identity, state, stateSince: since !== null ? new Date(since).toISOString() : nowIso, stateSource: 'hook',
        blocker, lastMessage: lastMessage ?? current?.lastMessage ?? null, hiredAt: new Date(o.createdAt).toISOString(),
      };
      const hadTask = current?.taskId ?? this.runningTaskOf(o.id);
      this.emit({ type: 'worker.hired', worker });
      if (hadTask) this.emit({ type: 'link.set', workerId: o.id, taskId: hadTask });
      if (checklistChanged) this.refreshTasks(o.floor);
      return;
    }
    if (current.state !== state || JSON.stringify(current.blocker) !== JSON.stringify(blocker)) {
      this.emit({ type: 'worker.state', workerId: o.id, state, source: 'hook', blocker });
    }
    // A reply is shown only when there is one: an unknown reply never erases a known one.
    if (lastMessage !== null && lastMessage !== current.lastMessage) this.emit({ type: 'worker.message', workerId: o.id, text: lastMessage });
    if (checklistChanged) this.refreshTasks(o.floor);
  }

  /** The running task (if any) whose worker is `workerId`, from the tasks already known. */
  private runningTaskOf(workerId: string): string | null {
    return this.snap.tasks.find((t) => t.column === 'in-progress' && this.links.get(t.id) === workerId)?.id ?? null;
  }

  private putTasks(floor: string, tasks: ObsTask[]): void {
    const keep = new Set(tasks.map((t) => t.id));
    for (const t of this.snap.tasks) {
      if (t.district === floor && !keep.has(t.id)) {
        this.links.delete(t.id);
        this.obsTasks.delete(t.id);
        this.emit({ type: 'task.removed', taskId: t.id });
      }
    }
    for (const o of tasks) {
      this.links.set(o.id, o.workerId);
      this.obsTasks.set(o.id, o);
      this.putTask(o);
      const owner = this.snap.tasks.find((t) => t.id === o.id)!.ownerWorkerId;
      const wanted = o.status === 'running' && o.workerId && this.snap.workers.some((w) => w.id === o.workerId) ? o.workerId : null;
      if (owner !== wanted) this.emit({ type: 'link.set', workerId: wanted, taskId: o.id });
    }
  }

  /** Upserts a queue task when anything shown about it changed: column, title, PR, checks or progress. */
  private putTask(o: ObsTask): void {
    const current = this.snap.tasks.find((t) => t.id === o.id);
    const repo = this.floorRepos.get(o.floor) ?? null;
    const pr = o.pr && repo ? { repo, number: o.pr } : null;
    const check = o.pr ? this.pullChecks.get(o.floor)?.get(o.pr) : undefined;
    // Progress is its worker's definition-of-done checklist, while that worker is on it.
    const list = o.status === 'running' && o.workerId ? this.checklists.get(o.workerId) ?? null : null;
    const progress: Progress | null = list ? { done: list.done, planned: list.total, label: 'Definition of done' } : null;
    const checks: ChecksState = check ? CHECKS[check] : 'unknown';
    // An older observer carries no title: a neutral label, not a made-up one.
    const title = o.title || `Queue task ${o.id.slice(0, 8)}`;
    const column = COLUMN[o.status];
    if (current && current.title === title && current.column === column && current.checks === checks
      && JSON.stringify(current.progress) === JSON.stringify(progress) && JSON.stringify(current.pr) === JSON.stringify(pr)) return;
    const task: Omit<Task, 'ownerWorkerId'> = {
      id: o.id, title, district: o.floor, column, progress, pr, checks, blockers: [], updatedAt: this.iso(),
    };
    this.emit({ type: 'task.upserted', task });
  }

  /** Re-shows a floor's queue tasks after a fact they draw on changed: a repository, checks or a checklist. */
  private refreshTasks(floor: string): void {
    for (const o of this.obsTasks.values()) {
      if (o.floor === floor && this.snap.tasks.some((t) => t.id === o.id)) this.putTask(o);
    }
  }

  private putLimits(p: Provider, l: ObsLimits | null, always: boolean): void {
    const window = (label: string): UsageWindow => {
      const w = l?.windows.find((x) => x.label === label);
      if (!l || !w || !l.at) return UNKNOWN_WINDOW;
      return { usedPct: w.pct, resetsAt: w.resetsAt !== undefined ? new Date(w.resetsAt).toISOString() : null, observedAt: new Date(l.at).toISOString(), source: SOURCE[p] };
    };
    const session = window('5h session');
    const weekly = window('Week');
    if (weekly.usedPct !== null && weekly.observedAt) {
      const list = this.readings.get(p) ?? [];
      if (!list.some((r) => r.observedAt === weekly.observedAt)) list.push({ observedAt: weekly.observedAt, usedPct: weekly.usedPct, resetsAt: weekly.resetsAt });
      const cutoff = this.opts.now() - 2 * 24 * 60 * 60 * 1000;
      this.readings.set(p, list.filter((r) => Date.parse(r.observedAt) >= cutoff));
    }
    const next = this.usageOf(p, session, weekly);
    const prev = this.snap.usage.find((u) => u.provider === p);
    if (always || JSON.stringify(prev) !== JSON.stringify(next)) this.emit({ type: 'usage.updated', usage: next });
  }

  private usageOf(provider: Provider, session: DeepReadonly<UsageWindow>, weekly: DeepReadonly<UsageWindow>): ProviderUsage {
    return {
      provider,
      session: session as UsageWindow,
      weekly: weekly as UsageWindow,
      today: computeTodayShare(this.readings.get(provider) ?? [], this.opts.now(), this.opts.timeZone),
      staleAfterMs: this.staleAfterMs,
    };
  }

  private emit(event: IcathosEvent): number {
    const env = own({ epoch: this.snap.epoch, seq: this.snap.seq + 1, at: this.iso(), event });
    this.snap = applyEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(env);
    return env.seq;
  }

  private iso(): string {
    return new Date(this.opts.now()).toISOString();
  }
}

function checksOf(pulls: ObsPull[]): Map<number, ObsPull['checks']> {
  return new Map(pulls.map((p) => [p.number, p.checks]));
}
