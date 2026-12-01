// The scene's TEMPORARY fixture store (until #21's ClientStore): a snapshot, then events of the same epoch in
// strict order; frozen, read-only state; resyncing is not live. The fixture is deterministic, labelled sample data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventEnvelope, IcathosEvent } from '../../scene/feed/api-temporary.js';
import { FIXTURE_EPOCH, FIXTURE_TIMELINE, createFixtureFeed, fixtureSnapshot } from '../../scene/feed/fixture.js';
import { createFeedStore } from '../../scene/feed/store.js';

const env = (seq: number, event: IcathosEvent, epoch = FIXTURE_EPOCH): EventEnvelope => ({ epoch, seq, at: '2026-12-01T19:00:01.000Z', event });
const state = (workerId: string, s: 'working' | 'needs-you' | 'done' | 'paused'): IcathosEvent => ({ type: 'worker.state', workerId, state: s });

test('a snapshot, then events with seq exactly +1, change exactly what they say', () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  assert.equal(s.worker('fx3-reviewer')?.state, 'working');
  assert.equal(s.applyEvent(env(1, state('fx3-reviewer', 'needs-you'))), true);
  assert.equal(s.worker('fx3-reviewer')?.state, 'needs-you');
  assert.equal(s.applyEvent(env(2, { type: 'worker.message', workerId: 'fx3-reviewer', text: 'look' })), true);
  assert.equal(s.worker('fx3-reviewer')?.lastMessage, 'look');
  assert.equal(s.state.snapshot?.seq, 2);
});

test('old and duplicate events are ignored', () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  s.applyEvent(env(1, state('fx3-reviewer', 'done')));
  assert.equal(s.applyEvent(env(1, state('fx3-reviewer', 'working'))), false);
  assert.equal(s.worker('fx3-reviewer')?.state, 'done');
  assert.equal(s.state.status, 'live', 'a duplicate while live changes nothing');
});

test('a gap, or another epoch, starts a resync; nothing applies until a fresh snapshot', () => {
  for (const [bad, epoch] of [
    [env(3, state('fx3-reviewer', 'done')), FIXTURE_EPOCH],
    [env(1, state('fx3-reviewer', 'done'), 'other-epoch'), 'other-epoch'],
  ] as const) {
    const s = createFeedStore();
    s.receiveSnapshot(s.connect(), fixtureSnapshot());
    assert.equal(s.applyEvent(bad), false);
    assert.equal(s.state.status, 'resyncing');
    assert.equal(s.applyEvent(env(1, state('fx3-reviewer', 'done'))), false, 'not even an in-order-looking push ends a resync');
    assert.equal(s.state.status, 'resyncing');
    assert.equal(s.worker('fx3-reviewer')?.state, 'working');
    assert.equal(s.receiveSnapshot('r-old', { ...fixtureSnapshot(), seq: 10 }), false, "a snapshot that doesn't answer the resync is ignored");
    assert.equal(s.state.status, 'resyncing');
    assert.ok(s.state.pending, 'the resync has its own request id');
    assert.equal(s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), epoch, seq: 10 }), true);
    assert.equal(s.state.status, 'live', "only the resync's own answer ends it");
    assert.equal(s.applyEvent(env(11, state('fx3-reviewer', 'done'), epoch)), true);
  }
});

test('workers join (kept sorted by id, as the contract does) and leave', () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  const hired = FIXTURE_TIMELINE.find((t) => t.event.type === 'worker.hired')!.event;
  s.applyEvent(env(1, hired));
  assert.ok(s.worker('fx6-builder'));
  const ids = s.state.snapshot!.workers.map((w) => w.id);
  assert.deepEqual(ids, [...ids].sort());
  s.applyEvent(env(2, { type: 'worker.left', workerId: 'fx5-designer' }));
  assert.equal(s.worker('fx5-designer'), undefined);
});

test('snapshots are read-only: deep-frozen, and every event makes a new one', () => {
  const s = createFeedStore();
  const input = structuredClone(fixtureSnapshot()); // the fixture itself is frozen: copy before changing anything
  s.receiveSnapshot(s.connect(), input);
  (input.workers[0] as { state: string }).state = 'paused';
  assert.equal(s.worker(input.workers[0].id)?.state, 'working', 'the store keeps its own copy');
  const before = s.state.snapshot!;
  assert.ok(Object.isFrozen(before) && Object.isFrozen(before.workers) && Object.isFrozen(before.workers[0]));
  assert.throws(() => {
    (before.workers[0] as { state: string }).state = 'paused';
  }, TypeError);
  s.applyEvent(env(1, state('fx3-reviewer', 'done')));
  assert.notEqual(s.state.snapshot, before);
  assert.equal(before.workers.find((w) => w.id === 'fx3-reviewer')?.state, 'working', 'the old snapshot is untouched');
});

test('status: connecting before the first snapshot, live after it, resyncing after a gap', () => {
  const s = createFeedStore();
  const seen: string[] = [];
  s.subscribe((st) => seen.push(st.status));
  assert.equal(s.state.status, 'connecting');
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  s.applyEvent(env(1, state('fx3-reviewer', 'done')));
  s.applyEvent(env(9, state('fx3-reviewer', 'working')));
  s.applyEvent(env(1, state('fx3-reviewer', 'working'))); // a duplicate while resyncing: ignored, still resyncing
  assert.deepEqual(seen, ['connecting', 'live', 'live', 'resyncing']);
});

test('an event seen before the first snapshot counts: a snapshot behind it does not make the map live', () => {
  const s = createFeedStore();
  const id = s.connect();
  assert.equal(s.applyEvent(env(1, state('fx3-reviewer', 'done'))), false, 'nothing applies before a snapshot');
  s.receiveSnapshot(id, fixtureSnapshot()); // seq 0, but seq 1 was seen
  assert.equal(s.state.status, 'resyncing');
  s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), seq: 1 });
  assert.equal(s.state.status, 'live');
});

test("the fixture is labelled as fixture data, in the contract's words", () => {
  const snap = fixtureSnapshot();
  assert.deepEqual(snap.origin, { kind: 'fixture', label: 'FIXTURE: sample data, not live workers' });
  assert.equal(snap.apiVersion, 1);
});

test('the fixture hands out its timeline once, in order, and answers a resync with its current snapshot', () => {
  const f = createFixtureFeed();
  assert.equal(f.due(0).length, 0);
  const first = f.due(1000);
  assert.deepEqual(first.map((e) => [e.seq, e.event.type]), [[1, 'worker.hired']]);
  const rest = f.due(60_000);
  assert.equal(rest.length, FIXTURE_TIMELINE.length - 1);
  assert.deepEqual(rest.map((e) => e.seq), rest.map((_, n) => 2 + n));
  assert.equal(f.due(120_000).length, 0);
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), f.snapshot());
  for (const e of [...first, ...rest]) assert.equal(s.applyEvent(e), true, `${e.seq} ${e.event.type}`);
  assert.deepEqual(f.current(), s.state.snapshot, "the fixture's current snapshot is what the events built");
});

test('every snapshot request has an id, and only the snapshot answering it is applied', () => {
  const s = createFeedStore();
  const first = s.connect();
  assert.equal(s.state.status, 'connecting');
  const second = s.connect(); // a reconnect supersedes the first request
  assert.notEqual(first, second);
  assert.equal(s.receiveSnapshot(first, fixtureSnapshot()), false, 'an answer to an older request is ignored');
  assert.equal(s.state.snapshot, null);
  assert.equal(s.receiveSnapshot(second, fixtureSnapshot()), true);
  assert.equal(s.state.status, 'live');
  assert.equal(s.state.pending, null);
  assert.equal(s.receiveSnapshot(second, fixtureSnapshot()), false, 'a repeated answer while live is ignored');
});

test("the fixture data is frozen, like the contract's", () => {
  const snap = fixtureSnapshot();
  assert.ok(Object.isFrozen(snap) && Object.isFrozen(snap.workers[0]) && Object.isFrozen(snap.origin));
  assert.ok(Object.isFrozen(FIXTURE_TIMELINE) && Object.isFrozen(FIXTURE_TIMELINE[0].event));
  assert.ok(createFixtureFeed().due(1000).every((e) => Object.isFrozen(e)));
});

// The rule for the renderer, whatever the final API: track the highest seq seen, and never show live while any
// observed gap is uncovered; recover with a fresh snapshot.

test('a late reply that does not cover the gap leaves the map not live, and a fresh snapshot is asked for', () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  s.applyEvent(env(1, state('fx3-reviewer', 'done')));
  s.applyEvent(env(4, state('fx3-reviewer', 'working'))); // a gap: 2 and 3 are missing
  const first = s.state.pending!;
  assert.equal(s.receiveSnapshot(first, { ...fixtureSnapshot(), seq: 2 }), true);
  assert.equal(s.state.snapshot?.seq, 2, 'the newer data is kept');
  assert.equal(s.state.status, 'resyncing', 'but seq 4 was seen, so it is not live');
  assert.ok(s.state.pending && s.state.pending !== first, 'and a fresh snapshot is asked for');
  assert.equal(s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), seq: 4 }), true);
  assert.equal(s.state.status, 'live');
});

test('events seen while resyncing raise the bar too', () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  s.applyEvent(env(3, state('fx3-reviewer', 'done'))); // gap
  s.applyEvent(env(6, state('fx3-reviewer', 'done'))); // seen during the resync
  s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), seq: 4 });
  assert.equal(s.state.status, 'resyncing');
  s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), seq: 6 });
  assert.equal(s.state.status, 'live');
});

test('a gap seen in another epoch is covered only by a snapshot of that epoch', () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  s.applyEvent(env(2, state('fx3-reviewer', 'done'), 'epoch-b')); // the server restarted
  s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), seq: 9 }); // a late reply from the old epoch
  assert.equal(s.state.status, 'resyncing');
  s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), epoch: 'epoch-b', seq: 2 });
  assert.equal(s.state.status, 'live');
});

test("a fresh snapshot of a new epoch supersedes a gap seen in the old one", () => {
  const s = createFeedStore();
  s.receiveSnapshot(s.connect(), fixtureSnapshot());
  s.applyEvent(env(3, state('fx3-reviewer', 'done'))); // gap in the old epoch
  s.receiveSnapshot(s.state.pending!, { ...fixtureSnapshot(), epoch: 'epoch-b', seq: 0 });
  assert.equal(s.state.status, 'live');
});
