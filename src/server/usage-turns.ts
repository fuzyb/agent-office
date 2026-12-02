// The usage ledger's raw facts (Stage 4, S4-L1; icathos/docs/stage4-plan.md §2.2, L-1 to L-6): one record
// per finished worker turn, and the plan-limit readings, both kept on disk so "today" and the week survive an
// office restart.
//
// - A turn runs from a worker going to `working` until it comes to rest (`done`, `idle`) or stops running
//   (`exited`, `offline`). A permission prompt in between (`needs_input`) is part of the same turn. Its usage
//   is the change in the worker's own session totals (`WorkerInfo.usage`, which the office already reads off
//   the transcript or rollout) between the turn's start and its end, read a moment after the end so the last
//   scan is in, or when the worker's next turn starts, whichever is first (so no scan counts twice). Its plan
//   readings are the latest for its provider and account at start and at end.
// - Unknown stays unknown, never 0: no totals at either end, totals still loading, or totals that went down (a
//   new session, /clear) give `tokens: null`; Codex reports no cost (`costUsdEstimate: null, costKnown: false`)
//   and Claude no separate reasoning count (`reasoning: null`); no reading gives `null` plan points; no task
//   resolver gives `taskKnown: false` (not "no task"). One known 0: a worker hired in this office run starts its
//   brand-new session from nothing, so its first turn is measured from 0.
// - Nothing but counts, ids and times is stored: no prompt, message, worker name, task title, plan name or
//   credential. A turn still open when the office stops is kept in `usage-turns-open.json` and recorded when it
//   ends after the restart, exactly once (a record already written is never written again). A turn that ended
//   is written when the office stops (`flush`), or, after a hard stop, at the next start with its usage unknown.
//   A worker sent home mid-turn ends its turn then, as stopped (`forget`).
// - Files (in the office's data folder, mode 0600): `usage-turns-YYYY-MM.jsonl` and `usage-limits-YYYY-MM.jsonl`,
//   append-only, one per month, the ones older than RETAIN_MONTHS removed when the office starts.

import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { PlanLimits, Usage, WorkerInfo, WorkerStatus } from '../shared/protocol.js';

/** Keep about 90 days: this month and the three before it. */
export const RETAIN_MONTHS = 3;
/** Plan readings kept in memory for the views (the week and "today"), as loaded at start and as they come. */
export const READINGS_KEEP_MS = 8 * 24 * 60 * 60 * 1000;
/** How long after a turn ends its usage is read: the office's own scan follows a hook by about 300 ms. */
export const SETTLE_MS = 2_000;

export type Outcome = 'done' | 'stopped' | 'crashed';

/** A plan reading as kept: the windows only (no plan name). */
export interface PlanPoint {
  at: number;
  windows: { label: string; pct: number; resetsAt?: number }[];
}

export interface TurnTokens {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  /** Null when the provider doesn't report it separately (Claude): unknown, never 0. */
  reasoning: number | null;
}

export interface TurnRecord {
  v: 1;
  turnId: string;
  workerId: string;
  provider: string | null;
  /** The account it ran on; null for the office's own. */
  account: string | null;
  /** The floor (an Icathos district). */
  district: string | null;
  /** The running queue task it served when the turn started; null when none. */
  taskId: string | null;
  /** False when the office couldn't tell (no task resolver): never read as "no task". */
  taskKnown: boolean;
  startedAt: number;
  endedAt: number;
  tokens: TurnTokens | null;
  model: string | null;
  costUsdEstimate: number | null;
  costKnown: boolean;
  planAt: { start: PlanPoint | null; end: PlanPoint | null };
  outcome: Outcome;
}

export interface PlanReadingRecord {
  v: 1;
  provider: string;
  /** Whose plan; null for the office's own. */
  account: string | null;
  at: number;
  windows: PlanPoint['windows'];
}

/** Where a worker is and what it serves now: its floor and its running queue task. */
export type PlaceOf = (workerId: string) => { district: string | null; taskId: string | null } | undefined;

/** The worker, as the turn ledger sees it: its record and the account it runs on. */
export interface TurnWorker {
  info: Pick<WorkerInfo, 'id' | 'kind' | 'provider' | 'status' | 'usage'>;
  owner?: string;
  /** Hired in this office run, its session started from nothing (not restored from workers.json). */
  newSession?: boolean;
}

const month = (ms: number) => new Date(ms).toISOString().slice(0, 7);
const monthsAgo = (ms: number, n: number) => {
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1)).toISOString().slice(0, 7);
};

/** Appends one JSON line to this month's file of `prefix`; never throws (a full disk must not stop work). */
function append(dir: string, prefix: string, at: number, line: object): boolean {
  try {
    appendFileSync(path.join(dir, `${prefix}-${month(at)}.jsonl`), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** The lines of every kept month file of `prefix`, oldest month first; older files are removed. */
function loadLines(dir: string, prefix: string, now: number): unknown[] {
  const keepFrom = monthsAgo(now, RETAIN_MONTHS);
  const out: unknown[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.jsonl')).sort();
  } catch {
    return out;
  }
  for (const f of files) {
    const m = f.slice(prefix.length + 1, -'.jsonl'.length);
    if (!/^\d{4}-\d{2}$/.test(m)) continue;
    if (m < keepFrom) {
      try { rmSync(path.join(dir, f)); } catch { /* kept until next time */ }
      continue;
    }
    let text = '';
    try { text = readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      try { out.push(JSON.parse(l)); } catch { /* a torn last line */ }
    }
  }
  return out;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function pointOf(l: PlanLimits | null | undefined): PlanPoint | null {
  if (!l || !finite(l.at) || !l.at || !Array.isArray(l.windows) || !l.windows.length) return null;
  const windows = l.windows
    .filter((w) => w && typeof w.label === 'string' && finite(w.pct))
    .map((w) => ({ label: w.label.slice(0, 40), pct: w.pct, ...(finite(w.resetsAt) ? { resetsAt: w.resetsAt } : {}) }));
  return windows.length ? { at: l.at, windows } : null;
}

// ── Plan readings ───────────────────────────────────────────────────────────────

export class PlanReadings {
  private recent = new Map<string, PlanReadingRecord[]>();

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {
    const cutoff = this.now() - READINGS_KEEP_MS;
    for (const r of loadLines(dir, 'usage-limits', this.now())) {
      const rec = r as PlanReadingRecord;
      if (rec?.v !== 1 || typeof rec.provider !== 'string' || !finite(rec.at) || rec.at < cutoff || !Array.isArray(rec.windows)) continue;
      this.keep(rec);
    }
  }

  /** A reader's new answer for `provider` on `account` (null: the office's own). Only real readings with windows are kept. */
  record(provider: string, account: string | null, limits: PlanLimits | null | undefined): void {
    const p = pointOf(limits);
    if (!p) return;
    const last = this.latest(provider, account);
    if (last && last.at === p.at) return; // the same answer again
    const rec: PlanReadingRecord = { v: 1, provider, account, at: p.at, windows: p.windows };
    this.keep(rec);
    append(this.dir, 'usage-limits', p.at, rec);
  }

  latest(provider: string, account: string | null): PlanPoint | null {
    const list = this.recent.get(key(provider, account));
    const r = list?.[list.length - 1];
    return r ? { at: r.at, windows: r.windows } : null;
  }

  /** The kept readings since `sinceMs`, oldest first (for "today" and the week after a restart). */
  since(provider: string, account: string | null, sinceMs: number): PlanPoint[] {
    return (this.recent.get(key(provider, account)) ?? []).filter((r) => r.at >= sinceMs).map((r) => ({ at: r.at, windows: r.windows }));
  }

  private keep(rec: PlanReadingRecord): void {
    const k = key(rec.provider, rec.account);
    const cutoff = this.now() - READINGS_KEEP_MS;
    const list = [...(this.recent.get(k) ?? []), rec].filter((r) => r.at >= cutoff).sort((a, b) => a.at - b.at);
    this.recent.set(k, list);
  }
}

const key = (provider: string, account: string | null) => `${provider}\u0000${account ?? ''}`;

// ── Turns ───────────────────────────────────────────────────────────────────────

interface OpenTurn {
  turnId: string;
  workerId: string;
  provider: string | null;
  account: string | null;
  district: string | null;
  taskId: string | null;
  taskKnown: boolean;
  startedAt: number;
  usage: Usage | null;
  plan: PlanPoint | null;
  /** Set once the turn has ended and waits for its last scan (kept on disk, so a stop then never loses it). */
  endedAt?: number;
  outcome?: Outcome;
}

const BUSY: readonly WorkerStatus[] = ['working', 'needs_input'];
const outcomeOf = (s: WorkerStatus): Outcome => (s === 'done' ? 'done' : s === 'idle' ? 'stopped' : 'crashed');

/**
 * Where a brand-new session starts: nothing logged yet is a known 0, not an unknown. Only for a worker hired in
 * this office run (`TurnWorker.newSession`), never for one restored with no saved totals (unknown, `null`).
 */
export const FRESH_START: Usage = Object.freeze({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0, calls: 0 });

/**
 * The turn's token change, or null when either end is unknown, still loading (`incomplete`), or a total went
 * down (a new session). `reasoning` is null when the end doesn't report it (Claude reports none separately).
 */
export function turnTokens(start: Usage | null | undefined, end: Usage | null | undefined): TurnTokens | null {
  if (!start || !end || start.incomplete || end.incomplete) return null;
  const counts = {
    input: end.input - start.input,
    cachedInput: end.cacheRead - start.cacheRead,
    cacheWrite: end.cacheWrite - start.cacheWrite,
    output: end.output - start.output,
  };
  const reasoning = end.reasoning === undefined ? null : end.reasoning - (start.reasoning ?? 0);
  const all = reasoning === null ? Object.values(counts) : [...Object.values(counts), reasoning];
  return all.every((n) => finite(n) && n >= 0) ? { ...counts, reasoning } : null;
}

export class TurnLedger {
  /** Where a worker is and what it serves; set by the office (services.ts). Unset: tasks are unknown. */
  placeOf: PlaceOf | null = null;
  private open = new Map<string, OpenTurn>();
  /** Ended turns waiting SETTLE_MS for their last scan, by worker: each one's `finish`. */
  private settling = new Map<string, { t: OpenTurn; finish: () => void }>();
  /** Each worker with an open turn, as the manager last handed it over (for `forget`). */
  private workers = new Map<string, TurnWorker>();
  private written = new Set<string>();
  private readonly openFile: string;

  constructor(
    private readonly dir: string,
    private readonly readings: PlanReadings,
    private readonly now: () => number = Date.now,
    private readonly settleMs = SETTLE_MS,
  ) {
    this.openFile = path.join(dir, 'usage-turns-open.json');
    for (const r of loadLines(dir, 'usage-turns', this.now())) if ((r as TurnRecord)?.v === 1 && typeof (r as TurnRecord).turnId === 'string') this.written.add((r as TurnRecord).turnId);
    let ended = false;
    try {
      const saved = existsSync(this.openFile) ? (JSON.parse(readFileSync(this.openFile, 'utf8')) as OpenTurn[]) : [];
      for (const t of Array.isArray(saved) ? saved : []) {
        if (!t || typeof t.turnId !== 'string' || typeof t.workerId !== 'string' || !finite(t.startedAt) || this.written.has(t.turnId)) continue;
        // Ended just before the office stopped, its last scan unread: recorded now, its usage unknown (never 0).
        if (finite(t.endedAt) && t.outcome) {
          this.record(t, undefined, null, t.endedAt, t.outcome);
          ended = true;
        } else this.open.set(t.workerId, t);
      }
    } catch { /* an unreadable file: those turns are lost, said nowhere as 0 */ }
    if (ended) this.saveOpen();
  }

  /** The manager, about to change a worker's status (its record still has the old one). */
  status(w: TurnWorker, next: WorkerStatus): void {
    if (w.info.kind !== 'agent') return;
    const prev = w.info.status;
    const id = w.info.id;
    if (next === 'working' && !BUSY.includes(prev)) {
      // The last turn, still waiting for its scan, ends with the totals as they are now: the new turn's start.
      this.settling.get(id)?.finish();
      // A turn left open (the office stopped, or its process died before it came to rest) ends here.
      const stale = this.open.get(id);
      if (stale) this.close(w, stale, 'crashed', false); // its end is now, before the new turn adds anything
      this.begin(w);
    } else if (!BUSY.includes(next)) {
      const t = this.open.get(id);
      // Mid-turn, it ends with the status it comes to. Not mid-turn (restored offline, starting again), a turn
      // still open is one its process took with it: it ends now, as crashed.
      if (t) this.close(w, t, BUSY.includes(prev) ? outcomeOf(next) : 'crashed', BUSY.includes(prev));
    }
  }

  /** The worker left the office (sent home, fired): a turn it was on ends now, as stopped. */
  forget(workerId: string): void {
    this.settling.get(workerId)?.finish();
    const t = this.open.get(workerId);
    if (t) this.close(this.workers.get(workerId), t, 'stopped', false);
    this.workers.delete(workerId);
  }

  /** The office is stopping: every ended turn is written now with the totals it has; open ones stay on disk. */
  flush(): void {
    for (const s of [...this.settling.values()]) s.finish();
    this.saveOpen();
  }

  /** Turns started and not yet recorded (for tests and the office's own checks). */
  openTurns(): string[] {
    return [...this.open.values(), ...[...this.settling.values()].map((s) => s.t)].map((t) => t.turnId);
  }

  private begin(w: TurnWorker): void {
    const at = this.now();
    const account = w.owner ?? null;
    const provider = w.info.provider ?? null;
    const place = this.placeOf?.(w.info.id);
    const t: OpenTurn = {
      turnId: `${w.info.id}-${at}-${randomBytes(3).toString('hex')}`,
      workerId: w.info.id, provider, account,
      district: place?.district ?? null, taskId: place?.taskId ?? null, taskKnown: !!this.placeOf && !!place,
      startedAt: at, usage: w.info.usage ? { ...w.info.usage } : w.newSession ? { ...FRESH_START } : null,
      plan: provider ? this.readings.latest(provider, account) : null,
    };
    w.newSession = false; // the known 0 is its first turn's only: a later session switch (Codex, OpenCode) may resume one with totals
    this.open.set(w.info.id, t);
    this.workers.set(w.info.id, w);
    this.saveOpen();
  }

  /** Ends a turn now; its usage is read once the last scan is in (`settle`: SETTLE_MS later), then it is written. */
  private close(w: TurnWorker | undefined, t: OpenTurn, outcome: Outcome, settle = true): void {
    this.open.delete(t.workerId);
    const endedAt = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (this.settling.get(t.workerId)?.t === t) this.settling.delete(t.workerId);
      if (timer) clearTimeout(timer);
      timer = undefined;
      this.record(t, w?.info.usage, t.provider ? this.readings.latest(t.provider, t.account) : null, endedAt, outcome);
      this.saveOpen();
    };
    if (!settle || this.settleMs <= 0) return finish();
    this.settling.set(t.workerId, { t: Object.assign(t, { endedAt, outcome }), finish });
    this.saveOpen();
    timer = setTimeout(finish, this.settleMs);
    timer.unref?.();
  }

  /** Writes one finished turn (`end`: the totals at its end, `planEnd`: the reading then; undefined or null: unknown). */
  private record(t: OpenTurn, end: Usage | undefined, planEnd: PlanPoint | null, endedAt: number, outcome: Outcome): boolean {
    const tokens = turnTokens(t.usage, end);
    // Cost is an estimate the office keeps for Claude only; Codex reports none (unknown, never $0).
    const priced = tokens !== null && t.provider === 'claude' && end?.costKnown !== false && t.usage?.costKnown !== false;
    const cost = priced && end && t.usage ? end.cost - t.usage.cost : null;
    return this.write({
      v: 1, turnId: t.turnId, workerId: t.workerId, provider: t.provider, account: t.account, district: t.district,
      taskId: t.taskId, taskKnown: t.taskKnown, startedAt: t.startedAt, endedAt,
      tokens, model: end?.model ?? null,
      costUsdEstimate: cost !== null && finite(cost) && cost >= 0 ? cost : null,
      costKnown: cost !== null && finite(cost) && cost >= 0,
      planAt: { start: t.plan, end: planEnd },
      outcome,
    });
  }

  private write(r: TurnRecord): boolean {
    if (this.written.has(r.turnId)) return false;
    if (!append(this.dir, 'usage-turns', r.endedAt, r)) return false;
    this.written.add(r.turnId);
    return true;
  }

  private saveOpen(): void {
    try {
      writeFileSync(this.openFile, JSON.stringify([...this.open.values(), ...[...this.settling.values()].map((s) => s.t)]), { mode: 0o600 });
    } catch { /* kept in memory; written next time */ }
  }
}
