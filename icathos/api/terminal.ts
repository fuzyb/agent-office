// Viewport events only. Mirrors snapshotScreen without importing office or UI code.
export type Run = [text: string, foreground: number, background: number, flags: number];
export type TerminalFrame = {
  cols: number; rows: number; lines: Record<number, Run[]>;
  full: boolean; cursor: [number, number];
};
export type TerminalState = {
  status: 'starting' | 'idle' | 'working' | 'needs_input' | 'done' | 'exited' | 'offline';
  kind: 'agent' | 'shell'; paused: boolean; name: string;
  modes: { applicationCursor: boolean; bracketedPaste: boolean };
};
export const TERMINAL_CLOSED_CODES = ['gone', 'not-owner', 'desktop-only', 'expired', 'replaced', 'offline'] as const;
export type TerminalClosed = { code: (typeof TERMINAL_CLOSED_CODES)[number] };
export type TerminalEvent =
  | { type: 'frame'; frame: TerminalFrame }
  | { type: 'state'; state: TerminalState }
  | { type: 'closed'; closed: TerminalClosed };

/** Bounds apply before walking any arrays or parsing JSON. */
export const MAX_TERMINAL_EVENT = 16 * 1024 * 1024;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const integer = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const color = (v: unknown): v is number => integer(v, -1, 255) || integer(v, 0x1000000, 0x1ffffff);

/** Detached frame, or null. Text is for textContent, never HTML or raw PTY replay. */
export function parseTerminalFrame(v: unknown): TerminalFrame | null {
  if (!obj(v) || !exact(v, ['cols', 'rows', 'lines', 'full', 'cursor'])) return null;
  if (!integer(v.cols, 1, 400) || !integer(v.rows, 1, 200) || typeof v.full !== 'boolean' || !obj(v.lines)) return null;
  // xterm can report cursorX === cols while a wrap is pending.
  if (!Array.isArray(v.cursor) || v.cursor.length !== 2 || !integer(v.cursor[0], 0, v.cols) || !integer(v.cursor[1], 0, v.rows - 1)) return null;
  const keys = Object.keys(v.lines);
  if (keys.length > v.rows || (v.full && keys.length !== v.rows)) return null;
  const lines: Record<number, Run[]> = {};
  for (const key of keys) {
    if (!/^(0|[1-9]\d{0,2})$/.test(key) || Number(key) >= v.rows) return null;
    const raw = v.lines[key];
    if (!Array.isArray(raw) || raw.length > v.cols) return null;
    const runs: Run[] = [];
    let units = 0;
    for (const r of raw) {
      if (!Array.isArray(r) || r.length !== 4 || typeof r[0] !== 'string' || !r[0].length) return null;
      // Allow astral/combining characters without mistaking UTF-16 length for cell width.
      units += r[0].length;
      if (units > v.cols * 32 || /[\x00-\x1f\x7f-\x9f]/.test(r[0])) return null;
      if (!color(r[1]) || !color(r[2]) || !integer(r[3], 0, 7)) return null;
      runs.push([r[0], r[1], r[2], r[3]]);
    }
    lines[Number(key)] = runs;
  }
  return { cols: v.cols, rows: v.rows, lines, full: v.full, cursor: [v.cursor[0], v.cursor[1]] };
}

export function parseTerminalState(v: unknown): TerminalState | null {
  if (!obj(v) || !exact(v, ['status', 'kind', 'paused', 'name', 'modes'])) return null;
  if (!['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'].includes(v.status as string)) return null;
  if (v.kind !== 'agent' && v.kind !== 'shell') return null;
  if (typeof v.paused !== 'boolean' || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 512 || /[\x00-\x1f\x7f]/.test(v.name)) return null;
  if (!obj(v.modes) || !exact(v.modes, ['applicationCursor', 'bracketedPaste']) || typeof v.modes.applicationCursor !== 'boolean' || typeof v.modes.bracketedPaste !== 'boolean') return null;
  return { status: v.status as TerminalState['status'], kind: v.kind, paused: v.paused, name: v.name,
    modes: { applicationCursor: v.modes.applicationCursor, bracketedPaste: v.modes.bracketedPaste } };
}

export function parseTerminalClosed(v: unknown): TerminalClosed | null {
  return obj(v) && exact(v, ['code']) && (TERMINAL_CLOSED_CODES as readonly unknown[]).includes(v.code)
    ? { code: v.code as TerminalClosed['code'] } : null;
}

/** SSE event name and JSON data. Unknown events (including keepalives) are ignored. */
export function parseTerminalEvent(event: string, data: string): TerminalEvent | null {
  if (!['frame', 'state', 'closed'].includes(event) || typeof data !== 'string' || data.length > MAX_TERMINAL_EVENT) return null;
  let v: unknown;
  try { v = JSON.parse(data); } catch { return null; }
  if (event === 'frame') { const frame = parseTerminalFrame(v); return frame ? { type: 'frame', frame } : null; }
  if (event === 'state') { const state = parseTerminalState(v); return state ? { type: 'state', state } : null; }
  const closed = parseTerminalClosed(v);
  return closed ? { type: 'closed', closed } : null;
}
