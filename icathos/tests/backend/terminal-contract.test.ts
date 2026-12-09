import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTerminalFrame, parseTerminalState, parseTerminalClosed, parseTerminalEvent,
  TERMINAL_CLOSED_CODES, MAX_TERMINAL_EVENT,
} from '../../api/terminal.js';

const frame = { cols: 80, rows: 24, full: false, cursor: [0, 0], lines: { 0: [['hello', -1, -1, 0]] } };
const state = { status: 'needs_input', kind: 'agent', paused: true, name: 'Builder', modes: { applicationCursor: true, bracketedPaste: true } };

test('frames preserve snapshotScreen shape and detach nested data', () => {
  const parsed = parseTerminalFrame(frame);
  assert.deepEqual(parsed, frame);
  assert.notStrictEqual(parsed!.cursor, frame.cursor);
  assert.notStrictEqual(parsed!.lines[0][0], frame.lines[0][0]);
  const lines = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i, []]));
  assert.ok(parseTerminalFrame({ cols: 400, rows: 200, full: true, lines, cursor: [400, 199] }));
  assert.ok(parseTerminalFrame({ ...frame, lines: {} }));
  assert.ok(parseTerminalFrame({ ...frame, lines: { 0: [['界e\u0301😀', 255, 0x1ffffff, 7]] } }));
  assert.ok(parseTerminalFrame({ ...frame, lines: { 0: [['<img onerror=alert(1)>', -1, -1, 0]] } }));
});

test('frames refuse malformed dimensions, row keys, cursors, runs and styles', () => {
  for (const v of [null, [], {}, { ...frame, extra: true }, { ...frame, full: 1 },
    { ...frame, rows: 201 }, { ...frame, cols: 401 }, { ...frame, cols: 0 },
    { ...frame, rows: -1 }, { ...frame, rows: 1.5 }, { ...frame, cols: NaN },
    { ...frame, cursor: [-1, 0] }, { ...frame, cursor: [81, 0] }, { ...frame, cursor: [0, 24] },
    { ...frame, cursor: [0] }, { ...frame, cursor: [0, 0, 0] }, { ...frame, full: true },
    { ...frame, lines: [] }, { ...frame, lines: { '01': [] } }, { ...frame, lines: { '-1': [] } },
    { ...frame, lines: { 24: [] } }, { ...frame, lines: { '1e0': [] } },
    { ...frame, lines: { 0: Array(81).fill(['x', -1, -1, 0]) } },
    { ...frame, lines: { 0: [['x'.repeat(80 * 32 + 1), -1, -1, 0]] } }]) assert.equal(parseTerminalFrame(v), null);
  for (const run of [[], ['x'], ['', -1, -1, 0], ['x', -2, -1, 0], ['x', 256, -1, 0],
    ['x', -1, 0x2000000, 0], ['x', -1, -1, 8], ['x', -1, -1, 0.5],
    ['x', NaN, -1, 0], ['x', -1, -1, 0, 0], ['\x1b[31m', -1, -1, 0], ['\n', -1, -1, 0]]) {
    assert.equal(parseTerminalFrame({ ...frame, lines: { 0: [run] } }), null, JSON.stringify(run));
  }
});

test('state checks office statuses, worker kinds, booleans and exact mode keys', () => {
  assert.deepEqual(parseTerminalState(state), state);
  for (const status of ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline']) assert.ok(parseTerminalState({ ...state, status, kind: 'shell', paused: false }));
  for (const v of [null, {}, { ...state, extra: true }, { ...state, status: 'needs-you' },
    { ...state, kind: 'process' }, { ...state, paused: 'true' }, { ...state, name: '' },
    { ...state, name: 'x'.repeat(513) }, { ...state, name: 'x\n' }, { ...state, modes: {} },
    { ...state, modes: { applicationCursor: 1, bracketedPaste: true } },
    { ...state, modes: { ...state.modes, extra: false } }]) assert.equal(parseTerminalState(v), null);
  assert.notStrictEqual(parseTerminalState(state)!.modes, state.modes);
});

test('SSE parses only known events with valid bounded JSON and closed codes', () => {
  for (const code of TERMINAL_CLOSED_CODES) {
    assert.deepEqual(parseTerminalClosed({ code }), { code });
    assert.deepEqual(parseTerminalEvent('closed', JSON.stringify({ code })), { type: 'closed', closed: { code } });
  }
  assert.deepEqual(parseTerminalEvent('frame', JSON.stringify(frame)), { type: 'frame', frame });
  assert.deepEqual(parseTerminalEvent('state', JSON.stringify(state)), { type: 'state', state });
  for (const v of [null, {}, { code: 'unknown' }, { code: 'gone', message: 'extra' }]) assert.equal(parseTerminalClosed(v), null);
  assert.equal(parseTerminalEvent('keepalive', '{}'), null);
  assert.equal(parseTerminalEvent('unknown', 'not JSON'), null);
  assert.equal(parseTerminalEvent('frame', '{'), null);
  assert.equal(parseTerminalEvent('frame', '{}'), null);
  assert.equal(parseTerminalEvent('state', '{}'), null);
  assert.equal(parseTerminalEvent('frame', ' '.repeat(MAX_TERMINAL_EVENT + 1)), null);
});
