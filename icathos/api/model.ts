// Icathos read model: the one authoritative state that feeds both the map and the board.
//
// Owned by the Backend desk (icathos/api/, icathos/server/). The Scene desk consumes it and
// must not redefine it; ask the Backend desk for changes so both sides move together.
//
// Rules this file encodes:
// - A fact we do not have is `null` (or an explicit "unknown" value), never a guess or a default.
// - Every visible worker state is a reported state; nothing here is animation-only.
// - Usage numbers are DISPLAY ONLY. Nothing in Icathos enforces budgets or spending from them.
//
// This module is pure TypeScript with no Node or DOM imports, so the browser renderer, the
// Electron main process and the Node server can all import it.

/** Bumped on any breaking change to the snapshot, event or command shapes. */
export const API_VERSION = 1 as const;

/** ISO-8601 UTC timestamp, e.g. "2026-12-01T17:30:00.000Z". */
export type Iso = string;

export type WorkerId = string;
export type TaskId = string;
export type DistrictId = string;

export type Provider = 'claude' | 'codex';

/**
 * A worker's state, as reported by its CLI's lifecycle hooks (or, in a fixture, as labelled).
 *
 * - `starting`: hired, its CLI has not reported a turn yet.
 * - `working`: a turn is running right now.
 * - `needs-you`: blocked on the owner (a permission prompt, a question, an approval).
 * - `done`: its last turn finished and it has reported its assignment complete.
 * - `idle`: at its station between turns, not blocked and not done.
 * - `paused`: paused by the owner; it takes no turns until resumed.
 * - `unknown`: no trustworthy report (hooks silent, office restarted, report too old).
 *   The renderer must not show `unknown` as busy.
 */
export type WorkerState = 'starting' | 'working' | 'needs-you' | 'done' | 'idle' | 'paused' | 'unknown';

export const WORKER_STATES: readonly WorkerState[] = [
  'starting', 'working', 'needs-you', 'done', 'idle', 'paused', 'unknown',
];

/** Where a fact came from. `fixture` marks labelled sample data, never live data. */
export type FactSource = 'hook' | 'command' | 'office' | 'provider' | 'fixture';

export type BlockerKind = 'needs-owner' | 'waiting-on-worker' | 'environment' | 'checks' | 'other';

export interface Blocker {
  kind: BlockerKind;
  /** Plain words for the card, e.g. "Reviewer H's sandbox has no network". */
  text: string;
  since: Iso;
  /** The worker it waits on, when `kind` is `waiting-on-worker`. */
  waitingOn: WorkerId | null;
}

export interface Worker {
  id: WorkerId;
  name: string;
  /** Free text from the role file: "chief", "developer", "reviewer", "designer", ... */
  role: string;
  provider: Provider;
  district: DistrictId | null;
  /**
   * The task this worker's turns serve NOW; `null` means no task is linked (shown as such).
   * Link invariant (held by every adapter, checked by `linkProblems`): `worker.taskId === t.id`
   * exactly when `t.ownerWorkerId === worker.id`. A worker has at most one current task and a
   * task at most one current owner. Past ownership is not part of the v1 model.
   */
  taskId: TaskId | null;
  state: WorkerState;
  stateSince: Iso;
  stateSource: FactSource;
  blocker: Blocker | null;
  /** Last thing the worker said, for the unit card and map bubble; `null` if none reported. */
  lastMessage: string | null;
  hiredAt: Iso;
}

export type TaskColumn = 'todo' | 'in-progress' | 'in-review' | 'ready-to-merge' | 'done';

export const TASK_COLUMNS: readonly TaskColumn[] = ['todo', 'in-progress', 'in-review', 'ready-to-merge', 'done'];

/** Steps done out of steps planned. `null` on the task means progress was never reported. */
export interface Progress {
  done: number;
  planned: number;
  /** Optional label for the current step, e.g. "Self-check". */
  label: string | null;
}

export type ChecksState = 'passing' | 'failing' | 'pending' | 'none' | 'unknown';

export interface Task {
  id: TaskId;
  title: string;
  district: DistrictId | null;
  column: TaskColumn;
  /** The worker on this task NOW (the other half of the link invariant on `Worker.taskId`). */
  ownerWorkerId: WorkerId | null;
  progress: Progress | null;
  pr: { repo: string; number: number } | null;
  checks: ChecksState;
  blockers: Blocker[];
  updatedAt: Iso;
}

// ── Usage (display only) ─────────────────────────────────────────────────────

export type UsageSourceKind = 'provider' | 'fixture' | 'none';

export interface UsageSource {
  kind: UsageSourceKind;
  /** Human-readable origin, e.g. "Codex account/rateLimits/read", "Claude Code statusline". */
  label: string;
}

/**
 * One provider limit window as last reported. `usedPct` is the provider's own percentage of
 * that window (0..100), not a computed estimate. A window whose `resetsAt` has passed describes
 * the PREVIOUS window; see `describeWindow` in usage.ts.
 */
export interface UsageWindow {
  usedPct: number | null;
  resetsAt: Iso | null;
  observedAt: Iso | null;
  source: UsageSource;
}

/**
 * Today's share of the weekly limit, in percentage points of the weekly window.
 * This is NOT the weekly usage so far: it is how much of the weekly limit was used since local
 * midnight in `timeZone`, computed from successive weekly readings. See usage.ts for the method.
 */
export interface TodayShare {
  usedPctOfWeekly: number | null;
  /** Local midnight that starts "today", as UTC. */
  dayStart: Iso;
  timeZone: string;
  /** The weekly reading the delta is measured from; `null` when there is none. */
  baselineObservedAt: Iso | null;
  /**
   * The latest reading the delta runs to: the number covers `baselineObservedAt → throughObservedAt`
   * only, so usage after this time is not in it. `null` when there is no value. Use
   * `describeToday` to know whether it is fresh or stale.
   */
  throughObservedAt: Iso | null;
  /**
   * `true` when the baseline is the first reading AFTER midnight, so usage between midnight
   * and that reading is missing and the number is a lower bound.
   */
  partial: boolean;
  /** `true` when a weekly reset happened since the baseline (the delta spans two windows). */
  resetCrossed: boolean;
  /** Why `usedPctOfWeekly` is null, in plain words; `null` when it has a value. */
  unknownReason: string | null;
}

export interface ProviderUsage {
  provider: Provider;
  /** The provider's short window (Claude's and Codex's 5-hour session limit). */
  session: UsageWindow;
  weekly: UsageWindow;
  today: TodayShare;
  /** A reading older than this is stale; the renderer greys it out and says how old it is. */
  staleAfterMs: number;
}

// ── Snapshot ─────────────────────────────────────────────────────────────────

export interface DataOrigin {
  /** `fixture` data must be labelled as such on screen and never counted as Stage 2 evidence. */
  kind: 'fixture' | 'live';
  label: string;
}

export interface Snapshot {
  apiVersion: typeof API_VERSION;
  /** Identifies one server lifetime. A different epoch means sequence numbers restarted. */
  epoch: string;
  /** Sequence number of the last event folded into this snapshot (0 before any event). */
  seq: number;
  generatedAt: Iso;
  origin: DataOrigin;
  /** Sorted by id. */
  workers: Worker[];
  /** Sorted by id. */
  tasks: Task[];
  /** One entry per provider, sorted by provider. */
  usage: ProviderUsage[];
}
