// Ordering, versioning and reconnect resync: server (fake adapter + protocol handler) and
// client (ClientStore) wired through an in-memory "transport" the test controls.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ClientStore } from '../../api/client.js';
import { applyEvent, type EventEnvelope } from '../../api/events.js';
import type { ClientMessage, ServerMessage } from '../../api/protocol.js';
import { handleClientMessage } from '../../server/adapter.js';
import { FakeBackend } from '../../server/fake-adapter.js';
import { createFixtureBackend } from '../../server/fixtures.js';

/** A client connected to a backend, with the push channel under test control. */
function wire(b: FakeBackend) {
  const sent: ClientMessage[] = [];
  const pushed: EventEnvelope[] = [];
  const store = new ClientStore({
    send: (m) => {
      sent.push(m);
      for (const reply of handleClientMessage(b, m)) store.receive(reply);
    },
  });
  b.subscribe((env) => pushed.push(env));
  return { store, sent, pushed };
}

test('a client starts from the authoritative snapshot and then follows events in order', () => {
  const b = createFixtureBackend();
  const { store, pushed } = wire(b);
  assert.equal(store.state, null);
  assert.equal(store.status, 'connecting');

  store.connect();
  assert.equal(store.status, 'live');
  assert.deepEqual(store.state, b.snapshot());

  b.report('fx-builder', 'done');
  b.say('fx-builder', 'Lighting pass pushed');
  store.receive({ type: 'events', events: pushed.splice(0) });
  assert.deepEqual(store.state, b.snapshot(), 'client and server agree after applying the same events');
});

test('duplicates are ignored; a gap stops applying and asks for exactly the missing events', () => {
  const b = createFixtureBackend();
  const { store, sent, pushed } = wire(b);
  store.connect();
  const base = store.state!.seq;

  b.report('fx-builder', 'done');       // base+1
  b.report('fx-reviewer', 'needs-you'); // base+2
  b.report('fx-chief', 'idle');         // base+3
  const [e1, e2, e3] = pushed.splice(0);

  store.receive({ type: 'events', events: [e1] });
  store.receive({ type: 'events', events: [e1] }); // duplicate
  assert.equal(store.state!.seq, base + 1);

  // e2 is lost in transit: e3 arrives first. The store must not apply e3 on a stale base.
  const sentBefore = sent.length;
  const fakeSend: ServerMessage[] = [];
  const isolated = new ClientStore({ send: (m) => fakeSend.push(...handleClientMessage(b, m)) });
  isolated.receive({ type: 'snapshot', snapshot: { ...store.state! } });
  isolated.receive({ type: 'events', events: [e3] });
  assert.equal(isolated.status, 'resyncing');
  assert.equal(isolated.state!.seq, base + 1, 'nothing after the gap was applied');
  assert.equal(isolated.resyncs, 1);
  assert.deepEqual(fakeSend, [{ type: 'events', events: [e2, e3] }], 'the server replays from the last good seq');
  for (const m of fakeSend) isolated.receive(m);
  assert.equal(isolated.status, 'live');
  assert.deepEqual(isolated.state, b.snapshot());
  assert.equal(sent.length, sentBefore, 'the main client was not disturbed');
});

test('reconnect within the log resumes with events; an empty replay brings the client back to live', () => {
  const b = createFixtureBackend();
  const { store, sent, pushed } = wire(b);
  store.connect();
  pushed.length = 0;

  // Disconnected: these pushes never arrive.
  b.report('fx-builder', 'done');
  b.say('fx-builder', 'Pushed');
  store.connect();
  const lastHello = sent.at(-1);
  assert.equal(lastHello?.type, 'hello');
  assert.deepEqual(lastHello?.type === 'hello' && lastHello.resume, { epoch: 'fixture-epoch-1', seq: b.snapshot().seq - 2 });
  assert.equal(store.status, 'live');
  assert.deepEqual(store.state, b.snapshot());

  store.connect(); // nothing new
  assert.equal(store.status, 'live');
});

test('a server restart (new epoch) or a trimmed log forces a fresh snapshot, never a guess', () => {
  const first = createFixtureBackend();
  const { store } = wire(first);
  store.connect();
  const oldSeq = store.state!.seq;

  // Restart: same data, new epoch, seq starts again.
  const restarted = new FakeBackend({ epoch: 'fixture-epoch-2', now: () => Date.parse('2026-12-01T17:31:00Z'), timeZone: 'America/New_York' });
  const replies = handleClientMessage(restarted, { type: 'hello', apiVersion: 1, resume: { epoch: 'fixture-epoch-1', seq: oldSeq } });
  assert.equal(replies[0].type, 'snapshot');

  // Trimmed log: a small log limit drops early events.
  const small = new FakeBackend({ epoch: 'e', now: () => 0, timeZone: 'UTC', logLimit: 2 });
  small.reportUsage('claude', { observedAt: '1970-01-01T00:00:00.000Z', source: { kind: 'fixture', label: 'x' }, weekly: { usedPct: 1, resetsAt: null } });
  small.reportUsage('claude', { observedAt: '1970-01-01T00:00:00.000Z', source: { kind: 'fixture', label: 'x' }, weekly: { usedPct: 2, resetsAt: null } });
  small.reportUsage('claude', { observedAt: '1970-01-01T00:00:00.000Z', source: { kind: 'fixture', label: 'x' }, weekly: { usedPct: 3, resetsAt: null } });
  assert.equal(small.eventsSince('e', 0), null, 'event 1 was trimmed, so a snapshot is required');
  assert.equal(small.eventsSince('e', 1)?.length, 2);
  assert.equal(small.eventsSince('e', 99), null, 'a position ahead of the server is not trusted');
  assert.equal(handleClientMessage(small, { type: 'hello', apiVersion: 1, resume: { epoch: 'e', seq: 0 } })[0].type, 'snapshot');

  // The client side: events from another epoch trigger a resync instead of being applied.
  const before = store.state!;
  store.receive({ type: 'events', events: [{ epoch: 'other', seq: before.seq + 1, at: before.generatedAt, event: { type: 'worker.left', workerId: 'fx-chief' } }] });
  assert.equal(store.state!.workers.some((w) => w.id === 'fx-chief'), true);
});

test('applyEvent refuses out-of-order or foreign events, so no caller can fold them by accident', () => {
  const b = createFixtureBackend();
  const snap = b.snapshot();
  const ev = { type: 'worker.left' as const, workerId: 'fx-chief' };
  assert.throws(() => applyEvent(snap, { epoch: snap.epoch, seq: snap.seq + 2, at: snap.generatedAt, event: ev }), /does not follow/);
  assert.throws(() => applyEvent(snap, { epoch: 'x', seq: snap.seq + 1, at: snap.generatedAt, event: ev }), /epoch/);
  const next = applyEvent(snap, { epoch: snap.epoch, seq: snap.seq + 1, at: snap.generatedAt, event: ev });
  assert.equal(snap.workers.length - 1, next.workers.length);
  assert.notEqual(snap, next, 'the input snapshot is not mutated');
});

test('the protocol handler rejects malformed messages, unknown versions and bad commands', () => {
  const b = createFixtureBackend();
  assert.equal(handleClientMessage(b, 'hello')[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'hello', apiVersion: 2, resume: null })[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'hello', apiVersion: 1, resume: { epoch: 'x', seq: -1 } })[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'command', id: 'c1', command: { type: 'worker.merge', workerId: 'fx-chief' } })[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'command', id: 'c1', command: { type: 'worker.talk', workerId: 'fx-chief', text: '   ' } })[0].type, 'error');
  const ok = handleClientMessage(b, { type: 'command', id: 'c2', command: { type: 'worker.pause', workerId: 'fx-chief', extra: 'dropped' } });
  assert.deepEqual(ok, [{ type: 'command-result', id: 'c2', result: { ok: true, seq: b.snapshot().seq } }]);
});
