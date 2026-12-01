// The HUD's words: usage bars never invent a reading, and the unit card says only what the feed says.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMANDS_PENDING, progress, unitCard } from '../../board/card.js';
import { ago, usageView } from '../../board/usage.js';
import type { ProviderUsage, Unit } from '../../scene/feed/contract.js';
import { fixtureSnapshot } from '../../scene/feed/fixture.js';

const NOW = Date.parse('2026-12-01T19:00:00Z');
const reading = (over: Partial<ProviderUsage> = {}): ProviderUsage => ({
  provider: 'claude',
  session: { usedPct: 34, resetsAt: '2026-12-01T20:10:00Z' },
  weekly: { usedPct: 16, resetsAt: null },
  todayShareOfWeeklyPct: 5,
  source: 'test',
  readAt: '2026-12-01T18:59:00Z',
  staleAfterSec: 900,
  ...over,
});

test('a fresh reading shows its numbers, the reset time and today\'s share of the week', () => {
  const v = usageView('claude', reading(), NOW, 'America/New_York');
  assert.equal(v.session.text, '34%');
  assert.equal(v.session.pct, 34);
  assert.equal(v.session.resets, 'resets 3:10 PM');
  assert.equal(v.weekly.text, '16%');
  assert.equal(v.weekly.resets, '');
  assert.equal(v.today.text, '5%');
  assert.equal(v.stale, false);
  assert.match(v.note, /read just now \(test\)/);
  assert.match(v.note, /display only/);
});

test('no reading, a reading never taken, and missing numbers show "—" with the reason, over empty bars', () => {
  for (const v of [usageView('codex', undefined, NOW), usageView('codex', reading({ readAt: null }), NOW)]) {
    assert.deepEqual([v.session.text, v.weekly.text, v.today.text], ['—', '—', '—']);
    assert.deepEqual([v.session.status, v.session.pct], ['unknown', null]);
    assert.ok(v.session.reason.length > 0);
  }
  const partial = usageView('claude', reading({ weekly: { usedPct: null, resetsAt: null }, todayShareOfWeeklyPct: null }), NOW);
  assert.equal(partial.session.text, '34%');
  assert.equal(partial.weekly.text, '—');
  assert.equal(partial.today.text, '—');
});

test("the fixture's Codex usage shows as unknown, never a number", () => {
  const codex = fixtureSnapshot().usage.find((u) => u.provider === 'codex');
  const v = usageView('codex', codex, NOW);
  assert.deepEqual([v.session.pct, v.weekly.pct, v.today.pct], [null, null, null]);
  assert.match(v.note, /unknown/);
});

test('a stale reading keeps its number, greyed, with its age', () => {
  const v = usageView('claude', reading({ readAt: '2026-12-01T16:00:00Z' }), NOW);
  assert.equal(v.stale, true);
  assert.deepEqual([v.session.status, v.session.text, v.session.age], ['stale', '34%', '3 h old']);
  assert.equal(v.today.status, 'stale');
  assert.match(v.note, /stale, last read 3 h ago/);
  // just inside the limit it is fresh
  assert.equal(usageView('claude', reading({ readAt: '2026-12-01T18:45:01Z' }), NOW).session.status, 'fresh');
});

test('a window that has reset since the reading shows "—", not the old number', () => {
  const v = usageView('claude', reading({ session: { usedPct: 90, resetsAt: '2026-12-01T18:30:00Z' } }), NOW);
  assert.deepEqual([v.session.status, v.session.pct, v.session.text], ['reset', null, '—']);
  assert.match(v.session.reason, /reset/);
});

test('readings are clamped to 0..100 and warn from 80%', () => {
  assert.equal(usageView('claude', reading({ session: { usedPct: 130, resetsAt: null } }), NOW).session.pct, 100);
  assert.equal(usageView('claude', reading({ session: { usedPct: -4, resetsAt: null } }), NOW).session.pct, 0);
  assert.equal(usageView('claude', reading({ session: { usedPct: 79, resetsAt: null } }), NOW).session.warn, false);
  assert.equal(usageView('claude', reading({ session: { usedPct: 80, resetsAt: null } }), NOW).session.warn, true);
});

test('ages read naturally', () => {
  assert.equal(ago(10), 'just now');
  assert.equal(ago(240), '4 min ago');
  assert.equal(ago(3 * 3600), '3 h ago');
  assert.equal(ago(3 * 86400), '3 days ago');
});

const unit = (over: Partial<Unit> = {}): Unit => ({ ...fixtureSnapshot().units[0], ...over });

test('progress is steps done out of planned, and unknown when nothing is planned', () => {
  assert.deepEqual(progress(unit({ task: { title: 't', stepsDone: 3, stepsPlanned: 5 } })), { steps: '3 of 5 steps done', pct: 60 });
  assert.deepEqual(progress(unit({ task: { title: 't', stepsDone: 7, stepsPlanned: 5 } })), { steps: '5 of 5 steps done', pct: 100 });
  assert.deepEqual(progress(unit({ task: { title: 't', stepsDone: 0, stepsPlanned: 0 } })), { steps: 'Steps not planned yet', pct: null });
  assert.deepEqual(progress(unit({ task: null })), { steps: 'No task', pct: null });
});

test("the card shows the unit's task, state, last message and usage from the feed", () => {
  const v = unitCard(unit(), NOW);
  assert.equal(v.name, 'Claude Chief');
  assert.equal(v.subtitle, 'Chief · Claude');
  assert.equal(v.state, 'Working');
  assert.equal(v.task, 'Planning Icathos stage 2 desks');
  assert.equal(v.steps, '2 of 5 steps done');
  assert.equal(v.pct, 40);
  assert.equal(v.lastMessage, 'Stage 2 plan is ready for you');
  assert.equal(v.lastMessageWhen, '4 min ago');
  assert.equal(v.usage, '6% of the Claude session');
  assert.equal(unitCard(unit({ usage: null }), NOW).usage, 'unknown');
  assert.equal(unitCard(unit({ usage: { sessionSharePct: null, readAt: null } }), NOW).usage, 'unknown');
});

test('Talk, Assign, Pause and Send home are disabled, with the reason, until the commands exist', () => {
  const v = unitCard(unit(), NOW);
  assert.deepEqual(
    v.buttons.map((b) => [b.label, b.enabled]),
    [
      ['Talk', false],
      ['Assign', false],
      ['Pause', false],
      ['Send home', false],
    ],
  );
  assert.ok(v.buttons.every((b) => b.reason === COMMANDS_PENDING));
  const wired = unitCard(unit(), NOW, (k) => (k === 'pause' ? { enabled: true } : { enabled: false, reason: 'later' }));
  assert.deepEqual(
    wired.buttons.map((b) => [b.kind, b.enabled, b.reason]),
    [
      ['talk', false, 'later'],
      ['assign', false, 'later'],
      ['pause', true, ''],
      ['send-home', false, 'later'],
    ],
  );
});
