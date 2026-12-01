// The usage bars use the API's own helpers (describeWindow, describeToday), not the panels' logic
// (Backend, via the Claude Chief). Until #21 merges they come from panels/api-usage.ts, a temporary
// stand-in with the contract's names, signatures and result shapes. These tests hold that line.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { describeToday, describeWindow } from '../../panels/api-usage.js';

const panels = path.resolve(import.meta.dirname, '../../panels');
const read = (f: string) => readFileSync(path.join(panels, f), 'utf8').replace(/\r\n/g, '\n');

test('api-usage.ts is marked as temporary stand-ins for icathos/api/usage.ts at 69b7fa2, with its one-line replacement', () => {
  const src = read('api-usage.ts');
  assert.equal(src.split('\n')[0], '// TEMPORARY stand-ins for icathos/api/usage.ts (#21 at 69b7fa2); replaced when #21 merges.');
  assert.match(src, /export \{ describeWindow, describeToday, type WindowReadout, type TodayReadout \} from '\.\.\/api\/usage\.js';/);
  assert.deepEqual([...src.matchAll(/^export function (\w+)/gm)].map((m) => m[1]), ['describeWindow', 'describeToday'], 'only the contract\'s two helpers');
});

test('the usage bars call the helpers by the contract\'s names, and no other panel decides freshness, resets or days', () => {
  assert.match(read('usage-view.ts'), /import \{ describeToday, describeWindow,[^}]*\} from '\.\/api-usage\.js'/);
  const others = readdirSync(panels).filter((f) => f.endsWith('.ts') && f !== 'api-usage.ts');
  const deciding = others.filter((f) => /staleAfterMs\s*[<>]|[<>]\s*staleAfterMs|localDate\(|startOfLocalDay|throughObservedAt/.test(read(f).replace(/\/\/.*$/gm, '')));
  // contract.ts only declares the field, fixture-snapshot.ts only holds data, and format.ts defines
  // localDate for the stand-in.
  assert.deepEqual(deciding.filter((f) => !['contract.ts', 'fixture-snapshot.ts', 'format.ts'].includes(f)), []);
});

test('the stand-ins return the contract\'s result shapes', () => {
  const w = describeWindow({ usedPct: 34, resetsAt: '2026-12-01T20:10:00.000Z', observedAt: '2026-12-01T17:29:00.000Z', source: { label: 'x' } }, Date.parse('2026-12-01T17:30:00.000Z'), 600_000);
  assert.deepEqual(Object.keys(w).sort(), ['ageMs', 'resetsAt', 'status', 'usedPct']);
  assert.deepEqual([w.status, w.usedPct, w.ageMs], ['fresh', 34, 60_000]);
  const t = describeToday(
    { usedPctOfWeekly: 5, dayStart: '2026-12-01T05:00:00.000Z', timeZone: 'America/New_York', throughObservedAt: '2026-12-01T17:29:00.000Z', partial: false, resetCrossed: false, unknownReason: null },
    Date.parse('2026-12-01T17:30:00.000Z'),
    600_000,
  );
  assert.deepEqual(Object.keys(t).sort(), ['ageMs', 'lowerBound', 'reason', 'status', 'usedPct']);
  assert.deepEqual([t.status, t.usedPct, t.lowerBound, t.reason], ['fresh', 5, false, null]);
});
