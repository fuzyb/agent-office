// FAKE backend adapter: in-memory, deterministic, no processes, files, network or model calls.
//
// It exists so the Scene, panels and board can be built and tested against the real contract
// before a live adapter exists. Everything it serves carries `origin.kind: 'fixture'`, and
// nothing it produces is evidence that Stage 2's "true live states" work.
//
// Ownership: inputs (constructor options, driver arguments) are copied on the way in; the
// snapshot, the log and every emitted envelope are detached, deep-frozen objects (api/own.ts).
// No caller, listener or client can change the backend's state by mutation.
//
// Besides the BackendAdapter interface it has driver methods (`hire`, `report`, `say`,
// `upsertTask`, `removeTask`, `link`, `reportUsage`, `tick`) that stand in for what hooks,
// the queue and usage readers will feed a live adapter.

import { applyEvent, linkProblems, type IcathosEvent, type ReadonlyEnvelope, type ReadonlySnapshot } from '../api/events.js';
import {
  API_VERSION, type Blocker, type DataOrigin, type FactSource, type Provider, type ProviderUsage,
  type Task, type TaskId, type Worker, type WorkerId, type WorkerState, type UsageWindow,
} from '../api/model.js';
import { own, type DeepReadonly } from '../api/own.js';
import type { Command, CommandResult } from '../api/protocol.js';
import { assertTimeZone, computeTodayShare, type WeeklyReading } from '../api/usage.js';
import type { BackendAdapter } from './adapter.js';

export interface FakeBackendOptions {
  /** Distinct per server lifetime; a restart with a new epoch forces every client to resync. */
  epoch: string;
  /** Injected clock (ms). Tests pass a controllable one. */
  now: () => number;
  /** The owner's IANA time zone, for "today". */
  timeZone: string;
  /** How many events are kept for resume; older resumes get a snapshot. */
  logLimit?: number;
  staleAfterMs?: number;
  origin?: DataOrigin;
  /** Initial workers and tasks; their links must satisfy the link invariant. Copied, never retained. */
  workers?: readonly DeepReadonly<Worker>[];
  tasks?: readonly DeepReadonly<Task>[];
  providers?: Provider[];
}

export const FIXTURE_ORIGIN: DataOrigin = Object.freeze({ kind: 'fixture', label: 'FIXTURE: sample data, not live workers' });

const UNKNOWN_WINDOW: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };

/** A usage report as a reader would produce it; omitted windows keep their last value. */
export interface UsageReport {
  observedAt: string;
  source: UsageWindow['source'];
  session?: { usedPct: number; resetsAt: string | null };
  weekly?: { usedPct: number; resetsAt: string | null };
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export class FakeBackend implements BackendAdapter {
  private snap: ReadonlySnapshot;
  private log: ReadonlyEnvelope[] = [];
  private readonly listeners = new Set<(env: ReadonlyEnvelope) => void>();
  private readonly readings = new Map<Provider, readonly DeepReadonly<WeeklyReading>[]>();
  private readonly logLimit: number;
  private readonly staleAfterMs: number;
  private readonly now: () => number;
  private readonly timeZone: string;

  constructor(opts: FakeBackendOptions) {
    assertTimeZone(opts.timeZone);
    this.now = opts.now;
    this.timeZone = opts.timeZone;
    this.logLimit = opts.logLimit ?? 500;
    this.staleAfterMs = opts.staleAfterMs ?? 10 * 60 * 1000;
    this.snap = own({
      apiVersion: API_VERSION,
      epoch: opts.epoch,
      seq: 0,
      generatedAt: this.iso(),
      origin: opts.origin ?? FIXTURE_ORIGIN,
      workers: [...(opts.workers ?? [])].sort(byId) as Worker[],
      tasks: [...(opts.tasks ?? [])].sort(byId) as Task[],
      usage: (opts.providers ?? ['claude', 'codex']).slice().sort().map((p) => this.usageOf(p, UNKNOWN_WINDOW, UNKNOWN_WINDOW)),
    });
    const problems = linkProblems(this.snap);
    if (problems.length) throw new Error(`Initial links are inconsistent: ${problems.join('; ')}`);
  }

  // ── BackendAdapter ─────────────────────────────────────────────────────────

  snapshot(): ReadonlySnapshot {
    return this.snap;
  }

  eventsSince(epoch: string, seq: number): readonly ReadonlyEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq) return null;
    if (seq === this.snap.seq) return Object.freeze([]);
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null; // trimmed out of the log
    return Object.freeze(this.log.filter((e) => e.seq > seq));
  }

  subscribe(listener: (env: ReadonlyEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  command(c: Command): CommandResult {
    if (c.type === 'worker.hire') return { ok: false, code: 'not-available', message: 'Hiring is not supported in fixture mode.' };
    const w = this.worker(c.workerId);
    if (!w) return { ok: false, code: 'unknown-worker', message: `No worker ${c.workerId}.` };
    switch (c.type) {
      case 'worker.pause':
        if (w.state === 'paused') return { ok: false, code: 'invalid-transition', message: `${w.name} is already paused.` };
        return { ok: true, seq: this.emit({ type: 'worker.state', workerId: w.id, state: 'paused', source: 'command', blocker: null }) };
      case 'worker.resume':
        if (w.state !== 'paused') return { ok: false, code: 'invalid-transition', message: `${w.name} is not paused.` };
        // Resuming makes it eligible to work; it is `idle` until its CLI reports a turn.
        return { ok: true, seq: this.emit({ type: 'worker.state', workerId: w.id, state: 'idle', source: 'command', blocker: null }) };
      case 'worker.send-home':
        if (w.state === 'working') return { ok: false, code: 'busy', message: `${w.name} is mid-turn; pause it or wait until it finishes.` };
        // The reducer unlinks its task in the same event.
        return { ok: true, seq: this.emit({ type: 'worker.left', workerId: w.id }) };
      case 'worker.talk':
        if (w.state === 'paused') return { ok: false, code: 'invalid-transition', message: `${w.name} is paused; resume it first.` };
        if (w.state === 'working') return { ok: false, code: 'busy', message: `${w.name} is mid-turn; the message was not sent.` };
        // Accepted. The worker's state changes only when its CLI reports the turn starting.
        return { ok: true, seq: this.snap.seq };
      case 'worker.assign': {
        if (!this.snap.tasks.some((t) => t.id === c.taskId)) return { ok: false, code: 'unknown-task', message: `No task ${c.taskId}.` };
        // One event: the task's previous owner and the worker's previous task are unlinked with it.
        return { ok: true, seq: this.emit({ type: 'link.set', workerId: w.id, taskId: c.taskId }) };
      }
    }
  }

  // ── Drivers (stand-ins for hooks, the queue and usage readers) ────────────

  /** Hire a worker; a `taskId` on it is linked in a following `link.set` (displacing as usual). */
  hire(worker: DeepReadonly<Worker>): number {
    if (this.worker(worker.id)) throw new Error(`Worker ${worker.id} already exists`);
    if (worker.taskId !== null && !this.snap.tasks.some((t) => t.id === worker.taskId)) throw new Error(`No task ${worker.taskId}`);
    const { taskId, ...rest } = worker;
    const seq = this.emit({ type: 'worker.hired', worker: rest as Omit<Worker, 'taskId'> });
    return taskId === null ? seq : this.emit({ type: 'link.set', workerId: worker.id, taskId });
  }

  /** A lifecycle report, as a hook would send it. Reports are facts and are never rejected for a known worker. */
  report(workerId: WorkerId, state: WorkerState, blocker: DeepReadonly<Blocker> | null = null, source: FactSource = 'fixture'): number {
    this.require(workerId);
    return this.emit({ type: 'worker.state', workerId, state, source, blocker: blocker as Blocker | null });
  }

  say(workerId: WorkerId, text: string): number {
    this.require(workerId);
    return this.emit({ type: 'worker.message', workerId, text });
  }

  /** Create or replace a task. If `ownerWorkerId` differs from the current link, a `link.set` follows. */
  upsertTask(task: DeepReadonly<Task>): number {
    if (task.ownerWorkerId !== null) this.require(task.ownerWorkerId);
    const { ownerWorkerId, ...rest } = task;
    const seq = this.emit({ type: 'task.upserted', task: rest as Omit<Task, 'ownerWorkerId'> });
    const current = this.snap.tasks.find((t) => t.id === task.id)!.ownerWorkerId;
    if (current === ownerWorkerId) return seq;
    return this.emit({ type: 'link.set', workerId: ownerWorkerId, taskId: task.id });
  }

  /** Remove a task; its owner loses its current task in the same event. */
  removeTask(taskId: TaskId): number {
    if (!this.snap.tasks.some((t) => t.id === taskId)) throw new Error(`No task ${taskId}`);
    return this.emit({ type: 'task.removed', taskId });
  }

  /** Set or clear a current link (as the queue would): `link(w, t)`, `link(w, null)`, `link(null, t)`. */
  link(workerId: WorkerId | null, taskId: TaskId | null): number {
    return this.emit({ type: 'link.set', workerId, taskId });
  }

  /** Record a provider usage report and publish the provider's new readout. */
  reportUsage(provider: Provider, report: DeepReadonly<UsageReport>): number {
    const r = own(report);
    const prev = this.snap.usage.find((u) => u.provider === provider);
    const session: DeepReadonly<UsageWindow> = r.session
      ? { usedPct: r.session.usedPct, resetsAt: r.session.resetsAt, observedAt: r.observedAt, source: r.source }
      : prev?.session ?? UNKNOWN_WINDOW;
    const weekly: DeepReadonly<UsageWindow> = r.weekly
      ? { usedPct: r.weekly.usedPct, resetsAt: r.weekly.resetsAt, observedAt: r.observedAt, source: r.source }
      : prev?.weekly ?? UNKNOWN_WINDOW;
    if (r.weekly) {
      const list = [...(this.readings.get(provider) ?? []), own({ observedAt: r.observedAt, usedPct: r.weekly.usedPct, resetsAt: r.weekly.resetsAt })];
      // Keep about two days of readings: enough for a baseline near the last midnight.
      const cutoff = this.now() - 2 * 24 * 60 * 60 * 1000;
      this.readings.set(provider, list.filter((x) => Date.parse(x.observedAt) >= cutoff));
    }
    return this.emit({ type: 'usage.updated', usage: this.usageOf(provider, session, weekly) });
  }

  /**
   * Recompute time-dependent readouts (today's share after midnight). A live server calls this
   * on a timer; it only emits when something changed.
   */
  tick(): void {
    for (const u of this.snap.usage) {
      const next = this.usageOf(u.provider, u.session, u.weekly);
      if (JSON.stringify(next.today) !== JSON.stringify(u.today)) this.emit({ type: 'usage.updated', usage: next });
    }
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private usageOf(provider: Provider, session: DeepReadonly<UsageWindow>, weekly: DeepReadonly<UsageWindow>): ProviderUsage {
    return {
      provider,
      session: session as UsageWindow,
      weekly: weekly as UsageWindow,
      today: computeTodayShare(this.readings.get(provider) ?? [], this.now(), this.timeZone),
      staleAfterMs: this.staleAfterMs,
    };
  }

  private emit(event: IcathosEvent): number {
    // `own` detaches the payload from the caller; applyEvent returns a new frozen snapshot.
    const env = own({ epoch: this.snap.epoch, seq: this.snap.seq + 1, at: this.iso(), event });
    this.snap = applyEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(env);
    return env.seq;
  }

  private worker(id: WorkerId): DeepReadonly<Worker> | undefined {
    return this.snap.workers.find((w) => w.id === id);
  }

  private require(id: WorkerId): DeepReadonly<Worker> {
    const w = this.worker(id);
    if (!w) throw new Error(`No worker ${id}`);
    return w;
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}
