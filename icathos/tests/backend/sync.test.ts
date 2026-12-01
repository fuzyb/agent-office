// Ordering, versioning and reconnect resync: server (fake adapter + protocol handler) and
// client (ClientStore) joined by an asynchronous "transport" whose delivery order the test
// controls, so delayed, dropped, duplicated and reordered messages can all be reproduced.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ClientStore } from '../../api/client.js';
import { applyEvent, type ReadonlyEnvelope } from '../../api/events.js';
import type { ClientMessage, ServerMessage } from '../../api/protocol.js';
import { handleClientMessage } from '../../server/adapter.js';
import { FakeBackend } from '../../server/fake-adapter.js';
import { createFixtureBackend } from '../../server/fixtures.js';

/**
 * A client and a backend with nothing delivered automatically. `outbox` holds what the client
 * sent; `answer()` runs the server on the oldest request and queues the reply in `inbox`;
 * pushes from the backend also queue in `inbox`. `deliver()` hands queued messages over.
 */
function harness(b: FakeBackend) {
  const outbox: ClientMessage[] = [];
  const inbox: ServerMessage[] = [];
  const store = new ClientStore({ send: (m) => outbox.push(m) });
  b.subscribe((env) => inbox.push({ type: 'events', events: [env] }));
  return {
    store, outbox, inbox,
    /** Run the server on the oldest pending client message; returns its replies (also queued). */
    answer(): ServerMessage[] {
      const m = outbox.shift();
      assert.ok(m, 'there is a client message to answer');
      const replies = handleClientMessage(b, m);
      inbox.push(...replies);
      return replies;
    },
    /** Deliver queued server messages (all, or the ones `pick` selects, in queue order). */
    deliver(pick?: (m: ServerMessage, i: number) => boolean) {
      const keep: ServerMessage[] = [];
      const take: ServerMessage[] = [];
      inbox.forEach((m, i) => ((pick ? pick(m, i) : true) ? take : keep).push(m));
      inbox.length = 0;
      inbox.push(...keep);
      for (const m of take) store.receive(m);
    },
    drop() { inbox.length = 0; },
  };
}

const pushes = (inbox: ServerMessage[]): ReadonlyEnvelope[] =>
  inbox.flatMap((m) => (m.type === 'events' ? [...m.events] : []));

test('a client starts from the authoritative snapshot and then follows events in order', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  assert.equal(h.store.state, null);
  h.store.connect();
  assert.equal(h.store.status, 'connecting');
  h.answer();
  h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());

  b.report('fx-builder', 'done');
  b.say('fx-builder', 'Lighting pass pushed');
  h.deliver();
  assert.deepEqual(h.store.state, b.snapshot(), 'client and server agree after applying the same events');
});

test('REGRESSION (review 3): an old duplicate arriving during an unresolved resync does not make the client live', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  const n = h.store.state!.seq;

  // An earlier push (seq n) that the transport duplicates later.
  const dupOfN = b.eventsSince(b.snapshot().epoch, n - 1)!;
  b.report('fx-builder', 'done');       // n+1, lost
  b.report('fx-reviewer', 'needs-you'); // n+2
  const [, e2] = pushes(h.inbox);
  h.drop();

  h.store.receive({ type: 'events', events: [e2] }); // gap
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.outbox.length, 1, 'one resync hello sent');

  h.store.receive({ type: 'events', events: dupOfN }); // old duplicate, before the replay
  assert.equal(h.store.status, 'resyncing', 'still resyncing: nothing confirmed it is caught up');
  assert.equal(h.store.state!.seq, n);

  h.store.receive({ type: 'events', events: [e2] }); // the gapped push again
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.outbox.length, 1, 'no hello storm while one is outstanding');

  // The delayed replay finally arrives.
  h.answer();
  h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
});

test('a delayed replay is not confused with a later push; replies to superseded hellos are ignored', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();

  h.store.connect(); // reconnect #1 (hello h2)
  h.store.connect(); // reconnect #2 before #1 was answered (hello h3)
  const first = h.answer(); // answer to h2 (stale)
  assert.equal(first[0].type, 'resumed');
  h.deliver();
  assert.equal(h.store.status, 'resyncing', 'an answer to a superseded hello does not end the resync');

  b.report('fx-chief', 'idle'); // a push between the two answers
  h.deliver();
  assert.equal(h.store.status, 'resyncing', 'an ordinary push does not end the resync');
  assert.deepEqual(h.store.state, b.snapshot(), 'but contiguous pushes are still applied');

  h.answer(); // answer to h3
  h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
});

test('an empty caught-up replay confirms the resync; a dropped reply leaves the client resyncing until reconnect', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();

  h.store.connect();
  const replies = h.answer();
  assert.deepEqual(replies.map((r) => r.type === 'resumed' && r.events.length), [0], 'an empty resumed answer');
  h.deliver();
  assert.equal(h.store.status, 'live');

  h.store.connect();
  h.answer();
  h.drop(); // the reply is lost
  b.report('fx-chief', 'idle');
  h.deliver();
  assert.equal(h.store.status, 'resyncing', 'never claims live without the answer');
  h.store.connect(); // the transport reconnects
  h.answer(); h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
});

test('reconnect within the log resumes with exactly the missed events', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  const before = h.store.state!.seq;

  b.report('fx-builder', 'done');
  b.say('fx-builder', 'Pushed');
  h.drop(); // disconnected: pushes lost
  h.store.connect();
  const hello = h.outbox[0];
  assert.deepEqual(hello.type === 'hello' && hello.resume, { epoch: 'fixture-epoch-1', seq: before });
  const [reply] = h.answer();
  assert.equal(reply.type, 'resumed');
  assert.deepEqual(reply.type === 'resumed' && reply.events.map((e) => e.seq), [before + 1, before + 2]);
  h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
});

test('a server restart (new epoch) gets a fresh snapshot; foreign-epoch pushes trigger a resync, never a merge', () => {
  const first = createFixtureBackend();
  const h = harness(first);
  h.store.connect(); h.answer(); h.deliver();

  // Restart: new epoch. The old client's resume is answered with a snapshot.
  const restarted = new FakeBackend({ epoch: 'fixture-epoch-2', now: () => Date.parse('2026-12-01T17:31:00Z'), timeZone: 'America/New_York' });
  const before = h.store.state!;
  h.store.receive({ type: 'events', events: [{ epoch: 'fixture-epoch-2', seq: 1, at: before.generatedAt, event: { type: 'worker.left', workerId: 'fx-chief' } }] });
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.store.state!.workers.some((w) => w.id === 'fx-chief'), true, 'the foreign event was not applied');
  const hello = h.outbox.shift()!;
  const replies = handleClientMessage(restarted, hello);
  assert.equal(replies[0].type, 'snapshot');
  for (const r of replies) h.store.receive(r);
  assert.equal(h.store.status, 'live');
  assert.equal(h.store.state!.epoch, 'fixture-epoch-2');
  assert.deepEqual(h.store.state, restarted.snapshot());
});

test('a trimmed log or a position ahead of the server gets a snapshot', () => {
  const small = new FakeBackend({ epoch: 'e', now: () => 0, timeZone: 'UTC', logLimit: 2 });
  const src = { kind: 'fixture' as const, label: 'x' };
  for (const pct of [1, 2, 3]) small.reportUsage('claude', { observedAt: '1970-01-01T00:00:00.000Z', source: src, weekly: { usedPct: pct, resetsAt: null } });
  assert.equal(small.eventsSince('e', 0), null, 'event 1 was trimmed');
  assert.equal(small.eventsSince('e', 1)?.length, 2);
  assert.equal(small.eventsSince('e', 99), null);
  assert.equal(handleClientMessage(small, { type: 'hello', id: 'h', apiVersion: 1, resume: { epoch: 'e', seq: 0 } })[0].type, 'snapshot');
});

test('applyEvent refuses out-of-order or foreign events', () => {
  const snap = createFixtureBackend().snapshot();
  const ev = { type: 'worker.left' as const, workerId: 'fx-chief' };
  assert.throws(() => applyEvent(snap, { epoch: snap.epoch, seq: snap.seq + 2, at: snap.generatedAt, event: ev }), /does not follow/);
  assert.throws(() => applyEvent(snap, { epoch: 'x', seq: snap.seq + 1, at: snap.generatedAt, event: ev }), /epoch/);
  const next = applyEvent(snap, { epoch: snap.epoch, seq: snap.seq + 1, at: snap.generatedAt, event: ev });
  assert.equal(snap.workers.length - 1, next.workers.length);
});

test('the protocol handler rejects malformed messages, unknown versions and bad commands', () => {
  const b = createFixtureBackend();
  assert.equal(handleClientMessage(b, 'hello')[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'hello', apiVersion: 1, resume: null })[0].type, 'error', 'hello needs an id');
  assert.equal(handleClientMessage(b, { type: 'hello', id: 'h', apiVersion: 2, resume: null })[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'hello', id: 'h', apiVersion: 1, resume: { epoch: 'x', seq: -1 } })[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'command', id: 'c1', command: { type: 'worker.merge', workerId: 'fx-chief' } })[0].type, 'error');
  assert.equal(handleClientMessage(b, { type: 'command', id: 'c1', command: { type: 'worker.talk', workerId: 'fx-chief', text: '   ' } })[0].type, 'error');
  const ok = handleClientMessage(b, { type: 'command', id: 'c2', command: { type: 'worker.pause', workerId: 'fx-chief', extra: 'dropped' } });
  assert.deepEqual(ok, [{ type: 'command-result', id: 'c2', result: { ok: true, seq: b.snapshot().seq } }]);
});
