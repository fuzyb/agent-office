// What the side panels show (the districts, the unit card, the chat targets), worked out from the
// snapshot only. Pure, no DOM, never writes to the snapshot.
//
// Until Backend adds the feeds, the panels use the labels both Chiefs agreed (feed-labels.ts): the
// rundown, the team channel and the Approvals count are "not in the feed yet"; district bars are
// "tasks done / total"; usage on the unit card is the provider's, shared by all its workers; a last
// message's age is "unknown".
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { Provider, Task, Worker, WorkerId, WorkerState } from '../api/model.js';
import type { DeepReadonly } from '../api/own.js';
import { districtViews } from './derive.js';
import { DISTRICT_BAR_LABEL, LAST_MESSAGE_AGE, providerUsageLabel } from './feed-labels.js';
import { titleCase } from './format.js';
import { isCardState } from './stage.js';
import { usageViews } from './usage-view.js';

// ── Districts panel ─────────────────────────────────────────────────────────

/**
 * The label the office puts on a task's progress when it is its worker's definition-of-done checklist
 * (Sky's decision F, fuzyb/ai-operations-hq#26 7331868919: progress = items ticked ÷ total).
 */
export const DOD_LABEL = 'Definition of done';

/** The district's progress items: task progress summed over its tasks that report any. */
export const ITEMS_BAR_LABEL = 'progress items done / planned';

export interface DistrictRow {
  id: string;
  name: string;
  /** "2 / 5" (tasks done / total), or "no tasks yet". */
  value: string;
  /** Always "tasks done / total": task completion, never milestone progress. */
  label: string;
  /** 0..100, or null when the district has no tasks (an empty, hatched bar). */
  pct: number | null;
  /**
   * Progress items across the district's tasks (for live tasks, their definition-of-done checklists):
   * "7 / 12", with how many tasks report progress. `null` when no task in it reports any.
   */
  items: { value: string; pct: number; note: string } | null;
}

function districtItems(s: Snapshot, id: string): DistrictRow['items'] {
  const tasks = s.tasks.filter((t) => t.district === id);
  let done = 0;
  let planned = 0;
  let reporting = 0;
  for (const t of tasks) {
    const p = t.progress;
    if (!p || !Number.isFinite(p.done) || !Number.isFinite(p.planned) || p.planned <= 0) continue;
    reporting++;
    done += Math.max(0, Math.min(p.done, p.planned));
    planned += p.planned;
  }
  if (reporting === 0) return null;
  return { value: `${done} / ${planned}`, pct: Math.round((done / planned) * 100), note: `${reporting} of ${tasks.length} task${tasks.length === 1 ? '' : 's'} report progress` };
}

/** Tasks done out of all tasks, per district. Task completion only: no milestone is claimed. */
export function districtRows(s: Snapshot): DistrictRow[] {
  return districtViews(s).map((d) => ({
    id: d.id,
    name: d.name,
    value: d.tasksTotal ? `${d.tasksDone} / ${d.tasksTotal}` : 'no tasks yet',
    label: DISTRICT_BAR_LABEL,
    pct: d.tasksTotal ? Math.round((d.tasksDone / d.tasksTotal) * 100) : null,
    items: districtItems(s, d.id),
  }));
}

// ── Unit card ───────────────────────────────────────────────────────────────

export type ShownState = 'working' | 'needs-you' | 'done' | 'paused' | 'unavailable';

export const STATE_LABEL: Record<ShownState, string> = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  paused: 'Paused',
  unavailable: 'State unavailable',
};

/** What the card says under the name of a paused unit (only when the feed reports it paused). */
export const PAUSED_NOTE = 'Paused by the owner: it takes no new turn until it is resumed.';

/**
 * The card shows working, needs you and done (Stage 2) and paused (Stage 3, from the feed only); every
 * other reported state reads "State unavailable".
 */
export function shownState(s: WorkerState): ShownState {
  return isCardState(s) ? (s as ShownState) : 'unavailable';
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
  /** `PAUSED_NOTE` when the feed reports the unit paused; otherwise null. */
  stateNote: string | null;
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
  /** The last thing the worker said, or null. Shown as a message, never as raw log output. */
  lastMessage: string | null;
  /** What the card says when `lastMessage` is null: that a message is hidden, or that none was reported. */
  lastMessageNote: string;
  /** Always "unknown": the feed has no timestamp on the last message yet. */
  lastMessageAge: string;
  /** "provider usage, shared by all Claude workers". Never "this worker's usage". */
  usageLabel: string;
  /** "session 34% · weekly 16% · today 5%". */
  usage: string;
}

/** The card's words for a message it hides because the panels don't show the worker's state. */
export const MESSAGE_HIDDEN = "Message hidden: its state isn't shown in Stage 2";

/** The pill's title for a state the card doesn't show by name (it never names another state). */
export const UNAVAILABLE_TITLE = "This state isn't one the card shows by name.";
export const NO_MESSAGE = 'No message reported yet.';

function steps(t: DeepReadonly<Task>): { steps: string; pct: number | null } {
  const p = t.progress;
  if (!p || !Number.isFinite(p.done) || !Number.isFinite(p.planned) || p.planned <= 0) return { steps: 'No progress reported', pct: null };
  const pct = Math.max(0, Math.min(100, Math.round((p.done / p.planned) * 100)));
  // A definition-of-done checklist is said as such: items ticked, not steps.
  if (p.label === DOD_LABEL) return { steps: `${p.done} of ${p.planned} definition-of-done items ticked`, pct };
  const label = p.label ? ` · ${p.label}` : '';
  return { steps: `${p.done} of ${p.planned} steps done${label}`, pct };
}

export function unitView(s: Snapshot, id: WorkerId | null, nowMs: number, timeZone: string): UnitView | null {
  const w: DeepReadonly<Worker> | undefined = id ? s.workers.find((x) => x.id === id) : undefined;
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
    ? `session ${u.session.value}${u.session.status === 'stale' ? ` (${u.session.note})` : ''} · weekly ${u.weekly.value} · today ${u.today.value}`
    : 'unknown';
  return {
    id: w.id,
    name: w.name,
    subtitle: `${titleCase(w.role)} · ${provider}`,
    provider: w.provider,
    state,
    stateLabel: STATE_LABEL[state],
    stateTitle: state === 'unavailable' ? UNAVAILABLE_TITLE : `${STATE_LABEL[state]}, reported by ${w.stateSource}.`,
    // Only the feed's `paused` says so: a Pause press never reaches here (stage.ts).
    stateNote: state === 'paused' ? PAUSED_NOTE : null,
    blocker: w.blocker && state !== 'unavailable' ? w.blocker.text : null,
    task,
    // A unit whose state the card doesn't show keeps its words off the card too (they can describe
    // that state). A paused unit's own words are shown: its state is.
    lastMessage: state === 'unavailable' ? null : w.lastMessage,
    // Never claim "no message" when one was hidden (review of #26, finding 3).
    lastMessageNote: state === 'unavailable' && w.lastMessage ? MESSAGE_HIDDEN : NO_MESSAGE,
    lastMessageAge: LAST_MESSAGE_AGE,
    usageLabel: providerUsageLabel(w.provider),
    usage,
  };
}

// ── Chat targets ────────────────────────────────────────────────────────────

/** The Chief the chat bar's "Chief" button talks to: a worker whose role is chief, Claude first. */
export function chiefOf(s: Snapshot): DeepReadonly<Worker> | null {
  const chiefs = s.workers.filter((w) => w.role.toLowerCase() === 'chief');
  return chiefs.find((w) => w.provider === 'claude') ?? chiefs[0] ?? null;
}
