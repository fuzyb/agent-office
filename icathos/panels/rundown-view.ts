// What the rundown panel says, worked out from a Rundown (fuzyb/agent-office#40's `composeRundown`
// result) and nothing else. Pure, no DOM, never writes to its input. The panels never compose a
// rundown themselves: they only put the composed one into words.
//
// Rules (icathos/api/README.md in fuzyb/agent-office#40): a task with no progress reported says so
// (never 0%); a usage window that isn't fresh or stale has no number ("unknown", never 100% left);
// an approximate merge time is marked "≈"; the rundown's `unknowns` are shown as written.
import { clockTime } from './format.js';
import type { Rundown, RundownKind } from './rundown-shim.js';

export interface RundownTaskView {
  id: string;
  title: string;
  owner: string;
  /** "3 of 5 steps · Lighting", or "No progress reported". */
  steps: string;
  /** 0..100, or null when no progress was reported (an empty, hatched bar). */
  pct: number | null;
}

export interface RundownView {
  kind: RundownKind;
  title: string;
  /** "From the feeds · 12:30 PM · since Mon 6:00 PM". */
  sub: string;
  counts: { shipped: number; inProgress: number; blocked: number; needsYou: number };
  shipped: string[];
  inProgress: RundownTaskView[];
  blocked: string[];
  needsYou: string[];
  usage: string[];
  unknowns: string[];
}

export const RUNDOWN_TITLES: Record<RundownKind, string> = { morning: 'Morning rundown', evening: 'Evening wrap-up' };

/** Which briefing the panel opens on: the morning rundown until 3 PM in the owner's zone, then the evening wrap-up. */
export function defaultKind(nowMs: number, timeZone: string): RundownKind {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(nowMs)));
  return hour < 15 ? 'morning' : 'evening';
}

/** "since Mon 6:00 PM": the window's start with its weekday, so the panel decides no days itself (the contract's window does). */
function since(fromMs: number, timeZone: string): string {
  return `since ${clockTime(fromMs, timeZone, true)}`;
}

function usageLine(u: Rundown['usage'][number], nowMs: number, timeZone: string): string {
  const who = `${u.provider === 'claude' ? 'Claude' : 'Codex'} ${u.window}`;
  if (u.leftPct === null || (u.status !== 'fresh' && u.status !== 'stale')) return `${who}: unknown`;
  const reset = u.resetsAt && Number.isFinite(Date.parse(u.resetsAt)) ? ` · resets ${clockTime(Date.parse(u.resetsAt), timeZone, Date.parse(u.resetsAt) - nowMs > 20 * 3600_000)}` : '';
  return `${who}: ${Math.round(u.leftPct)}% left${u.status === 'stale' ? ' (stale reading)' : ''}${reset}`;
}

export function rundownView(r: Rundown): RundownView {
  const tz = r.window.timeZone;
  const fromMs = Date.parse(r.window.from);
  const toMs = Date.parse(r.window.to);
  const at = Date.parse(r.generatedAt);
  const sub = ['From the feeds', Number.isFinite(at) ? clockTime(at, tz) : null, Number.isFinite(fromMs) ? since(fromMs, tz) : null]
    .filter(Boolean)
    .join(' · ');
  return {
    kind: r.kind,
    title: RUNDOWN_TITLES[r.kind],
    sub,
    counts: { shipped: r.shipped.length, inProgress: r.inProgress.length, blocked: r.blocked.length, needsYou: r.needsYou.length },
    shipped: r.shipped.map((s) => {
      const ms = Date.parse(s.at);
      const time = Number.isFinite(ms) ? `${s.atApproximate ? '≈' : ''}${clockTime(ms, tz)}` : 'time unknown';
      const pr = s.number !== null ? `PR #${s.number}${s.repo ? ` (${s.repo})` : ''}: ` : '';
      return `${pr}${s.title} · ${time}`;
    }),
    inProgress: r.inProgress.map((t) => {
      const p = t.progress;
      const ok = p !== null && Number.isFinite(p.planned) && p.planned > 0 && Number.isFinite(p.done);
      return {
        id: t.taskId,
        title: t.title,
        owner: t.ownerName ?? 'No owner',
        steps: ok ? `${p.done} of ${p.planned} steps${p.label ? ` · ${p.label}` : ''}` : 'No progress reported',
        pct: ok ? Math.max(0, Math.min(100, Math.round((p.done / p.planned) * 100))) : null,
      };
    }),
    blocked: r.blocked.map((b) => `${b.title}: ${b.text}`),
    needsYou: r.needsYou.map((n) => (n.text ? `${n.name}: ${n.text}` : `${n.name}: what it needs wasn't reported`)),
    usage: r.usage.map((u) => usageLine(u, toMs, tz)),
    unknowns: [...r.unknowns],
  };
}
