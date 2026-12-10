// Key and paste encoding for the Terminal view (terminals and hiring PR-F, design §4.5 and the §5 F row). Pure: a
// key press in, the bytes a terminal expects out, or null for "not the terminal's: leave it to the page".
//
//   printable           the character itself (AltGr's composed characters too)
//   Enter / Backspace   \r / \x7f            Tab / Shift+Tab   \t / ESC [ Z            Escape   \x1b
//   arrows              ESC [ A–D, or ESC O A–D when the program asked for application cursor keys
//   Home / End          ESC [ H / ESC [ F (ESC O H / ESC O F in application mode)
//   PgUp PgDn Ins Del   ESC [ 5~ 6~ 2~ 3~     with Shift/Alt/Ctrl, the xterm form: ESC [ 1;m X or ESC [ n;m ~
//   Ctrl+A–Z            \x01–\x1a (and Ctrl+Space \0, Ctrl+[ \x1b, Ctrl+\ \x1c, Ctrl+] \x1d)
//   Alt+key             ESC, then the key (the meta prefix)
//
// Not sent (null), so the page and the browser keep them: anything with the Windows/Command key; Ctrl+Shift+key
// (copy, devtools, reload); Ctrl+V and Shift+Insert (paste arrives as a paste event, capped below); F1–F12 (help,
// reload, full screen, devtools); Ctrl with a digit, +, - or = (zoom and tabs); Shift+Escape, which closes the view
// (plain Escape belongs to the terminal: it is how an agent's turn is stopped, D2); lone modifiers, dead keys and IME
// composition.
//
// A paste is at most 4 KiB, the markers ESC[200~ and ESC[201~ are stripped from it (so pasted text can never end
// bracketed paste early and run as typed keys), line breaks become \r as a terminal's paste does, and it is wrapped in
// those markers only when the program turned bracketed paste on (the `state` event's modes).

export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
}

export interface KeyModes {
  applicationCursor: boolean;
}

const ESC = '\x1b';
const ARROWS: Record<string, string> = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
const TILDES: Record<string, number> = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6 };
const CTRL_PUNCT: Record<string, string> = { ' ': '\x00', '@': '\x00', '[': '\x1b', '\\': '\x1c', ']': '\x1d' };

/** One character (a single code point, so an astral character counts as one). */
const single = (key: string): boolean => key.length > 0 && [...key].length === 1;
/** The xterm modifier parameter: 1 + Shift 1 + Alt 2 + Ctrl 4. */
const modifier = (k: KeyPress): number => 1 + (k.shiftKey ? 1 : 0) + (k.altKey ? 2 : 0) + (k.ctrlKey ? 4 : 0);

/** Keys the page keeps (see the header). */
export function isBrowserShortcut(k: KeyPress): boolean {
  if (k.metaKey) return true;
  if (/^F([1-9]|1[0-2])$/.test(k.key)) return true;
  if (k.key === 'Escape' && k.shiftKey) return true;
  if (k.key === 'Insert' && k.shiftKey && !k.ctrlKey && !k.altKey) return true;
  // AltGr arrives as Ctrl+Alt; its characters are typing, not shortcuts.
  if (k.ctrlKey && !k.altKey) {
    if (k.shiftKey && single(k.key)) return true;
    if (k.key.toLowerCase() === 'v') return true;
    if (/^[0-9+\-=]$/.test(k.key) || k.key === 'Tab' || k.key === 'PageUp' || k.key === 'PageDown') return true;
  }
  return false;
}

/** The bytes for a key press, or null when the terminal doesn't take it (the page may). */
export function encodeKey(k: KeyPress, modes: KeyModes): string | null {
  if (k.isComposing || k.key === 'Process' || k.key === 'Dead' || k.key === 'Unidentified') return null;
  if (isBrowserShortcut(k)) return null;
  const alt = k.altKey ? ESC : '';
  const m = modifier(k);
  switch (k.key) {
    case 'Enter':
      return `${alt}\r`;
    case 'Backspace':
      return `${alt}${k.ctrlKey ? '\x08' : '\x7f'}`;
    case 'Tab':
      return k.shiftKey ? `${ESC}[Z` : `${alt}\t`;
    case 'Escape':
      return `${alt}${ESC}`;
  }
  const arrow = ARROWS[k.key];
  if (arrow) {
    if (m > 1) return `${ESC}[1;${m}${arrow}`;
    return modes.applicationCursor ? `${ESC}O${arrow}` : `${ESC}[${arrow}`;
  }
  const tilde = TILDES[k.key];
  if (tilde) return m > 1 ? `${ESC}[${tilde};${m}~` : `${ESC}[${tilde}~`;
  if (!single(k.key)) return null; // Shift, Control, CapsLock, media keys…
  // Ctrl+Alt with a character that isn't a letter is AltGr typing it (e.g. @ on a German layout).
  if (k.ctrlKey && k.altKey && !/^[a-z]$/i.test(k.key)) return k.key;
  if (k.ctrlKey) {
    const letter = k.key.toLowerCase();
    if (/^[a-z]$/.test(letter)) return `${alt}${String.fromCharCode(letter.charCodeAt(0) - 96)}`;
    const p = CTRL_PUNCT[k.key];
    return p === undefined ? null : `${alt}${p}`;
  }
  return `${alt}${k.key}`;
}

/** What Stop turn types (D2): Escape for an agent, Ctrl-C for a shell. */
export function stopKey(kind: 'agent' | 'shell'): string {
  return kind === 'shell' ? '\x03' : ESC;
}

// ── Paste ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The most one paste types: its encoded text in UTF-8 bytes, and in UTF-16 units (the office's own 4096). */
export const PASTE_MAX = 4096;
export const PASTE_TOO_LONG = 'Paste up to 4 KB here; use Talk for longer text';
export const PASTE_START = `${ESC}[200~`;
export const PASTE_END = `${ESC}[201~`;
/** The shell forward's body cap (icathos/shell/office.ts): the JSON of `{workerId, data}`. */
export const INPUT_BODY_MAX = 8 * 1024;

const utf8 = (s: string): number => new TextEncoder().encode(s).length;

/** Pasted text with the bracketed-paste markers removed, however they are nested or rebuilt by a first removal. */
export function stripPasteMarkers(text: string): string {
  let s = text;
  for (;;) {
    const next = s.split(PASTE_START).join('').split(PASTE_END).join('');
    if (next === s) return s;
    s = next;
  }
}

/** A paste as the terminal gets it, or why it isn't sent. Lone surrogates (the office refuses them) become U+FFFD. */
export function encodePaste(text: string, modes: { bracketedPaste: boolean }, workerId = 'w'): { data: string } | { refused: string } | null {
  const wellFormed = text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
  const clean = stripPasteMarkers(wellFormed).replace(/\r\n?|\n/g, '\r');
  if (!clean) return null;
  const data = modes.bracketedPaste ? `${PASTE_START}${clean}${PASTE_END}` : clean;
  if (data.length > PASTE_MAX || utf8(data) > PASTE_MAX || utf8(JSON.stringify({ workerId, data })) > INPUT_BODY_MAX) return { refused: PASTE_TOO_LONG };
  return { data };
}
