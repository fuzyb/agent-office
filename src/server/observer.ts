// A read-only feed of the office for Icathos: worker states, the queue's task links and the plan
// limits, with its own epoch and sequence numbers so a reconnecting reader can resume.
//
// It only watches. It never wakes a worker, never marks a floor arrived, never joins anyone to a
// floor and never takes a command. It keeps a whitelisted projection of each worker and task:
// no prompt, terminal output, worktree path, session id, task summary, usage, cost, token or
// credential is ever stored or sent (see `projectWorker` and `projectTask`).
//
// Office types only: no import from icathos/ (tsconfig.server.json's rootDir is src).

import { randomBytes } from 'node:crypto';
import type { PlanLimits, PlanWindow, QueueTask, ServerMsg, WorkerInfo } from '../shared/protocol.js';

export type ObserverProvider = 'claude' | 'codex';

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
}

/** A queue task's link to a worker. No prompt, title or branch. */
export interface ObservedTask {
  id: string;
  floor: string;
  status: QueueTask['status'];
  workerId: string | null;
}

export interface ObservedLimits {
  windows: PlanWindow[];
  /** When they were read (ms); 0 before the first read. */
  at: number;
}

export interface ObserverSnapshot {
  epoch: string;
  seq: number;
  workers: ObservedWorker[];
  tasks: ObservedTask[];
  limits: Record<ObserverProvider, ObservedLimits | null>;
}

export type ObserverEvent =
  | { t: 'worker'; worker: ObservedWorker }
  | { t: 'worker.gone'; id: string }
  | { t: 'tasks'; floor: string; tasks: ObservedTask[] }
  | { t: 'limits'; provider: ObserverProvider; limits: ObservedLimits | null };

export interface ObserverEnvelope {
  epoch: string;
  seq: number;
  event: ObserverEvent;
}

/** A floor as the observer may read it: only these two read-only lists. */
export interface ObservableFloor {
  id: string;
  workers: { list(): WorkerInfo[] };
  queue: { state(): { tasks: QueueTask[] } };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : null);

/** The whitelist. Shells are not workers Icathos shows, so they are left out entirely. */
export function projectWorker(floor: string, w: WorkerInfo): ObservedWorker | null {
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
  };
}

export function projectTask(floor: string, t: QueueTask): ObservedTask {
  return { id: String(t.id), floor, status: t.status, workerId: t.workerId ? String(t.workerId) : null };
}

export function projectLimits(l: PlanLimits | null | undefined): ObservedLimits | null {
  if (!l || !l.at) return null;
  return { windows: l.windows.map((w) => ({ label: w.label, pct: w.pct, ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}) })), at: l.at };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class Observer {
  readonly epoch: string;
  private seq = 0;
  private workers = new Map<string, ObservedWorker>();
  private tasks = new Map<string, ObservedTask[]>();
  private limits: Record<ObserverProvider, ObservedLimits | null> = { claude: null, codex: null };
  private log: ObserverEnvelope[] = [];
  private listeners = new Set<(env: ObserverEnvelope) => void>();

  constructor(private readonly logLimit = 500, epoch?: string) {
    this.epoch = epoch ?? randomBytes(6).toString('hex');
  }

  /** The tap on every floor's messages (office/floors.ts). Picks out only what it observes. */
  see(floor: string, msg: ServerMsg): void {
    if (msg.t === 'worker.update') this.putWorker(floor, msg.worker);
    else if (msg.t === 'worker.remove') this.dropWorker(msg.workerId);
    else if (msg.t === 'queue') this.putTasks(floor, msg.state.tasks);
  }

  setLimits(provider: ObserverProvider, limits: PlanLimits | null): void {
    const next = projectLimits(limits);
    if (same(next, this.limits[provider])) return;
    this.limits[provider] = next;
    this.emit({ t: 'limits', provider, limits: next });
  }

  /**
   * Reconciles with the floors as they are now, reading only their worker and queue lists. Used when
   * a reader connects, so workers that have not changed since the office started are known too.
   */
  sync(floors: Iterable<ObservableFloor>): void {
    const present = new Set<string>();
    const floorIds = new Set<string>();
    for (const f of floors) {
      floorIds.add(f.id);
      for (const w of f.workers.list()) {
        if (w.kind === 'agent') present.add(String(w.id));
        this.putWorker(f.id, w);
      }
      this.putTasks(f.id, f.queue.state().tasks);
    }
    for (const id of [...this.workers.keys()]) if (!present.has(id)) this.dropWorker(id);
    for (const id of [...this.tasks.keys()]) if (!floorIds.has(id)) this.putTasks(id, []);
  }

  snapshot(): ObserverSnapshot {
    return structuredClone({
      epoch: this.epoch,
      seq: this.seq,
      workers: [...this.workers.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
      tasks: [...this.tasks.values()].flat(),
      limits: this.limits,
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

  private putWorker(floor: string, w: WorkerInfo): void {
    const next = projectWorker(floor, w);
    if (!next) return;
    if (same(next, this.workers.get(next.id))) return;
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

  private emit(event: ObserverEvent): void {
    const env: ObserverEnvelope = { epoch: this.epoch, seq: ++this.seq, event: structuredClone(event) };
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(structuredClone(env));
  }
}
