// TEMPORARY SHIM of the Backend desk's API contract (icathos/api/, PR #21).
//
// The panels must import the contract's types, never redefine them. PR #21 is not merged yet, so
// `icathos/api/` does not exist on main and cannot be imported. Until it lands, this file carries
// the SAME shapes, copied without change from PR #21's head 7f91640585863d4602e312fb9119ac0f81740dff
// (api/model.ts, `describeWindow` from api/usage.ts, and the command shapes from api/protocol.ts).
// It is UNAPPROVED material, and #21 is being revised after review: the panels rely on these shapes
// only, not on #21's current behaviour, and guard the data themselves (see usage-view.ts).
//
// When #21 merges, this file is replaced by re-exports, and nothing else in the panels changes:
//
//   export * from '../api/model.js';
//   export { describeWindow, type WindowReadout, type WindowStatus } from '../api/usage.js';
//   export type { SyncStatus } from '../api/client.js';
//
// Never add a field here that the contract lacks. A contract need goes to the Claude Chief, who
// passes it to the Backend desk (see panels/README.md, "Contract needs").

export const API_VERSION = 1 as const;

export type Iso = string;
export type WorkerId = string;
export type TaskId = string;
export type DistrictId = string;
export type Provider = 'claude' | 'codex';

export type WorkerState = 'starting' | 'working' | 'needs-you' | 'done' | 'idle' | 'paused' | 'unknown';

export type FactSource = 'hook' | 'command' | 'office' | 'provider' | 'fixture';

export type BlockerKind = 'needs-owner' | 'waiting-on-worker' | 'environment' | 'checks' | 'other';

export interface Blocker {
  kind: BlockerKind;
  text: string;
  since: Iso;
  waitingOn: WorkerId | null;
}

export interface Worker {
  id: WorkerId;
  name: string;
  role: string;
  provider: Provider;
  district: DistrictId | null;
  taskId: TaskId | null;
  state: WorkerState;
  stateSince: Iso;
  stateSource: FactSource;
  blocker: Blocker | null;
  lastMessage: string | null;
  hiredAt: Iso;
}

export type TaskColumn = 'todo' | 'in-progress' | 'in-review' | 'ready-to-merge' | 'done';

export interface Progress {
  done: number;
  planned: number;
  label: string | null;
}

export type ChecksState = 'passing' | 'failing' | 'pending' | 'none' | 'unknown';

export interface Task {
  id: TaskId;
  title: string;
  district: DistrictId | null;
  column: TaskColumn;
  ownerWorkerId: WorkerId | null;
  progress: Progress | null;
  pr: { repo: string; number: number } | null;
  checks: ChecksState;
  blockers: Blocker[];
  updatedAt: Iso;
}

export type UsageSourceKind = 'provider' | 'fixture' | 'none';

export interface UsageSource {
  kind: UsageSourceKind;
  label: string;
}

export interface UsageWindow {
  usedPct: number | null;
  resetsAt: Iso | null;
  observedAt: Iso | null;
  source: UsageSource;
}

export interface TodayShare {
  usedPctOfWeekly: number | null;
  dayStart: Iso;
  timeZone: string;
  baselineObservedAt: Iso | null;
  partial: boolean;
  resetCrossed: boolean;
  unknownReason: string | null;
}

export interface ProviderUsage {
  provider: Provider;
  session: UsageWindow;
  weekly: UsageWindow;
  today: TodayShare;
  staleAfterMs: number;
}

export interface DataOrigin {
  kind: 'fixture' | 'live';
  label: string;
}

export interface Snapshot {
  apiVersion: typeof API_VERSION;
  epoch: string;
  seq: number;
  generatedAt: Iso;
  origin: DataOrigin;
  workers: Worker[];
  tasks: Task[];
  usage: ProviderUsage[];
}

/** From api/client.ts. */
export type SyncStatus = 'connecting' | 'live' | 'resyncing';

// ── From api/protocol.ts (unchanged): the unit card's commands ──────────────
// After #21: export type { Command, CommandResult, CommandErrorCode } from '../api/protocol.js';

export type Command =
  | { type: 'worker.pause'; workerId: WorkerId }
  | { type: 'worker.resume'; workerId: WorkerId }
  | { type: 'worker.send-home'; workerId: WorkerId }
  | { type: 'worker.talk'; workerId: WorkerId; text: string }
  | { type: 'worker.assign'; workerId: WorkerId; taskId: TaskId };

export type CommandErrorCode = 'invalid' | 'unknown-worker' | 'unknown-task' | 'invalid-transition' | 'busy' | 'not-available';

export type CommandResult = { ok: true; seq: number } | { ok: false; code: CommandErrorCode; message: string };

// ── From api/usage.ts (unchanged) ────────────────────────────────────────────

export type WindowStatus = 'fresh' | 'stale' | 'reset' | 'unknown';

export interface WindowReadout {
  status: WindowStatus;
  usedPct: number | null;
  ageMs: number | null;
  resetsAt: Iso | null;
}

export function describeWindow(w: UsageWindow, nowMs: number, staleAfterMs: number): WindowReadout {
  const observed = w.observedAt ? Date.parse(w.observedAt) : NaN;
  if (w.usedPct === null || !Number.isFinite(observed)) {
    return { status: 'unknown', usedPct: null, ageMs: null, resetsAt: w.resetsAt };
  }
  const ageMs = Math.max(0, nowMs - observed);
  const resets = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (Number.isFinite(resets) && resets <= nowMs) {
    return { status: 'reset', usedPct: null, ageMs, resetsAt: w.resetsAt };
  }
  return { status: ageMs > staleAfterMs ? 'stale' : 'fresh', usedPct: w.usedPct, ageMs, resetsAt: w.resetsAt };
}
