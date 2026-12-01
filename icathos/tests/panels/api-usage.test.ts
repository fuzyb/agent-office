// The usage bars use the API's own helpers, `describeWindow` and `describeToday` from
// icathos/api/usage.js, not logic of the panels' own (Backend, via the Claude Chief; review of #26,
// finding 1). These tests run against the real helpers and hold that line.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { ProviderUsage } from '../../api/model.js';
import { describeToday, describeWindow } from '../../api/usage.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { providerView } from '../../panels/usage-view.js';

const panels = path.resolve(import.meta.dirname, '../../panels');
const read = (f: string) => readFileSync(path.join(panels, f), 'utf8').replace(/\r\n/g, '\n');

test('the usage bars import the helpers from icathos/api/usage.js; there is no stand-in copy', () => {
  assert.match(read('usage-view.ts'), /import \{ describeToday, describeWindow,[^}]*\} from '\.\.\/api\/usage\.js'/);
  assert.ok(!readdirSync(panels).includes('api-usage.ts'), 'panels/api-usage.ts (the stand-ins) is gone');
});

test('no other panel decides freshness, resets or days', () => {
  const others = readdirSync(panels).filter((f) => f.endsWith('.ts'));
  const deciding = others.filter((f) => /staleAfterMs\s*[<>]|[<>]\s*staleAfterMs|localDate\(|startOfLocalDay|throughObservedAt/.test(read(f).replace(/\/\/.*$/gm, '')));
  // format.ts only defines localDate (a formatting helper).
  assert.deepEqual(deciding.filter((f) => f !== 'format.ts'), []);
});

test('the real helpers give the readouts the bars are built on', () => {
  const w = describeWindow({ usedPct: 34, resetsAt: '2026-12-01T20:10:00.000Z', observedAt: '2026-12-01T17:29:00.000Z', source: { kind: 'fixture', label: 'x' } }, FIXTURE_NOW, 600_000);
  assert.deepEqual([w.status, w.usedPct, w.ageMs], ['fresh', 34, 60_000]);
  const claude = FIXTURE_SNAPSHOT.usage.find((u) => u.provider === 'claude')!;
  const t = describeToday(claude.today, FIXTURE_NOW, claude.staleAfterMs);
  assert.deepEqual([t.status, t.usedPct, t.lowerBound, t.reason], ['fresh', 5, false, null]);
});

test('an unknown time zone: the real describeToday throws, and the panels show today as unknown with the reason', () => {
  const claude = FIXTURE_SNAPSHOT.usage.find((u) => u.provider === 'claude')! as ProviderUsage;
  const odd: ProviderUsage = { ...claude, today: { ...claude.today, timeZone: 'Mars/Olympus_Mons' } };
  assert.throws(() => describeToday(odd.today, FIXTURE_NOW, odd.staleAfterMs), RangeError);
  const v = providerView('claude', odd, FIXTURE_NOW, 'America/New_York');
  assert.equal(v.today.status, 'unknown');
  assert.equal(v.today.value, 'unknown');
  assert.match(v.today.describe, /time zone "Mars\/Olympus_Mons" is not one this app knows/);
});
