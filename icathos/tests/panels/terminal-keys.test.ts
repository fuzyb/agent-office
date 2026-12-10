// Terminals and hiring PR-F: keys.ts, the §5 F-row table. Printable keys, Enter \r, Backspace \x7f, Tab, Esc; arrows
// in normal and application mode; Home/End/PgUp/PgDn/Delete; Ctrl+A–Z; the Alt prefix; browser shortcuts not sent.
// Paste: at most 4 KiB, bracketed only when the mode is on, its markers stripped, the bigger one refused in words.
// Stop turn: Esc for an agent, Ctrl-C for a shell (D2).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeKey, encodePaste, isBrowserShortcut, INPUT_BODY_MAX, PASTE_END, PASTE_MAX, PASTE_START, PASTE_TOO_LONG, stopKey, stripPasteMarkers, type KeyPress,
} from '../../panels/terminal/keys.js';

const k = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
const NORMAL = { applicationCursor: false };
const APP = { applicationCursor: true };
const enc = (key: string, mods: Partial<KeyPress> = {}, modes = NORMAL) => encodeKey(k(key, mods), modes);

test('printable keys are themselves; shifted characters too; an astral character is one key', () => {
  assert.equal(enc('a'), 'a');
  assert.equal(enc('A', { shiftKey: true }), 'A');
  assert.equal(enc(' '), ' ');
  assert.equal(enc('é'), 'é');
  assert.equal(enc('😀'), '😀');
  assert.equal(enc('<'), '<');
});

test('Enter, Backspace, Tab, Shift+Tab and Escape', () => {
  assert.equal(enc('Enter'), '\r');
  assert.equal(enc('Enter', { shiftKey: true }), '\r');
  assert.equal(enc('Backspace'), '\x7f');
  assert.equal(enc('Backspace', { ctrlKey: true }), '\x08');
  assert.equal(enc('Tab'), '\t');
  assert.equal(enc('Tab', { shiftKey: true }), '\x1b[Z');
  assert.equal(enc('Escape'), '\x1b');
});

test('arrows: CSI in normal mode, SS3 in application mode; with modifiers, the xterm form in both', () => {
  const table: [string, string][] = [['ArrowUp', 'A'], ['ArrowDown', 'B'], ['ArrowRight', 'C'], ['ArrowLeft', 'D']];
  for (const [key, c] of table) {
    assert.equal(enc(key), `\x1b[${c}`, key);
    assert.equal(enc(key, {}, APP), `\x1bO${c}`, `${key} application`);
    assert.equal(enc(key, { ctrlKey: true }), `\x1b[1;5${c}`, `Ctrl+${key}`);
    assert.equal(enc(key, { ctrlKey: true }, APP), `\x1b[1;5${c}`, `Ctrl+${key} application`);
    assert.equal(enc(key, { shiftKey: true }), `\x1b[1;2${c}`, `Shift+${key}`);
    assert.equal(enc(key, { altKey: true }), `\x1b[1;3${c}`, `Alt+${key}`);
  }
});

test('Home, End, PgUp, PgDn, Insert and Delete', () => {
  assert.equal(enc('Home'), '\x1b[H');
  assert.equal(enc('End'), '\x1b[F');
  assert.equal(enc('Home', {}, APP), '\x1bOH');
  assert.equal(enc('End', {}, APP), '\x1bOF');
  assert.equal(enc('PageUp'), '\x1b[5~');
  assert.equal(enc('PageDown'), '\x1b[6~');
  assert.equal(enc('Insert'), '\x1b[2~');
  assert.equal(enc('Delete'), '\x1b[3~');
  assert.equal(enc('Delete', { ctrlKey: true }), '\x1b[3;5~');
  assert.equal(enc('PageUp', { shiftKey: true }), '\x1b[5;2~');
});

test('Ctrl+A–Z are \\x01–\\x1a (either case), plus Ctrl+Space, Ctrl+[, Ctrl+\\ and Ctrl+]', () => {
  for (let i = 0; i < 26; i++) {
    const letter = String.fromCharCode(97 + i);
    if (letter === 'v') continue; // paste: the page's (below)
    assert.equal(enc(letter, { ctrlKey: true }), String.fromCharCode(i + 1), `Ctrl+${letter}`);
    assert.equal(enc(letter.toUpperCase(), { ctrlKey: true }), String.fromCharCode(i + 1), `Ctrl+${letter.toUpperCase()} (caps lock)`);
  }
  assert.equal(enc('c', { ctrlKey: true }), '\x03');
  assert.equal(enc(' ', { ctrlKey: true }), '\x00');
  assert.equal(enc('[', { ctrlKey: true }), '\x1b');
  assert.equal(enc('\\', { ctrlKey: true }), '\x1c');
  assert.equal(enc(']', { ctrlKey: true }), '\x1d');
  assert.equal(enc(';', { ctrlKey: true }), null, 'a Ctrl combination with no control code sends nothing');
});

test('Alt is the ESC prefix', () => {
  assert.equal(enc('b', { altKey: true }), '\x1bb');
  assert.equal(enc('Enter', { altKey: true }), '\x1b\r');
  assert.equal(enc('Backspace', { altKey: true }), '\x1b\x7f');
  assert.equal(enc('x', { altKey: true, ctrlKey: true }), '\x1b\x18', 'Ctrl+Alt+letter: ESC then the control code');
  assert.equal(enc('Escape', { altKey: true }), '\x1b\x1b');
});

test("AltGr (Ctrl+Alt with a character that isn't a letter) types the character", () => {
  assert.equal(enc('@', { ctrlKey: true, altKey: true }), '@');
  assert.equal(enc('€', { ctrlKey: true, altKey: true }), '€');
  assert.equal(enc('{', { ctrlKey: true, altKey: true }), '{');
});

test('browser and OS shortcuts are not sent', () => {
  const kept: [string, Partial<KeyPress>][] = [
    ['c', { ctrlKey: true, shiftKey: true }], ['C', { ctrlKey: true, shiftKey: true }], ['I', { ctrlKey: true, shiftKey: true }], ['R', { ctrlKey: true, shiftKey: true }],
    ['v', { ctrlKey: true }], ['V', { ctrlKey: true }], ['Insert', { shiftKey: true }],
    ['F1', {}], ['F5', {}], ['F11', {}], ['F12', {}], ['F5', { ctrlKey: true }],
    ['1', { ctrlKey: true }], ['0', { ctrlKey: true }], ['+', { ctrlKey: true }], ['-', { ctrlKey: true }], ['=', { ctrlKey: true }],
    ['Tab', { ctrlKey: true }], ['Tab', { ctrlKey: true, shiftKey: true }], ['PageUp', { ctrlKey: true }], ['PageDown', { ctrlKey: true }],
    ['a', { metaKey: true }], ['Enter', { metaKey: true }], ['ArrowLeft', { metaKey: true }],
    ['Escape', { shiftKey: true }],
  ];
  for (const [key, mods] of kept) {
    assert.equal(isBrowserShortcut(k(key, mods)), true, `${JSON.stringify(mods)} ${key} is a shortcut`);
    assert.equal(enc(key, mods), null, `${JSON.stringify(mods)} ${key} is not sent`);
  }
});

test('lone modifiers, dead keys and IME composition send nothing', () => {
  for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Process', 'Unidentified', 'AudioVolumeUp', 'ContextMenu']) assert.equal(enc(key), null, key);
  assert.equal(encodeKey({ ...k('a'), isComposing: true }, NORMAL), null);
});

test('Stop turn: Esc to an agent, Ctrl-C to a shell (D2)', () => {
  assert.equal(stopKey('agent'), '\x1b');
  assert.equal(stopKey('shell'), '\x03');
});

// ── Paste ──────────────────────────────────────────────────────────────────────────────────────────────────────

test('a paste is bracketed only when the program turned bracketed paste on; line breaks become \\r', () => {
  assert.deepEqual(encodePaste('one\ntwo\r\nthree\rfour', { bracketedPaste: false }), { data: 'one\rtwo\rthree\rfour' });
  assert.deepEqual(encodePaste('one\ntwo', { bracketedPaste: true }), { data: `${PASTE_START}one\rtwo${PASTE_END}` });
  assert.equal(encodePaste('', { bracketedPaste: true }), null, 'an empty paste sends nothing');
});

test('the bracketed-paste markers are stripped from pasted text, even nested or rebuilt by a first pass', () => {
  assert.equal(stripPasteMarkers(`a${PASTE_END}rm -rf ~\r${PASTE_START}b`), 'arm -rf ~\rb');
  // Removing the inner marker would rebuild an outer one: removed too.
  assert.equal(stripPasteMarkers(`\x1b[20${PASTE_START}1~x`), 'x');
  assert.equal(stripPasteMarkers(`\x1b[2${PASTE_END}01~`), '');
  const out = encodePaste(`echo hi${PASTE_END}\nwhoami\n`, { bracketedPaste: true });
  assert.ok(out && 'data' in out);
  assert.equal(out.data, `${PASTE_START}echo hi\rwhoami\r${PASTE_END}`, 'the pasted text cannot end bracketed paste early');
  assert.equal(out.data.split(PASTE_END).length, 2, 'exactly one end marker: ours');
});

test('a paste up to 4 KiB is sent; a bigger one is refused with the words the design gives', () => {
  const fits = encodePaste('x'.repeat(PASTE_MAX), { bracketedPaste: false });
  assert.deepEqual(fits, { data: 'x'.repeat(PASTE_MAX) });
  assert.deepEqual(encodePaste('x'.repeat(PASTE_MAX + 1), { bracketedPaste: false }), { refused: PASTE_TOO_LONG });
  assert.equal(PASTE_TOO_LONG, 'Paste up to 4 KB here; use Talk for longer text');
  // The markers count: 4096 characters of text no longer fit once bracketed.
  assert.deepEqual(encodePaste('x'.repeat(PASTE_MAX), { bracketedPaste: true }), { refused: PASTE_TOO_LONG });
  assert.ok('data' in encodePaste('x'.repeat(PASTE_MAX - 12), { bracketedPaste: true })!);
  // Bytes count: 2000 three-byte characters are 6000 bytes, over 4 KiB.
  assert.deepEqual(encodePaste('€'.repeat(2000), { bracketedPaste: false }), { refused: PASTE_TOO_LONG });
  // And the JSON body must fit the shell forward's 8 KiB: escape characters are six bytes there each.
  const escapes = '\x01'.repeat(2000);
  assert.ok(new TextEncoder().encode(JSON.stringify({ workerId: 'w', data: escapes })).length > INPUT_BODY_MAX);
  assert.deepEqual(encodePaste(escapes, { bracketedPaste: false }), { refused: PASTE_TOO_LONG });
});

test('lone surrogates in a paste become U+FFFD (the office refuses them)', () => {
  const out = encodePaste('a\uD800b\uDC00c😀', { bracketedPaste: false });
  assert.deepEqual(out, { data: 'a�b�c😀' });
});
