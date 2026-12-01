// What the side panels show (the rundown, the districts, the unit card and the team channel), worked
// out from the snapshot only. Pure, no DOM, never writes to the snapshot.
//
// The contract has no rundown, district, per-worker usage or team-channel model yet, so each view
// shows only what the snapshot can back, and says plainly what isn't reported.
import type { Provider, Snapshot, Task, Worker, WorkerId, WorkerState } from './contract.js';
import { approvalItems, districtViews } from './derive.js';
import { clockTime, localDate, titleCase } from './format.js';
import { isStage2State } from './stage.js';
import { usageViews } from './usage-view.js';

// ── Rundown ──────────────────────────────────────────────────────────────────

export interface RundownView {
  /** "As of 12:30 PM": when the figures were computed, on the owner's clock. */
  asOf: string;
  shippedToday: number;
  inProgress: number;
  blocked: number;
  needYou: number;
  /** One plain sentence about the most pressing thing, from the data. */
  headline: string;
}

/** Things that are blocked on something other than the owner (the owner's are "need you"). */
function blockedItems(s: Snapshot): { text: string; who: string | null }[] {
  const out: { text: string; who: string | null }[] = [];
  const seen = new Set<string>();
  for (const t of s.tasks) {
    const b = t.blockers.find((x) => x.kind !== 'needs-owner');
    if (!b || t.column === 'done') continue;
    seen.add(t.id);
    out.push({ text: b.text, who: s.workers.find((w) => w.id === t.ownerWorkerId)?.name ?? null });
  }
  for (const w of s.workers) {
    if (!w.blocker || w.blocker.kind === 'needs-owner' || (w.taskId && seen.has(w.taskId))) continue;
    out.push({ text: w.blocker.text, who: w.name });
  }
  return out;
}

export function rundownView(s: Snapshot, nowMs: number, timeZone: string): RundownView {
  const today = localDate(nowMs, timeZone);
  const shippedToday = s.tasks.filter((t) => t.column === 'done' && Number.isFinite(Date.parse(t.updatedAt)) && localDate(Date.parse(t.updatedAt), timeZone) === today).length;
  const inProgress = s.tasks.filter((t) => t.column === 'in-progress').length;
  const blocked = blockedItems(s);
  const approvals = approvalItems(s);
  // "Need you": everything in the Approvals tray, plus any worker reporting needs-you that isn't in it.
  const listed = new Set(approvals.map((a) => a.worker?.id).filter(Boolean));
  const extraNeeds = s.workers.filter((w) => w.state === 'needs-you' && !listed.has(w.id));
  const needYou = approvals.length + extraNeeds.length;
  let headline: string;
  if (blocked.length) headline = `Blocked: ${blocked[0].text}${blocked[0].who ? ` (${blocked[0].who})` : ''}.`;
  else if (approvals.length) headline = `Needs you: ${approvals[0].reason}${approvals[0].worker ? ` (${approvals[0].worker.name})` : ''}.`;
  else if (extraNeeds.length) headline = `${extraNeeds[0].name} needs you.`;
  else headline = 'Nothing is blocked and nothing is waiting for you.';
  return { asOf: `As of ${clockTime(nowMs, timeZone)}`, shippedToday, inProgress, blocked: blocked.length, needYou, headline };
}

// ── Districts panel ─────────────────────────────────────────────────────────

export interface DistrictRow {
  id: string;
  name: string;
  /** "2 of 5 tasks done", or "no tasks yet". */
  detail: string;
  /** 0..100, or null when the district has no tasks (an empty, hatched bar). */
  pct: number | null;
}

/** Tasks done out of tasks listed, per district. Milestones aren't in the contract yet, so none is claimed. */
export function districtRows(s: Snapshot): DistrictRow[] {
  return districtViews(s).map((d) => ({
    id: d.id,
    name: d.name,
    detail: d.tasksTotal ? `${d.tasksDone} of ${d.tasksTotal} task${d.tasksTotal === 1 ? '' : 's'} done` : 'no tasks yet',
    pct: d.tasksTotal ? Math.round((d.tasksDone / d.tasksTotal) * 100) : null,
  }));
}

// ── Unit card ───────────────────────────────────────────────────────────────

export type ShownState = 'working' | 'needs-you' | 'done' | 'unavailable';

export const STATE_LABEL: Record<ShownState, string> = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  unavailable: 'State unavailable',
};

/** Stage 2 shows working, needs you and done; every other reported state reads "State unavailable". */
export function shownState(s: WorkerState): ShownState {
  return isStage2State(s) ? (s as ShownState) : 'unavailable';
}

export interface UnitView {
  id: WorkerId;
  name: string;
  /** "Builder · Claude". */
  subtitle: string;
  provider: Provider;
  state: ShownState;
  stateLabel: string;
  stateTitle: string;
  /** The worker's own blocker text, if it reported one. */
  blocker: string | null;
  task: {
    /** The task's title, or why there is none. */
    title: string;
    linked: boolean;
    /** "3 of 5 steps done · Lighting", or "No progress reported". */
    steps: string;
    /** 0..100, or null when progress wasn't reported. */
    pct: number | null;
  };
  /** The last thing the worker said, or null. */
  lastMessage: string | null;
  /** Provider-level usage: the contract has no per-worker usage. */
  usage: string;
}

function steps(t: Task): { steps: string; pct: number | null } {
  const p = t.progress;
  if (!p || !Number.isFinite(p.done) || !Number.isFinite(p.planned) || p.planned <= 0) return { steps: 'No progress reported', pct: null };
  const label = p.label ? ` · ${p.label}` : '';
  return { steps: `${p.done} of ${p.planned} steps done${label}`, pct: Math.max(0, Math.min(100, Math.round((p.done / p.planned) * 100))) };
}

export function unitView(s: Snapshot, id: WorkerId | null, nowMs: number, timeZone: string): UnitView | null {
  const w: Worker | undefined = id ? s.workers.find((x) => x.id === id) : undefined;
  if (!w) return null;
  const state = shownState(w.state);
  const provider = w.provider === 'claude' ? 'Claude' : 'Codex';
  let task: UnitView['task'];
  if (!w.taskId) {
    task = { title: 'No task linked', linked: false, steps: 'No progress reported', pct: null };
  } else {
    const t = s.tasks.find((x) => x.id === w.taskId);
    // A link to a task the snapshot doesn't have is shown as such, never as some other task.
    task = t ? { title: t.title, linked: true, ...steps(t) } : { title: 'Its task is not in the snapshot', linked: false, steps: 'No progress reported', pct: null };
  }
  const u = usageViews(s.usage, nowMs, timeZone).find((v) => v.provider === w.provider);
  const usage = u
    ? `${provider}, all workers: session ${u.session.value}${u.session.status === 'stale' ? ` (${u.session.note})` : ''} · weekly ${u.weekly.value} · today ${u.today.value}`
    : `${provider}: unknown`;
  return {
    id: w.id,
    name: w.name,
    subtitle: `${titleCase(w.role)} · ${provider}`,
    provider: w.provider,
    state,
    stateLabel: STATE_LABEL[state],
    stateTitle: state === 'unavailable' ? 'Stage 2 shows working, needs you and done only.' : `${STATE_LABEL[state]}, reported by ${w.stateSource}.`,
    blocker: w.blocker && state !== 'unavailable' ? w.blocker.text : null,
    task,
    // A unit whose state Stage 2 doesn't show keeps its words off the card too (they can describe
    // that state, e.g. "Paused, work saved"); the team channel leaves them out for the same reason.
    lastMessage: state === 'unavailable' ? null : w.lastMessage,
    usage,
  };
}

// ── Team channel ────────────────────────────────────────────────────────────

export interface ChannelLine {
  workerId: WorkerId;
  name: string;
  provider: Provider;
  text: string;
}

/**
 * The contract has no worker-to-worker messages yet, so the channel shows each unit's latest
 * message (`lastMessage`), for units in a Stage 2 state, most recently changed first.
 */
export function channelLines(s: Snapshot, max = 3): ChannelLine[] {
  return s.workers
    .filter((w) => w.lastMessage && isStage2State(w.state))
    .slice()
    .sort((a, b) => Date.parse(b.stateSince) - Date.parse(a.stateSince) || a.name.localeCompare(b.name))
    .slice(0, max)
    .map((w) => ({ workerId: w.id, name: w.name, provider: w.provider, text: w.lastMessage as string }));
}

// ── Chat targets ────────────────────────────────────────────────────────────

/** The Chief the chat bar's "Chief" button talks to: a worker whose role is chief, Claude first. */
export function chiefOf(s: Snapshot): Worker | null {
  const chiefs = s.workers.filter((w) => w.role.toLowerCase() === 'chief');
  return chiefs.find((w) => w.provider === 'claude') ?? chiefs[0] ?? null;
}
