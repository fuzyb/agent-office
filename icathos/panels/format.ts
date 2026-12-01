// Small, pure formatting helpers for the panels. No DOM, so node:test covers them.

/** "3:10 PM" in `timeZone`; with `withDay`, "Fri 10:00 AM". */
export function clockTime(ms: number, timeZone: string, withDay = false): string {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    ...(withDay ? { weekday: 'short' as const } : {}),
  });
  return f.format(new Date(ms)).replace(/ /g, ' ');
}

/** When a window resets, relative to now: today's time, or the weekday as well when it is a day or more away. */
export function resetText(resetsAtMs: number, nowMs: number, timeZone: string): string {
  return `resets ${clockTime(resetsAtMs, timeZone, resetsAtMs - nowMs >= 20 * 3600_000)}`;
}

/** The calendar date ("2026-12-01") at `ms` on the clock of `timeZone`. Throws for an unknown zone. */
export function localDate(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** A reading's age in plain words: "just now", "4 min old", "2 h old", "3 d old". */
export function ageText(ageMs: number): string {
  const min = Math.floor(ageMs / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min old`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h old`;
  return `${Math.floor(h / 24)} d old`;
}

/** Whole-percent text for a provider percentage. */
export function pctText(pct: number): string {
  return `${Math.round(pct)}%`;
}

/** Clamp a percentage into 0..100 for a bar's width. */
export function barWidth(pct: number | null): number {
  if (pct === null || !Number.isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, pct));
}

/** "icathos" → "Icathos", "icathos-sites" → "Icathos Sites". District ids have no display name in the contract yet. */
export function titleCase(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}
