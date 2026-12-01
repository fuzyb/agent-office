// FAKE backend adapter: in-memory, deterministic, no processes, files, network or model calls.
//
// It exists so the Scene and board can be built and tested against the real contract before a
// live adapter exists. Everything it serves carries `origin.kind: 'fixture'`, and nothing it
// produces is evidence that Stage 2's "true live states" work.
//
// Besides the BackendAdapter interface it has driver methods (`report`, `say`, `hire`,
// `upsertTask`, `reportUsage`, `tick`) that stand in for what hooks and usage readers will feed a
// live adapter.

import { applyEvent, type EventEnvelope, type IcathosEvent } from '../api/events.js';
import {
  API_VERSION, type Blocker, type DataOrigin, type FactSource, type Provider, type ProviderUsage,
  type Snapshot, type Task, type Worker, type WorkerId, type WorkerState, type UsageWindow,
} from '../api/model.js';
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
  workers?: Worker[];
  tasks?: Task[];
  providers?: Provider[];
}

export const FIXTURE_ORIGIN: DataOrigin = { kind: 'fixture', label: 'FIXTURE: sample data, not live workers' };

const UNKNOWN_WINDOW: UsageWindow = { usedPct: null, resetsAt: null, observedAt: null, source: { kind: 'none', label: 'Not reported' } };

/** A usage report as a reader would produce it; omitted windows stay unknown. */
export interface UsageReport {
  observedAt: string;
  source: UsageWindow['source'];
  session?: { usedPct: number; resetsAt: string | null };
  weekly?: { usedPct: number; resetsAt: string | null };
}

export class FakeBackend implements BackendAdapter {
  private snap: Snapshot;
  private log: EventEnvelope[] = [];
  private readonly listeners = new Set<(env: EventEnvelope) => void>();
  private readonly readings = new Map<Provider, WeeklyReading[]>();
  private readonly logLimit: number;
  private readonly staleAfterMs: number;

  constructor(private readonly opts: FakeBackendOptions) {
    assertTimeZone(opts.timeZone);
    this.logLimit = opts.logLimit ?? 500;
    this.staleAfterMs = opts.staleAfterMs ?? 10 * 60 * 1000;
    const at = this.iso();
    this.snap = {
      apiVersion: API_VERSION,
      epoch: opts.epoch,
      seq: 0,
      generatedAt: at,
      origin: opts.origin ?? FIXTURE_ORIGIN,
      workers: [...(opts.workers ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)),
      tasks: [...(opts.tasks ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)),
      usage: (opts.providers ?? ['claude', 'codex']).slice().sort().map((p) => this.usageOf(p, UNKNOWN_WINDOW, UNKNOWN_WINDOW)),
    };
  }

  // ── BackendAdapter ─────────────────────────────────────────────────────────

  snapshot(): Snapshot {
    return this.snap;
  }

  eventsSince(epoch: string, seq: number): EventEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq) return null;
    if (seq === this.snap.seq) return [];
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null; // trimmed out of the log
    return this.log.filter((e) => e.seq > seq);
  }

  subscribe(listener: (env: EventEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  command(c: Command): CommandResult {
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
        return { ok: true, seq: this.emit({ type: 'worker.left', workerId: w.id }) };
      case 'worker.talk':
        if (w.state === 'paused') return { ok: false, code: 'invalid-transition', message: `${w.name} is paused; resume it first.` };
        if (w.state === 'working') return { ok: false, code: 'busy', message: `${w.name} is mid-turn; the message was not sent.` };
        // Accepted. The worker's state changes only when its CLI reports the turn starting.
        return { ok: true, seq: this.snap.seq };
      case 'worker.assign': {
        const task = this.snap.tasks.find((t) => t.id === c.taskId);
        if (!task) return { ok: false, code: 'unknown-task', message: `No task ${c.taskId}.` };
        this.emit({ type: 'task.upserted', task: { ...task, ownerWorkerId: w.id, updatedAt: this.iso() } });
        return { ok: true, seq: this.emit({ type: 'worker.task', workerId: w.id, taskId: task.id }) };
      }
    }
  }

  // ── Drivers (stand-ins for hooks and usage readers) ───────────────────────

  hire(worker: Worker): number {
    return this.emit({ type: 'worker.hired', worker });
  }

  /** A lifecycle report, as a hook would send it. Reports are facts and are never rejected for a known worker. */
  report(workerId: WorkerId, state: WorkerState, blocker: Blocker | null = null, source: FactSource = 'fixture'): number {
    this.require(workerId);
    return this.emit({ type: 'worker.state', workerId, state, source, blocker });
  }

  say(workerId: WorkerId, text: string): number {
    this.require(workerId);
    return this.emit({ type: 'worker.message', workerId, text });
  }

  upsertTask(task: Task): number {
    return this.emit({ type: 'task.upserted', task });
  }

  /** Record a provider usage report and publish the provider's new readout. */
  reportUsage(provider: Provider, r: UsageReport): number {
    const prev = this.snap.usage.find((u) => u.provider === provider);
    const session: UsageWindow = r.session
      ? { usedPct: r.session.usedPct, resetsAt: r.session.resetsAt, observedAt: r.observedAt, source: r.source }
      : prev?.session ?? UNKNOWN_WINDOW;
    const weekly: UsageWindow = r.weekly
      ? { usedPct: r.weekly.usedPct, resetsAt: r.weekly.resetsAt, observedAt: r.observedAt, source: r.source }
      : prev?.weekly ?? UNKNOWN_WINDOW;
    if (r.weekly) {
      const list = this.readings.get(provider) ?? [];
      list.push({ observedAt: r.observedAt, usedPct: r.weekly.usedPct, resetsAt: r.weekly.resetsAt });
      // Keep about two days of readings: enough for a baseline near the last midnight.
      const cutoff = this.opts.now() - 2 * 24 * 60 * 60 * 1000;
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

  private usageOf(provider: Provider, session: UsageWindow, weekly: UsageWindow): ProviderUsage {
    return {
      provider,
      session,
      weekly,
      today: computeTodayShare(this.readings.get(provider) ?? [], this.opts.now(), this.opts.timeZone),
      staleAfterMs: this.staleAfterMs,
    };
  }

  private emit(event: IcathosEvent): number {
    const env: EventEnvelope = { epoch: this.snap.epoch, seq: this.snap.seq + 1, at: this.iso(), event };
    this.snap = applyEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(env);
    return env.seq;
  }

  private worker(id: WorkerId): Worker | undefined {
    return this.snap.workers.find((w) => w.id === id);
  }

  private require(id: WorkerId): Worker {
    const w = this.worker(id);
    if (!w) throw new Error(`No worker ${id}`);
    return w;
  }

  private iso(): string {
    return new Date(this.opts.now()).toISOString();
  }
}
