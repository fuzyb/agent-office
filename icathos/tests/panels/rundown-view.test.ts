// Stage 3 rundown: the panel puts the contract's composed briefing (icathos/api/rundown.ts,
// `composeRundown`) into words and adds nothing; what shipped is unknown without the track stream; and
// the temporary mirror and its copied fixture are gone.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { DeepReadonly } from '../../api/own.js';
import { composeRundown, type Rundown, type RundownKind } from '../../api/rundown.js';
import { deepFreeze } from '../../panels/freeze.js';
import { defaultKind, rundownView } from '../../panels/rundown-view.js';
import { createFixtureBackend, FIXTURE_NOW, FIXTURE_TIME_ZONE } from '../../server/fixtures.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

const TZ = FIXTURE_TIME_ZONE;
const core = createFixtureBackend();
const track = createFixtureTrackBackend(() => core.snapshot());
const compose = (kind: RundownKind, withTrack: boolean) => composeRundown({ kind, snapshot: core.snapshot(), track: withTrack ? track.trackSnapshot() : null, nowMs: FIXTURE_NOW, timeZone: TZ });
const at = (s: string) => Date.parse(s);
const morning = (p: Partial<Rundown>): DeepReadonly<Rundown> => deepFreeze({ ...structuredClone(compose('morning', true)), ...structuredClone(p) }) as DeepReadonly<Rundown>;

test('the morning rundown with the track stream: counts, window, needs you, progress, shipped, usage left, unknowns', () => {
  const r = compose('morning', true);
  const v = rundownView(r, true);
  assert.equal(v.title, 'Morning rundown');
  assert.equal(v.sub, 'From the feeds · 12:30 PM · since Mon 6:00 PM');
  assert.deepEqual(v.counts, { shipped: 2, inProgress: 5, blocked: 0, needsYou: 1 });
  assert.deepEqual(v.needsYou, ['Codex Chief: Needs your OK on a package']);
  assert.deepEqual(v.inProgress[1], { id: 'fx-t2', title: 'World scene: citadel tiles and ruins', owner: 'Builder 2', steps: '3 of 5 steps · Lighting', pct: 60 });
  assert.deepEqual(v.shipped, ['PR #101 (example/fixture): Units walk to their stations · ≈10:10 PM', 'PR #102 (example/fixture): Task board columns from live states · ≈8:40 AM']);
  assert.deepEqual(v.usage, ['Claude session: 66% left · resets 3:10 PM', 'Claude weekly: 84% left · resets Fri 10:00 AM', 'Codex session: unknown', 'Codex weekly: unknown']);
  assert.deepEqual(v.unknowns, [...r.unknowns]);
});

test('without the track stream (what the panels have until it is wired in), what shipped is unknown, never 0', () => {
  const r = compose('morning', false);
  const v = rundownView(r, false);
  assert.deepEqual(v.counts, { shipped: null, inProgress: 5, blocked: 0, needsYou: 1 });
  assert.deepEqual(v.shipped, []);
  assert.ok(v.unknowns.includes('What shipped: the Stage 3 feed is not available from this office.'), JSON.stringify(v.unknowns));
});

test('the evening wrap-up runs from local midnight', () => {
  const v = rundownView(compose('evening', true), true);
  assert.equal(v.title, 'Evening wrap-up');
  assert.equal(v.sub, 'From the feeds · 12:30 PM · since Tue 12:00 AM');
  assert.equal(v.counts.shipped, 1);
});

test('unknowns stay unknown: no progress is never 0%, no reading is never 100% left, a bad time says so', () => {
  const v = rundownView(
    morning({
      inProgress: [
        { taskId: 'x', title: 'Untracked', district: null, column: 'in-progress', ownerWorkerId: null, ownerName: null, progress: null },
        { taskId: 'y', title: 'Zero planned', district: null, column: 'in-progress', ownerWorkerId: null, ownerName: 'A', progress: { done: 0, planned: 0, label: null } },
      ],
      usage: [
        { provider: 'codex', window: 'session', status: 'reset', leftPct: 100, resetsAt: null },
        { provider: 'claude', window: 'weekly', status: 'stale', leftPct: 70, resetsAt: null },
      ],
      shipped: [{ title: 'Odd', repo: null, number: null, district: null, at: 'never', atApproximate: false }],
      needsYou: [{ workerId: 'fx-codex-chief', name: 'Codex Chief', text: null, since: '2026-12-01T17:00:00.000Z' }],
    }),
    true,
  );
  assert.deepEqual(v.inProgress.map((t) => [t.owner, t.steps, t.pct]), [['No owner', 'No progress reported', null], ['A', 'No progress reported', null]]);
  assert.deepEqual(v.usage, ['Codex session: unknown', 'Claude weekly: 70% left (stale reading)']);
  assert.deepEqual(v.shipped, ['Odd · time unknown']);
  assert.deepEqual(v.needsYou, ["Codex Chief: what it needs wasn't reported"]);
});

test('a definition-of-done checklist reads as items ticked, the same words as the unit card', () => {
  const v = rundownView(
    morning({ inProgress: [{ taskId: 'q', title: 'Queue task', district: null, column: 'in-progress', ownerWorkerId: null, ownerName: 'B', progress: { done: 4, planned: 6, label: 'Definition of done' } }] }),
    true,
  );
  assert.deepEqual([v.inProgress[0].steps, v.inProgress[0].pct], ['4 of 6 definition-of-done items ticked', 67]);
});

test("the briefing opens on the morning rundown until 3 PM in the owner's zone, then the evening wrap-up", () => {
  assert.equal(defaultKind(at('2026-12-01T17:30:00.000Z'), TZ), 'morning'); // 12:30 PM
  assert.equal(defaultKind(at('2026-12-01T19:59:00.000Z'), TZ), 'morning'); // 2:59 PM
  assert.equal(defaultKind(at('2026-12-01T20:00:00.000Z'), TZ), 'evening'); // 3:00 PM
  assert.equal(defaultKind(at('2026-12-02T04:59:00.000Z'), TZ), 'evening'); // 11:59 PM
});

test('the view never writes to the rundown', () => {
  const r = compose('morning', true);
  const before = JSON.stringify(r);
  rundownView(r, true);
  assert.equal(JSON.stringify(r), before);
});

test('the temporary rundown mirror and its copied fixture are gone; the panels call composeRundown', () => {
  const panels = path.resolve(import.meta.dirname, '../../panels');
  assert.ok(!existsSync(path.join(panels, 'rundown-shim.ts')), 'panels/rundown-shim.ts is deleted');
  assert.ok(!existsSync(path.join(panels, 'rundown-fixture.ts')), 'panels/rundown-fixture.ts is deleted');
});
