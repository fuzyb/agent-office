// What the Task board shows, worked out from the snapshot only. Pure, no DOM, never writes to the
// snapshot. Every card is a task from the feed: its owner unit, steps done out of planned, its PR and
// its checks. A fact the feed lacks is said as such ("No owner", "No progress reported", "No PR yet",
// "Checks unknown"), never guessed. No worker state is shown here, so nothing can read "paused".
import type { ReadonlySnapshot } from '../api/events.js';
import type { DistrictId, Provider, TaskColumn, WorkerId } from '../api/model.js';
import { CHECKS, COLUMNS, DISTRICT_BAR_LABEL, type CheckTone } from './labels.js';

export const ALL = 'all';

export interface TabView {
  id: DistrictId | typeof ALL;
  name: string;
  count: number;
}

export interface CardView {
  id: string;
  title: string;
  /** The owner unit, when the task names one the snapshot has. */
  owner: { id: WorkerId; name: string; provider: Provider } | null;
  /** "Builder 2", "No owner", or "Owner not in the snapshot". */
  ownerText: string;
  /** "3 of 5 steps done · Lighting", or "No progress reported". */
  steps: string;
  /** 0..100, or null when progress wasn't reported (an empty, hatched bar). */
  pct: number | null;
  /** "PR #1 · example/fixture", or "No PR yet". */
  pr: string;
  checks: { text: string; tone: CheckTone };
  /** The first blocker's words, if the task has one. */
  blocker: string | null;
}

export interface ColumnView {
  id: TaskColumn;
  name: string;
  cards: CardView[];
}

export interface BoardView {
  tabs: TabView[];
  selected: TabView['id'];
  /** "Icathos" or "All districts". */
  scopeName: string;
  /** Task completion for the selected tab: "0 / 5", labelled "tasks done / total". */
  progress: { value: string; label: string; pct: number | null };
  columns: ColumnView[];
}

function titleCase(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/** District tabs from the tasks' districts (most tasks first, then by name), then "All". */
export function boardTabs(s: ReadonlySnapshot): TabView[] {
  const counts = new Map<DistrictId, number>();
  for (const t of s.tasks) if (t.district) counts.set(t.district, (counts.get(t.district) ?? 0) + 1);
  const tabs = [...counts]
    .map(([id, count]): TabView => ({ id, name: titleCase(id), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return [...tabs, { id: ALL, name: 'All', count: s.tasks.length }];
}

function card(s: ReadonlySnapshot, t: ReadonlySnapshot['tasks'][number]): CardView {
  const w = t.ownerWorkerId ? s.workers.find((x) => x.id === t.ownerWorkerId) : undefined;
  const p = t.progress;
  const planned = p && Number.isFinite(p.planned) && p.planned > 0 && Number.isFinite(p.done);
  return {
    id: t.id,
    title: t.title,
    owner: w ? { id: w.id, name: w.name, provider: w.provider } : null,
    ownerText: w ? w.name : t.ownerWorkerId ? 'Owner not in the snapshot' : 'No owner',
    steps: planned ? `${p.done} of ${p.planned} steps done${p.label ? ` · ${p.label}` : ''}` : 'No progress reported',
    pct: planned ? Math.max(0, Math.min(100, Math.round((p.done / p.planned) * 100))) : null,
    pr: t.pr ? `PR #${t.pr.number} · ${t.pr.repo}` : 'No PR yet',
    checks: CHECKS[t.checks] ?? CHECKS.unknown,
    blocker: t.blockers[0]?.text ?? null,
  };
}

/** The board for one tab (a district id, or "all"). An unknown tab falls back to the first one. */
export function boardView(s: ReadonlySnapshot, selected: string | null): BoardView {
  const tabs = boardTabs(s);
  const tab = tabs.find((t) => t.id === selected) ?? tabs[0];
  const tasks = tab.id === ALL ? s.tasks : s.tasks.filter((t) => t.district === tab.id);
  const done = tasks.filter((t) => t.column === 'done').length;
  return {
    tabs,
    selected: tab.id,
    scopeName: tab.id === ALL ? 'All districts' : tab.name,
    progress: {
      value: tasks.length ? `${done} / ${tasks.length}` : 'no tasks yet',
      label: DISTRICT_BAR_LABEL,
      pct: tasks.length ? Math.round((done / tasks.length) * 100) : null,
    },
    columns: COLUMNS.map((c) => ({ id: c.id, name: c.name, cards: tasks.filter((t) => t.column === c.id).map((t) => card(s, t)) })),
  };
}
