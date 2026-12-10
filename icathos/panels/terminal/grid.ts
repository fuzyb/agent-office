// The Terminal view's cell grid (terminals and hiring PR-F, design §4.5): the office's screen frames (icathos/api/
// terminal.ts, already checked by the contract's parser) drawn as rows of spans.
//
// TEXT GOES IN THROUGH textContent ONLY. Nothing from a frame is ever markup, an attribute, a class name, a URL or a
// style string: a cell's characters become a text node, and its colours are numbers looked up in a fixed palette (the
// 16 ANSI colours, the xterm 256-colour cube and greys) or, for 24-bit colour, turned into `#rrggbb` from the number
// itself. So a frame holding `<img src=x onerror=…>` shows those characters and nothing else, and there are no links.
// The office already interpreted every escape sequence (OSC titles, links, clipboard writes): the renderer gets cells,
// never bytes.
//
// A frame is either full (every row, a keyframe) or a diff of the rows that changed. A diff for a different size than
// the grid has is skipped: the next keyframe (at most 8 s away) redraws everything. Only the current grid is kept, in
// the DOM; nothing is stored anywhere else.
import type { Run, TerminalFrame } from '../../api/terminal.js';
import { h } from '../dom.js';

/** The 16 ANSI colours, in the Icathos palette (normal, then bright). */
export const ANSI: readonly string[] = Object.freeze([
  '#1b1f33', '#e5646e', '#7fd18b', '#f2c14e', '#6f9cf2', '#c58af0', '#5cc8d6', '#c9cde0',
  '#5a6180', '#ff8a92', '#a3e6ad', '#f6d98a', '#97b8ff', '#dcb0ff', '#8fe3ee', '#f4f5fa',
]);
export const DEFAULT_FG = '#e7e9f3';
export const DEFAULT_BG = '#0a0d1a';
export const FLAG_BOLD = 1;
export const FLAG_INVERSE = 2;
export const FLAG_DIM = 4;
const RGB_FLAG = 0x1000000;

const hex = (n: number) => n.toString(16).padStart(2, '0');
const CUBE = [0, 95, 135, 175, 215, 255];

/** A colour number from a frame as CSS, or null for the default. Only numbers go in; the output is always `#rrggbb`. */
export function colorOf(c: number): string | null {
  if (!Number.isInteger(c) || c < 0) return null;
  if (c < 16) return ANSI[c];
  if (c < 232) {
    const i = c - 16;
    return `#${hex(CUBE[Math.floor(i / 36)])}${hex(CUBE[Math.floor(i / 6) % 6])}${hex(CUBE[i % 6])}`;
  }
  if (c < 256) return `#${hex(8 + (c - 232) * 10).repeat(3)}`;
  if (c >= RGB_FLAG && c <= (RGB_FLAG | 0xffffff)) return `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
  return null;
}

/** A run's look: its colours (inverse swapped) and weight, from numbers only. */
export function runStyle(r: Run): { color: string | null; background: string | null; bold: boolean; dim: boolean } {
  let fg = colorOf(r[1]);
  let bg = colorOf(r[2]);
  if (r[3] & FLAG_INVERSE) [fg, bg] = [bg ?? DEFAULT_BG, fg ?? DEFAULT_FG];
  return { color: fg, background: bg, bold: (r[3] & FLAG_BOLD) !== 0, dim: (r[3] & FLAG_DIM) !== 0 };
}

export interface Grid {
  readonly el: HTMLElement;
  /** Draw a frame. False when it was skipped (a diff for another size, before any keyframe). */
  apply(frame: TerminalFrame): boolean;
  /** The size drawn, or null before the first keyframe. */
  readonly size: { cols: number; rows: number } | null;
  /** Empty the grid (the view closed: nothing of the screen is kept). */
  clear(): void;
}

function span(r: Run): HTMLSpanElement {
  const s = document.createElement('span');
  s.textContent = r[0];
  const st = runStyle(r);
  if (st.color) s.style.color = st.color;
  if (st.background) s.style.backgroundColor = st.background;
  if (st.bold) s.style.fontWeight = '700';
  if (st.dim) s.style.opacity = '0.6';
  return s;
}

export function createGrid(): Grid {
  const screen = h('div', { class: 'icx-screen', 'aria-hidden': 'true' });
  const cursor = h('div', { class: 'icx-cursor', hidden: true });
  const el = h('div', { class: 'icx-grid' }, screen, cursor);
  let rows: HTMLDivElement[] = [];
  let size: { cols: number; rows: number } | null = null;

  return {
    el,
    apply(frame) {
      if (frame.full) {
        size = { cols: frame.cols, rows: frame.rows };
        rows = Array.from({ length: frame.rows }, () => h('div', { class: 'icx-row' }));
        screen.replaceChildren(...rows);
        el.style.setProperty('--icx-cols', String(frame.cols));
        el.style.setProperty('--icx-rows', String(frame.rows));
      } else if (!size || size.cols !== frame.cols || size.rows !== frame.rows) return false;
      for (const [y, runs] of Object.entries(frame.lines)) {
        const row = rows[Number(y)];
        if (row) row.replaceChildren(...runs.map(span));
      }
      cursor.hidden = false;
      cursor.style.setProperty('--icx-x', String(Math.min(frame.cursor[0], frame.cols - 1)));
      cursor.style.setProperty('--icx-y', String(frame.cursor[1]));
      return true;
    },
    get size() {
      return size;
    },
    clear() {
      rows = [];
      size = null;
      screen.replaceChildren();
      cursor.hidden = true;
    },
  };
}
