/*
 * What the Icathos HUD shows, worked out from the office's state and nothing else: each worker's
 * status in the design system's six (HQ #64's DESIGN_SYSTEM.md: working, needs you, blocked, done,
 * idle, unknown), how full a usage gauge is, the order desks are listed in, and the facts the
 * selected-desk panel lists. No DOM and no three.js here, so it's tested on its own (tests/icathos-hud.test.ts).
 */
import type { PlanWindow, WorkerInfo } from '../../../shared/protocol';

/** The design system's statuses. Each has an icon and a word: colour is never the only signal. */
export type HudStatus = 'working' | 'needs-you' | 'blocked' | 'done' | 'idle' | 'unknown';

export const STATUS_ICON: Record<HudStatus, string> = {
  working: '●',
  'needs-you': '◆',
  blocked: '▲',
  done: '✓',
  idle: '○',
  unknown: '–',
};

/** A worker's status for the HUD: which of the six, and the word on its chip. */
export function statusOf(w: Pick<WorkerInfo, 'status' | 'lost' | 'exitCode'>): { key: HudStatus; label: string } {
  if (w.lost) return { key: 'blocked', label: 'Blocked' };
  switch (w.status) {
    case 'working':
      return { key: 'working', label: 'Working' };
    case 'starting':
      return { key: 'working', label: 'Starting' };
    case 'needs_input':
      return { key: 'needs-you', label: 'Needs you' };
    case 'done':
      return { key: 'done', label: 'Done' };
    case 'idle':
      return { key: 'idle', label: 'Idle' };
    case 'exited':
      return w.exitCode ? { key: 'blocked', label: 'Exited' } : { key: 'unknown', label: 'Exited' };
    case 'offline':
      return { key: 'unknown', label: 'Asleep' };
    default:
      return { key: 'unknown', label: 'Unknown' };
  }
}

/** How full a gauge is, by the design system: under 70% fine, 70–84% a warning, 85% and over critical. */
export type GaugeLevel = 'ok' | 'warn' | 'over' | 'unknown';

/** A plan-limit reading older than this is shown as unknown (HQ's rule for stale gauges). */
export const STALE_GAUGE_MS = 2 * 60 * 60_000;

export function gaugeLevel(pct: number | undefined, readAt?: number, now = Date.now()): GaugeLevel {
  if (pct === undefined || !Number.isFinite(pct)) return 'unknown';
  if (readAt !== undefined && (readAt <= 0 || now - readAt > STALE_GAUGE_MS)) return 'unknown';
  if (pct >= 85) return 'over';
  if (pct >= 70) return 'warn';
  return 'ok';
}

/** A gauge as the HUD bar shows it: its label, the percentage (clamped), its level, and when it starts over. */
export interface Gauge {
  label: string;
  pct?: number;
  level: GaugeLevel;
  /** The value as words, for the gauge and for a screen reader: "34%", "unknown". */
  text: string;
  resetsAt?: number;
}

/** The Claude plan's windows, as gauges: "Claude 5h session", "Claude week"… */
export function planGauges(windows: readonly PlanWindow[], readAt: number, now = Date.now()): Gauge[] {
  return windows.map((w) => {
    const level = gaugeLevel(w.pct, readAt, now);
    const pct = Math.max(0, Math.min(100, Math.round(w.pct)));
    return { label: `Claude ${w.label.toLowerCase()}`, pct: level === 'unknown' ? undefined : pct, level, text: level === 'unknown' ? 'unknown' : `${pct}%`, resetsAt: w.resetsAt };
  });
}

const RANK: Record<HudStatus, number> = { 'needs-you': 0, blocked: 1, working: 2, done: 3, idle: 4, unknown: 5 };

/** The desks list's order: who needs you first (longest waiting first), then blocked, working, done, idle, the rest; by name within each. */
export function deskOrder<W extends Pick<WorkerInfo, 'status' | 'lost' | 'exitCode' | 'name' | 'waitingSince'>>(workers: Iterable<W>): W[] {
  return [...workers].sort((a, b) => {
    const ra = RANK[statusOf(a).key];
    const rb = RANK[statusOf(b).key];
    if (ra !== rb) return ra - rb;
    if (ra === 0 && a.waitingSince !== b.waitingSince) return (a.waitingSince ?? Infinity) - (b.waitingSince ?? Infinity);
    return a.name.localeCompare(b.name);
  });
}

/** What it's working on, in a line: the office's summary of its task, else its title, else what it last did, else what it was asked. */
export function taskOf(w: Pick<WorkerInfo, 'task' | 'title' | 'activity' | 'prompt'>): string | undefined {
  const t = w.task?.summary || w.task?.name || w.title || w.activity || w.prompt;
  return t?.trim() || undefined;
}

/**
 * Which worker the selected-desk panel shows: the one picked (while it's still here), else the one
 * whose terminal is open, else the first in the desks list, else none.
 */
export function selectedOf(ids: readonly string[], picked: string | null, terminal: string | null): string | null {
  if (picked && ids.includes(picked)) return picked;
  if (terminal && ids.includes(terminal)) return terminal;
  return ids[0] ?? null;
}

/** How many are waiting on you: the HUD bar's count, the only part of the HUD that's a live region. */
export function waitingCount(workers: Iterable<Pick<WorkerInfo, 'status' | 'lost'>>): number {
  let n = 0;
  for (const w of workers) if (w.status === 'needs_input' && !w.lost) n++;
  return n;
}
