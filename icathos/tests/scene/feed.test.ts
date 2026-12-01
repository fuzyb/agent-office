// The feed store applies a snapshot and then events strictly in order; the fixture is deterministic sample data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FeedEvent, FeedEventBody, Snapshot } from '../../scene/feed/contract.js';
import { FIXTURE_TIMELINE, createFixtureFeed, fixtureSnapshot } from '../../scene/feed/fixture.js';
import { createFeedStore } from '../../scene/feed/store.js';

const ev = (seq: number, body: FeedEventBody): FeedEvent => ({ ...body, seq, at: '2026-12-01T19:00:00Z' }) as FeedEvent;

test('a snapshot, then ordered events, change exactly what they say', () => {
  const s = createFeedStore();
  s.applySnapshot(fixtureSnapshot());
  assert.equal(s.unit('rh')?.state, 'working');
  assert.equal(s.applyEvent(ev(2, { type: 'unit.state', unitId: 'rh', state: 'needs-you' })), true);
  assert.equal(s.unit('rh')?.state, 'needs-you');
  assert.equal(s.applyEvent(ev(3, { type: 'unit.task', unitId: 'rh', task: { title: 'x', stepsDone: 2, stepsPlanned: 3 } })), true);
  assert.deepEqual(s.unit('rh')?.task, { title: 'x', stepsDone: 2, stepsPlanned: 3 });
  assert.equal(s.state.snapshot?.seq, 3);
});

test('old and duplicate events are ignored', () => {
  const s = createFeedStore();
  s.applySnapshot(fixtureSnapshot());
  assert.equal(s.applyEvent(ev(1, { type: 'unit.state', unitId: 'rh', state: 'paused' })), false);
  assert.equal(s.unit('rh')?.state, 'working');
  s.applyEvent(ev(2, { type: 'unit.state', unitId: 'rh', state: 'done' }));
  assert.equal(s.applyEvent(ev(2, { type: 'unit.state', unitId: 'rh', state: 'paused' })), false);
  assert.equal(s.unit('rh')?.state, 'done');
});

test('a gap stops everything until a fresh snapshot: the map never guesses', () => {
  const s = createFeedStore();
  s.applySnapshot(fixtureSnapshot());
  assert.equal(s.applyEvent(ev(3, { type: 'unit.state', unitId: 'rh', state: 'paused' })), false);
  assert.equal(s.state.status, 'resyncing');
  assert.equal(s.applyEvent(ev(2, { type: 'unit.state', unitId: 'rh', state: 'done' })), false, 'nothing applies after a gap');
  assert.equal(s.state.status, 'resyncing', 'not even an in-order-looking push ends a resync');
  assert.equal(s.unit('rh')?.state, 'working');
  const fresh: Snapshot = { ...fixtureSnapshot(), seq: 10 };
  s.applySnapshot(fresh);
  assert.equal(s.state.status, 'live', 'only a fresh snapshot ends it');
  assert.equal(s.applyEvent(ev(11, { type: 'unit.state', unitId: 'rh', state: 'done' })), true);
});

test('units join and leave; usage, approvals and the channel update', () => {
  const s = createFeedStore();
  const snap = fixtureSnapshot();
  s.applySnapshot(snap);
  const b2 = FIXTURE_TIMELINE.find((t) => t.body.type === 'unit.joined')!.body;
  s.applyEvent({ ...b2, seq: 2, at: snap.at } as FeedEvent);
  assert.ok(s.unit('b2'));
  s.applyEvent(ev(3, { type: 'unit.left', unitId: 'ds' }));
  assert.equal(s.unit('ds'), undefined);
  s.applyEvent(ev(4, { type: 'approvals', pending: 2 }));
  assert.equal(s.state.snapshot?.approvalsPending, 2);
  s.applyEvent(ev(5, { type: 'usage', usage: { ...snap.usage[0], session: { usedPct: 40, resetsAt: null } } }));
  assert.equal(s.state.snapshot?.usage.find((u) => u.provider === 'claude')?.session.usedPct, 40);
  s.applyEvent(ev(6, { type: 'channel.message', message: { id: 'z', at: snap.at, from: 'cc', to: 'b2', text: 'hi' } }));
  assert.equal(s.state.snapshot?.channel.at(-1)?.text, 'hi');
});

test('the snapshot the store holds is its own copy', () => {
  const s = createFeedStore();
  const snap = fixtureSnapshot();
  s.applySnapshot(snap);
  snap.units[0].state = 'paused';
  assert.equal(s.unit(snap.units[0].id)?.state, 'working');
});

test('snapshots are read-only: deep-frozen, and every event makes a new one', () => {
  const s = createFeedStore();
  s.applySnapshot(fixtureSnapshot());
  const before = s.state.snapshot!;
  assert.ok(Object.isFrozen(before) && Object.isFrozen(before.units) && Object.isFrozen(before.units[0]));
  assert.throws(() => {
    (before.units[0] as { state: string }).state = 'paused';
  }, TypeError);
  s.applyEvent(ev(2, { type: 'unit.state', unitId: 'rh', state: 'done' }));
  const after = s.state.snapshot!;
  assert.notEqual(after, before);
  assert.equal(before.units.find((u) => u.id === 'rh')?.state, 'working', 'the old snapshot is untouched');
  assert.equal(after.units.find((u) => u.id === 'rh')?.state, 'done');
});

test('status: connecting before the first snapshot, live after it, resyncing after a gap', () => {
  const s = createFeedStore();
  const seen: string[] = [];
  s.subscribe((st) => seen.push(st.status));
  assert.equal(s.state.status, 'connecting');
  assert.equal(s.applyEvent(ev(2, { type: 'approvals', pending: 1 })), false, 'nothing applies before a snapshot');
  s.applySnapshot(fixtureSnapshot());
  s.applyEvent(ev(2, { type: 'approvals', pending: 1 }));
  s.applyEvent(ev(9, { type: 'approvals', pending: 2 }));
  s.applyEvent(ev(2, { type: 'approvals', pending: 3 })); // a duplicate while resyncing: ignored, still resyncing
  assert.deepEqual(seen, ['live', 'live', 'resyncing']);
  assert.equal(s.state.snapshot?.approvalsPending, 1);
});

test('the fixture is labelled as sample data and hands out its timeline once, in order', () => {
  const f = createFixtureFeed();
  assert.equal(f.snapshot().fixture, true);
  assert.equal(f.due(0).length, 0);
  const first = f.due(1000);
  assert.deepEqual(first.map((e) => [e.seq, e.type]), [[2, 'unit.joined']]);
  const rest = f.due(60_000);
  assert.equal(rest.length, FIXTURE_TIMELINE.length - 1);
  assert.deepEqual(
    rest.map((e) => e.seq),
    rest.map((_, n) => 3 + n),
  );
  assert.equal(f.due(120_000).length, 0);
  // and every event applies cleanly in order after the snapshot
  const s = createFeedStore();
  s.applySnapshot(f.snapshot());
  for (const e of [...first, ...rest]) assert.equal(s.applyEvent(e), true, `${e.seq} ${e.type}`);
});

test("the fixture's Codex usage is unknown: nothing reported, never a guessed number", () => {
  const codex = fixtureSnapshot().usage.find((u) => u.provider === 'codex')!;
  assert.equal(codex.readAt, null);
  assert.deepEqual([codex.session.usedPct, codex.weekly.usedPct, codex.todayShareOfWeeklyPct], [null, null, null]);
});
