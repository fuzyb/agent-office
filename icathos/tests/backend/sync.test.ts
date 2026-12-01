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
  const fromRestarted: ReadonlyEnvelope[] = [];
  restarted.subscribe((env) => fromRestarted.push(env));
  restarted.hire({ ...createFixtureBackend().snapshot().workers[0], id: 'fx-new', taskId: null }); // its seq 1, pushed to the old client
  h.store.receive({ type: 'events', events: fromRestarted });
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.store.state!.workers.some((w) => w.id === 'fx-new'), false, 'the foreign-epoch event was not applied');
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

// ── Review 21 round 2, finding 3: an answer computed before a later gap cannot end a resync ──

/** Run the server on the oldest client message but HOLD its reply (the test delivers it later). */
function hold(b: FakeBackend, outbox: ClientMessage[]): ServerMessage[] {
  const m = outbox.shift();
  assert.ok(m, 'there is a client message to answer');
  return handleClientMessage(b, m);
}

const usageBump = (b: FakeBackend, pct: number) =>
  b.reportUsage('claude', { observedAt: '2026-12-01T15:00:00.000Z', source: { kind: 'fixture', label: 'x' }, weekly: { usedPct: pct, resetsAt: null } });

test('REGRESSION (review 21 r2): reply computed at seq 2, seq 3 lost, seq 4 seen, old reply delivered: still resyncing, one follow-up, then live', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  assert.equal(h.store.state!.seq, 2);

  h.store.connect();                     // reconnect: hello resume seq 2
  const held = hold(b, h.outbox);        // correlated EMPTY resumed at seq 2, delayed in transit
  assert.deepEqual(held.map((m) => m.type === 'resumed' && m.events.length), [0]);
  b.report('fx-builder', 'done');        // seq 3: push lost
  b.report('fx-chief', 'needs-you');     // seq 4: push delivered
  const [, e4] = pushes(h.inbox);
  h.drop();
  h.store.receive({ type: 'events', events: [e4] });
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.outbox.length, 0, 'no second hello while one is outstanding');

  for (const m of held) h.store.receive(m); // the old reply finally arrives
  assert.equal(h.store.status, 'resyncing', 'seq 4 was seen; a reply cut at seq 2 cannot confirm caught up');
  assert.equal(h.store.state!.seq, 2);
  assert.equal(h.outbox.length, 1, 'exactly one bounded follow-up hello');
  const next = h.outbox[0];
  assert.deepEqual(next.type === 'hello' && next.resume, { epoch: 'fixture-epoch-1', seq: 2 });

  h.answer(); h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
  assert.equal(h.outbox.length, 0, 'nothing further requested once covered');
});

test('the same holds for a snapshot reply (trimmed log) computed before a later gap', () => {
  const b = new FakeBackend({ epoch: 'e', now: () => Date.parse('2026-12-01T15:00:00Z'), timeZone: 'UTC', logLimit: 1 });
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  usageBump(b, 1); usageBump(b, 2); h.drop(); // missed while away; the log keeps only one event
  h.store.connect();
  const held = hold(b, h.outbox);
  assert.equal(held[0].type, 'snapshot', 'trimmed log: the answer is a snapshot at seq 2');
  usageBump(b, 3); usageBump(b, 4);           // 3 lost, 4 seen
  const [, e4] = pushes(h.inbox); h.drop();
  h.store.receive({ type: 'events', events: [e4] });
  for (const m of held) h.store.receive(m);
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.store.state!.seq, 2);
  assert.equal(h.outbox.length, 1);
  h.answer(); h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
});

test('a server restart seen while a reply is pending: the old-epoch reply cannot settle; the follow-up gets the new epoch', () => {
  const first = createFixtureBackend();
  const h = harness(first);
  h.store.connect(); h.answer(); h.deliver();
  h.store.connect();
  const held = hold(first, h.outbox);         // old epoch, empty resumed, delayed

  const second = new FakeBackend({ epoch: 'fixture-epoch-2', now: () => Date.parse('2026-12-01T17:31:00Z'), timeZone: 'America/New_York' });
  const pushed: ReadonlyEnvelope[] = [];
  second.subscribe((env) => pushed.push(env));
  usageBump(second, 1);                       // the restarted server's first push reaches the client
  h.store.receive({ type: 'events', events: pushed });
  assert.equal(h.store.status, 'resyncing');
  assert.equal(h.store.state!.epoch, 'fixture-epoch-1', 'the foreign-epoch push was not applied');

  for (const m of held) h.store.receive(m);
  assert.equal(h.store.status, 'resyncing', 'a new epoch was seen; the old-epoch reply cannot confirm it');
  assert.equal(h.outbox.length, 1);
  const replies = handleClientMessage(second, h.outbox.shift());
  assert.equal(replies[0].type, 'snapshot');
  for (const m of replies) h.store.receive(m);
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, second.snapshot());
});

test('an answer never replaces newer state already applied from pushes', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  const older = b.snapshot();                 // seq 2
  h.store.connect();
  const helloMsg = h.outbox.shift()!;
  assert.equal(helloMsg.type, 'hello');
  b.report('fx-builder', 'done');             // seq 3, delivered
  b.say('fx-builder', 'Pushed');              // seq 4, delivered
  h.deliver();
  assert.equal(h.store.state!.seq, 4);
  // A correlated answer computed earlier, at seq 2, arrives last.
  h.store.receive({ type: 'snapshot', id: helloMsg.type === 'hello' ? helloMsg.id : '', snapshot: older });
  assert.equal(h.store.state!.seq, 4, 'the older snapshot did not overwrite seq 4');
  assert.equal(h.store.status, 'live', 'the applied state covers everything seen');
  assert.deepEqual(h.store.state, b.snapshot());
});

test('no request storm: one hello outstanding; follow-ups are bounded; new evidence restarts the bound', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  const base = h.store.requests;
  // Pushes from an epoch this server never had: no answer can ever cover them.
  const bogus = (seq: number): ServerMessage => ({
    type: 'events',
    events: [{ epoch: 'nowhere', seq, at: b.snapshot().generatedAt, event: { type: 'worker.message', workerId: 'fx-chief', text: 'x' } }],
  });
  let n = 0;
  for (let i = 0; i < 20; i++) h.store.receive(bogus(++n));
  assert.equal(h.store.requests - base, 1, '20 gapped pushes, one hello');
  // Each answer is overtaken by more uncovered evidence seen while the hello is outstanding.
  for (let i = 0; i < 10 && h.outbox.length > 0; i++) {
    const held = hold(b, h.outbox);
    h.store.receive(bogus(++n));
    for (const m of held) h.store.receive(m);
  }
  assert.equal(h.store.requests - base, 1 + 3, 'the first hello plus maxFollowUps (3) follow-ups, then it waits');
  assert.equal(h.outbox.length, 0);
  assert.equal(h.store.status, 'resyncing', 'never claims live without covering what it saw');
  h.store.receive(bogus(++n));
  assert.equal(h.store.requests - base, 5, 'a new gapped push is new evidence: one more hello');
  // Evidence seen BEFORE a hello is covered by its answer (or obsolete): with nothing new while it is
  // outstanding, the answer settles the store, so a vanished epoch cannot block it for good.
  h.answer(); h.deliver();
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, b.snapshot());
});

// ── Review 21 round 3: a position the state has reached must not block a later reconnect ──

test('REGRESSION (review 21 r3): live pushes applied, office restarts, connect(): live after ONE hello, no follow-ups', () => {
  const first = createFixtureBackend();
  const h = harness(first);
  h.store.connect(); h.answer(); h.deliver();
  first.report('fx-builder', 'done');
  first.say('fx-builder', 'Pushed');
  h.deliver();                                // two live pushes applied
  assert.equal(h.store.status, 'live');
  assert.equal(h.store.state!.seq, 4);

  // The connection drops and the office restarts with a new epoch; nothing has been pushed yet.
  const second = new FakeBackend({ epoch: 'fixture-epoch-2', now: () => Date.parse('2026-12-01T17:31:00Z'), timeZone: 'America/New_York' });
  const before = h.store.requests;
  h.store.connect();
  for (const m of handleClientMessage(second, h.outbox.shift())) h.store.receive(m);
  assert.equal(h.store.status, 'live');
  assert.equal(h.store.requests - before, 1, 'exactly one hello, no follow-ups');
  assert.equal(h.outbox.length, 0);
  assert.deepEqual(h.store.state, second.snapshot());

  // Later epoch-2 pushes are followed normally.
  const pushed: ReadonlyEnvelope[] = [];
  second.subscribe((env) => pushed.push(env));
  usageBump(second, 5);
  h.store.receive({ type: 'events', events: pushed });
  assert.equal(h.store.status, 'live');
  assert.deepEqual(h.store.state, second.snapshot());
});

test('an unapplied old-epoch gap seen before a restart does not block the reconnect either', () => {
  const first = createFixtureBackend();
  const h = harness(first);
  h.store.connect(); h.answer(); h.deliver();
  first.report('fx-builder', 'done');          // seq 3, lost
  first.report('fx-chief', 'needs-you');       // seq 4, seen (gap) while live
  const [, e4] = pushes(h.inbox); h.drop();
  h.store.receive({ type: 'events', events: [e4] });
  assert.equal(h.store.status, 'resyncing');
  h.outbox.length = 0;                         // that resync's hello is lost with the connection

  const second = new FakeBackend({ epoch: 'fixture-epoch-2', now: () => Date.parse('2026-12-01T17:31:00Z'), timeZone: 'America/New_York' });
  const before = h.store.requests;
  h.store.connect();
  for (const m of handleClientMessage(second, h.outbox.shift())) h.store.receive(m);
  assert.equal(h.store.status, 'live', 'the old epoch is gone; the new snapshot is the whole truth');
  assert.equal(h.store.requests - before, 1);
  assert.deepEqual(h.store.state, second.snapshot());
});

test('same-epoch reconnect after applied pushes is live after one hello (control)', () => {
  const b = createFixtureBackend();
  const h = harness(b);
  h.store.connect(); h.answer(); h.deliver();
  b.report('fx-builder', 'done'); h.deliver();
  const before = h.store.requests;
  h.store.connect(); h.answer(); h.deliver();
  assert.equal(h.store.status, 'live');
  assert.equal(h.store.requests - before, 1);
  assert.deepEqual(h.store.state, b.snapshot());
});
