// The morning rundown and the evening wrap-up, composed from the v1 snapshot and the track
// stream by one pure function, so every screen (and a phone) shows the same briefing.
//
// Nothing is invented: a fact the feeds do not carry is listed in `unknowns` in plain words
// ("not in the feed yet"), and an empty list where the feed is missing never reads as "none".

import type { ReadonlySnapshot } from './events.js';
import type { BlockerKind, DataOrigin, DistrictId, Iso, Progress, Provider, TaskColumn, TaskId, WorkerId } from './model.js';
import type { DeepReadonly } from './own.js';
import type { ReadonlyTrackSnapshot } from './track.js';
import { assertTimeZone, describeWindow, startOfLocalDay, type WindowStatus } from './usage.js';

export type RundownKind = 'morning' | 'evening';

export interface RundownWindow {
  from: Iso;
  to: Iso;
  timeZone: string;
}

export interface RundownShipped {
  title: string;
  repo: string | null;
  number: number | null;
  district: DistrictId | null;
  at: Iso;
  atApproximate: boolean;
}

export interface RundownTask {
  taskId: TaskId;
  title: string;
  district: DistrictId | null;
  column: TaskColumn;
  ownerWorkerId: WorkerId | null;
  ownerName: string | null;
  /** `null`: no progress reported (shown as such, never 0%). */
  progress: DeepReadonly<Progress> | null;
}

export interface RundownBlocked {
  workerId: WorkerId | null;
  taskId: TaskId | null;
  /** The unit's name or the task's title. */
  title: string;
  kind: BlockerKind;
  text: string;
  since: Iso;
}

export interface RundownNeedsYou {
  workerId: WorkerId;
  name: string;
  /** What it needs, when reported. */
  text: string | null;
  since: Iso;
}

export interface RundownUsage {
  provider: Provider;
  window: 'session' | 'weekly';
  status: WindowStatus;
  /** 100 − used, for a `fresh` or `stale` reading; `null` otherwise (shown as unknown, never 100%). */
  leftPct: number | null;
  resetsAt: Iso | null;
}

export interface Rundown {
  kind: RundownKind;
  window: RundownWindow;
  generatedAt: Iso;
  /** `fixture` when either input is fixture data; the label says which. */
  origin: DataOrigin;
  shipped: RundownShipped[];
  inProgress: RundownTask[];
  blocked: RundownBlocked[];
  needsYou: RundownNeedsYou[];
  usage: RundownUsage[];
  /** What the briefing cannot say, in plain words. */
  unknowns: string[];
}

const HOUR = 60 * 60 * 1000;
const ACTIVE: readonly TaskColumn[] = ['in-progress', 'in-review', 'ready-to-merge'];

/**
 * The window a rundown covers, in the owner's zone: the morning rundown runs from 18:00 the
 * previous local day ("overnight"), the evening wrap-up from local midnight ("today"), both up
 * to `nowMs`. `since` overrides the start (for example the last wrap-up actually read).
 */
export function rundownWindow(kind: RundownKind, nowMs: number, timeZone: string, since?: number): RundownWindow {
  assertTimeZone(timeZone);
  const midnight = startOfLocalDay(nowMs, timeZone);
  // Clocks change at 02:00 local, never between 18:00 and midnight, so this is 18:00 yesterday.
  const from = since ?? (kind === 'morning' ? midnight - 6 * HOUR : midnight);
  return { from: new Date(from).toISOString(), to: new Date(nowMs).toISOString(), timeZone };
}

export interface ComposeRundownInput {
  kind: RundownKind;
  snapshot: ReadonlySnapshot;
  /** `null` when the track stream is not available (a v1-only server). */
  track: ReadonlyTrackSnapshot | null;
  nowMs: number;
  timeZone: string;
  since?: number;
}

export function composeRundown(input: ComposeRundownInput): Rundown {
  const { kind, snapshot, track, nowMs, timeZone } = input;
  const window = rundownWindow(kind, nowMs, timeZone, input.since);
  const from = Date.parse(window.from);
  const unknowns: string[] = [];
  const workers = new Map(snapshot.workers.map((w) => [w.id, w]));

  // Shipped
  let shipped: RundownShipped[] = [];
  if (!track) unknowns.push('What shipped: the Stage 3 feed is not available from this office.');
  else if (!track.feeds.shipped) unknowns.push('What shipped: not in the feed yet.');
  else {
    shipped = track.shipped
      .filter((s) => { const at = Date.parse(s.at); return at >= from && at <= nowMs; })
      .map((s) => ({ title: s.title, repo: s.repo, number: s.number, district: s.district, at: s.at, atApproximate: s.atApproximate }));
    if (shipped.some((s) => s.atApproximate)) unknowns.push('Some merge times are approximate (the last update of the pull request).');
  }

  // In progress
  const inProgress: RundownTask[] = snapshot.tasks
    .filter((t) => ACTIVE.includes(t.column))
    .map((t) => ({
      taskId: t.id, title: t.title, district: t.district, column: t.column, ownerWorkerId: t.ownerWorkerId,
      ownerName: t.ownerWorkerId ? workers.get(t.ownerWorkerId)?.name ?? null : null, progress: t.progress,
    }));
  const noProgress = inProgress.filter((t) => t.progress === null).length;
  if (noProgress > 0) unknowns.push(`${noProgress} task${noProgress === 1 ? ' has' : 's have'} no progress reported.`);

  // Blocked (not on the owner: that is "needs you") and needs you
  const blocked: RundownBlocked[] = [];
  const needsYou: RundownNeedsYou[] = [];
  for (const w of snapshot.workers) {
    if (w.state === 'needs-you') {
      needsYou.push({ workerId: w.id, name: w.name, text: w.blocker?.text ?? null, since: w.blocker?.since ?? w.stateSince });
    } else if (w.blocker && w.blocker.kind !== 'needs-owner') {
      blocked.push({ workerId: w.id, taskId: w.taskId, title: w.name, kind: w.blocker.kind, text: w.blocker.text, since: w.blocker.since });
    }
  }
  for (const t of snapshot.tasks) {
    if (t.column === 'done') continue;
    for (const b of t.blockers) {
      if (b.kind === 'needs-owner') continue;
      if (blocked.some((x) => x.text === b.text && (x.taskId === t.id || (t.ownerWorkerId !== null && x.workerId === t.ownerWorkerId)))) continue;
      blocked.push({ workerId: t.ownerWorkerId, taskId: t.id, title: t.title, kind: b.kind, text: b.text, since: b.since });
    }
  }

  // Usage left
  const usage: RundownUsage[] = [];
  for (const u of snapshot.usage) {
    for (const name of ['session', 'weekly'] as const) {
      const r = describeWindow(u[name], nowMs, u.staleAfterMs);
      usage.push({ provider: u.provider, window: name, status: r.status, leftPct: r.usedPct === null ? null : Math.max(0, 100 - r.usedPct), resetsAt: r.resetsAt });
      if (r.status === 'unknown') unknowns.push(`${u.provider === 'claude' ? 'Claude' : 'Codex'} ${name} usage: not reported.`);
    }
  }

  const fixture = snapshot.origin.kind === 'fixture' ? snapshot.origin : track?.origin.kind === 'fixture' ? track.origin : null;
  return {
    kind,
    window,
    generatedAt: new Date(nowMs).toISOString(),
    origin: fixture ? { kind: 'fixture', label: fixture.label } : { kind: 'live', label: snapshot.origin.label },
    shipped,
    inProgress,
    blocked,
    needsYou,
    usage,
    unknowns,
  };
}
