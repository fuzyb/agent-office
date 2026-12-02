// LIVE backend adapter: the Icathos read model built from Agent Office's read-only observer feed
// (GET /api/observer, src/server/observer.ts). Worker states are the office's real hook-driven
// states; nothing here animates, guesses or fakes one.
//
// Read-only: every command answers `not-available` (talk and pause come with their own office
// route). Missing facts stay unknown. From the Stage 3 observer fields (owner decisions A, E and F):
// a queue task's title, PR and checks; its progress, from its worker's definition-of-done
// checklist; and a worker's last reply. An older observer without them still works, and they stay
// unknown. Floors and pull requests are kept for those mappings; the rest of Stage 3's data goes to
// the track stream (live-track.ts).
//
// Pause (owner decision B) is a hold on NEW turns: a paused worker at rest (`idle` or `done`) is
// `paused`; a paused worker mid-turn keeps its real state until the turn ends (the track stream
// lists it under `pausing`); starting, exited and offline keep theirs too.
//
// Transport-neutral: whoever reads the SSE stream passes each frame to `ingest(event, data)` and,
// on reconnect, sends `observerResume()` as `?resume=` (observer-wire.ts validates the frames).
// Imports only icathos/api, office-status.ts, observer-wire.ts and (type-only) src/shared.

import { applyEvent, type IcathosEvent, type ReadonlyEnvelope, type ReadonlySnapshot } from '../api/events.js';
import {
  API_VERSION, type ChecksState, type DataOrigin, type Progress, type Provider, type ProviderUsage, type Task, type TaskColumn,
  type UsageWindow, type Worker,
} from '../api/model.js';
import { own, type DeepReadonly } from '../api/own.js';
import type { Command, CommandResult } from '../api/protocol.js';
import { assertTimeZone, computeTodayShare, type WeeklyReading } from '../api/usage.js';
import type { BackendAdapter } from './adapter.js';
import { stateFromOffice, type MappedState } from './office-status.js';
import { ObserverCursor, type IngestResult, type ObsEvent, type ObsLimits, type ObsPull, type ObsSnapshot, type ObsTask, type ObsWorker } from './observer-wire.js';

export type { IngestResult } from './observer-wire.js';

export const LIVE_ORIGIN: DataOrigin = Object.freeze({ kind: 'live', label: 'Agent Office (live, read-only)' });

/** The v1 state of an observed worker: the office's own, or `paused` when it is held and at rest. */
export function liveState(o: Pick<ObsWorker, 'status' | 'exitCode' | 'waitingSince' | 'paused'>, nowIso: string): MappedState {
  if (o.paused === true && (o.status === 'idle' || o.status === 'done')) return { state: 'paused', blocker: null };
  return stateFromOffice(o.status, { exitCode: o.exitCode ?? undefined, waitingSince: o.waitingSince ?? undefined }, nowIso);
}

const COLUMN: Record<ObsTask['status'], TaskColumn> = { queued: 'todo', running: 'in-progress', done: 'done' };
const CHECKS: Record<ObsPull['checks'], ChecksState> = { pass: 'passing', fail: 'failing', pending: 'pending', none: 'none' };
const SOURCE = {
  claude: { kind: 'provider', label: "Claude Code's plan limits (get_usage)" },
  codex: { kind: 'provider', label: 'Codex account/rateLimits/read' },
} as const;
const UNKNOWN_WINDOW: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };

export interface LiveAdapterOptions {
  now: () => number;
  /** The owner's IANA time zone, for "today". */
  timeZone: string;
  staleAfterMs?: number;
  logLimit?: number;
}

export class LiveAdapter implements BackendAdapter {
  private snap: ReadonlySnapshot;
  private log: ReadonlyEnvelope[] = [];
  private readonly listeners = new Set<(env: ReadonlyEnvelope) => void>();
  private readonly readings = new Map<Provider, WeeklyReading[]>();
  private readonly cursor = new ObserverCursor();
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
      ? "Pause and resume go to the office's own route (POST /api/icathos/command); this read-only feed only shows the result."
      : 'Read-only in Stage 2: the live office takes no commands from Icathos yet.';
    return { ok: false, code: 'not-available', message };
  }

  // ── The observer feed ──────────────────────────────────────────────────────

  /** What to send as `?resume=` when reconnecting to the observer; null means "send a snapshot". */
  observerResume(): string | null {
    return this.cursor.resume();
  }

  /** One SSE frame from the observer: `event` is the SSE event name, `data` the parsed JSON. */
  ingest(event: string, data: unknown): IngestResult {
    return this.cursor.ingest(event, data, { rebuild: (s) => this.rebuild(s), apply: (e) => this.apply(e) });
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
    } else if (e.t === 'pulls') {
      this.pullChecks.set(e.floor, checksOf(e.pulls));
      this.refreshTasks(e.floor);
    }
    // 'meeting': the meeting room is a track fact (stand-ups), not a v1 one.
    // 'qa': the QA list is an approvals fact (live-approvals.ts, S4-M5), not a v1 one.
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
    const { state, blocker } = liveState(o, nowIso);
    // A pause is the owner's doing (their command), not a lifecycle hook.
    const source = state === 'paused' ? 'command' : 'hook';
    const identity = { name: o.name, role: o.role || 'general-worker', provider, district: o.floor };
    if (!current || current.name !== identity.name || current.role !== identity.role || current.provider !== identity.provider || current.district !== identity.district) {
      const since = state === 'working' && o.workingSince ? o.workingSince : (state === 'needs-you' || state === 'done') && o.waitingSince ? o.waitingSince : null;
      const worker: Omit<Worker, 'taskId'> = {
        id: o.id, ...identity, state, stateSince: since !== null ? new Date(since).toISOString() : nowIso, stateSource: source,
        blocker, lastMessage: lastMessage ?? current?.lastMessage ?? null, hiredAt: new Date(o.createdAt).toISOString(),
      };
      const hadTask = current?.taskId ?? this.runningTaskOf(o.id);
      this.emit({ type: 'worker.hired', worker });
      if (hadTask) this.emit({ type: 'link.set', workerId: o.id, taskId: hadTask });
      if (checklistChanged) this.refreshTasks(o.floor);
      return;
    }
    if (current.state !== state || JSON.stringify(current.blocker) !== JSON.stringify(blocker)) {
      this.emit({ type: 'worker.state', workerId: o.id, state, source, blocker });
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
