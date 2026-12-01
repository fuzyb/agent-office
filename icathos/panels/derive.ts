// Facts the panels derive from a snapshot. Pure, no DOM. Nothing here invents a number: every
// count is a count of things in the snapshot, and anything the contract does not carry is left out.
import type { DistrictId, Snapshot, Task, Worker } from './contract.js';
import { titleCase } from './format.js';

export interface DistrictView {
  id: DistrictId;
  name: string;
  /** True only when the district has workers and every one of them reports `paused`. */
  paused: boolean;
  workers: number;
  tasksDone: number;
  tasksTotal: number;
}

/** Districts named by any worker or task, busiest first (workers not paused), then by name. */
export function districtViews(s: Snapshot): DistrictView[] {
  const ids = new Set<DistrictId>();
  for (const w of s.workers) if (w.district) ids.add(w.district);
  for (const t of s.tasks) if (t.district) ids.add(t.district);
  const views = [...ids].map((id): DistrictView => {
    const ws = s.workers.filter((w) => w.district === id);
    const ts = s.tasks.filter((t) => t.district === id);
    return {
      id,
      name: titleCase(id),
      paused: ws.length > 0 && ws.every((w) => w.state === 'paused'),
      workers: ws.length,
      tasksDone: ts.filter((t) => t.column === 'done').length,
      tasksTotal: ts.length,
    };
  });
  const active = (d: DistrictView) => (d.paused || d.workers === 0 ? 1 : 0);
  return views.sort((a, b) => active(a) - active(b) || b.workers - a.workers || a.name.localeCompare(b.name));
}

export type ApprovalKind = 'merge' | 'decision';

export interface ApprovalItem {
  kind: ApprovalKind;
  /** The task it concerns, when there is one. */
  task: Task | null;
  /** The worker waiting on the owner, when there is one. */
  worker: Worker | null;
  title: string;
  /** Plain words from the data: the blocker's text, or the task's column. */
  reason: string;
}

/**
 * What needs the owner, from what the contract has today (it has no approvals model yet):
 * - every task in "Ready to merge";
 * - every task with a `needs-owner` blocker;
 * - every worker with a `needs-owner` blocker whose task is not already listed.
 */
export function approvalItems(s: Snapshot): ApprovalItem[] {
  const out: ApprovalItem[] = [];
  const seen = new Set<string>();
  for (const t of s.tasks) {
    const ownerBlock = t.blockers.find((b) => b.kind === 'needs-owner');
    if (t.column !== 'ready-to-merge' && !ownerBlock) continue;
    seen.add(t.id);
    out.push({
      kind: t.column === 'ready-to-merge' ? 'merge' : 'decision',
      task: t,
      worker: s.workers.find((w) => w.id === t.ownerWorkerId) ?? null,
      title: t.title,
      reason: ownerBlock ? ownerBlock.text : 'Ready to merge',
    });
  }
  for (const w of s.workers) {
    if (w.blocker?.kind !== 'needs-owner' || (w.taskId && seen.has(w.taskId))) continue;
    out.push({ kind: 'decision', task: s.tasks.find((t) => t.id === w.taskId) ?? null, worker: w, title: w.blocker.text, reason: w.blocker.text });
  }
  return out;
}
