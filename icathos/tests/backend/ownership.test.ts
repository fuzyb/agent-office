// Review 21, findings 1 and 2: authoritative state cannot be changed by mutation from any
// side, and the worker ↔ task link invariant holds after every single event.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ClientStore } from '../../api/client.js';
import { applyEvent, linkProblems, type ReadonlyEnvelope, type ReadonlySnapshot } from '../../api/events.js';
import type { Task, Worker } from '../../api/model.js';
import { own } from '../../api/own.js';
import { handleClientMessage } from '../../server/adapter.js';
import { FakeBackend } from '../../server/fake-adapter.js';
import { createFixtureBackend, FIXTURE_TASKS, FIXTURE_WORKERS } from '../../server/fixtures.js';

/** Mutate through any reference, bypassing the readonly types like careless JS would. */
const mutable = (v: unknown) => v as Record<string, any>;

function connected(b: FakeBackend) {
  const store = new ClientStore({ send: (m) => handleClientMessage(b, m).forEach((r) => store.receive(r)) });
  b.subscribe((env) => store.receive({ type: 'events', events: [env] }));
  store.connect();
  return store;
}

test('REGRESSION (review 1): a client mutating its state changes neither the backend nor another fixture backend', () => {
  const b = createFixtureBackend();
  const other = createFixtureBackend();
  const store = connected(b);
  const before = JSON.stringify(b.snapshot());
  assert.throws(() => { mutable(store.state!.workers[0]).state = 'done'; }, TypeError);
  assert.throws(() => { mutable(store.state!.workers).push({}); }, TypeError);
  assert.throws(() => { mutable(store.state!.usage[0].weekly).usedPct = 99; }, TypeError);
  assert.equal(JSON.stringify(b.snapshot()), before, 'backend unchanged');
  assert.deepEqual(other.snapshot().workers, b.snapshot().workers, 'the second fixture backend is unchanged too');
  assert.notEqual(other.snapshot().workers[0], b.snapshot().workers[0], 'independent instances share no objects');
});

test('the backend snapshot, its log and replays are frozen', () => {
  const b = createFixtureBackend();
  assert.throws(() => { mutable(b.snapshot().workers[0]).name = 'x'; }, TypeError);
  assert.throws(() => { mutable(b.snapshot()).seq = 99; }, TypeError);
  const replay = b.eventsSince(b.snapshot().epoch, 0)!;
  assert.throws(() => { mutable(replay[0].event).type = 'worker.left'; }, TypeError);
  assert.throws(() => { mutable(replay).push({}); }, TypeError);
});

test('REGRESSION (review 1): a caller mutating what it passed in after hire/upsert/report changes nothing', () => {
  const b = new FakeBackend({ epoch: 'e', now: () => Date.parse('2026-12-01T15:00:00Z'), timeZone: 'UTC' });
  const worker: Worker = {
    id: 'w1', name: 'W1', role: 'developer', provider: 'claude', district: null, taskId: null, state: 'starting',
    stateSince: '2026-12-01T15:00:00.000Z', stateSource: 'fixture', blocker: null, lastMessage: null, hiredAt: '2026-12-01T15:00:00.000Z',
  };
  const task: Task = {
    id: 't1', title: 'T1', district: null, column: 'todo', ownerWorkerId: null, progress: { done: 1, planned: 3, label: null },
    pr: null, checks: 'unknown', blockers: [], updatedAt: '2026-12-01T15:00:00.000Z',
  };
  const blocker = { kind: 'needs-owner' as const, text: 'Permission prompt', since: '2026-12-01T15:00:00.000Z', waitingOn: null };
  const report = { observedAt: '2026-12-01T15:00:00.000Z', source: { kind: 'fixture' as const, label: 'x' }, weekly: { usedPct: 10, resetsAt: null } };
  b.hire(worker);
  b.upsertTask(task);
  b.report('w1', 'needs-you', blocker);
  b.reportUsage('claude', report);
  const before = JSON.stringify(b.snapshot());
  const log = JSON.stringify(b.eventsSince('e', 0));

  worker.name = 'changed'; worker.state = 'working';
  task.progress!.done = 3; task.blockers.push(blocker);
  blocker.text = 'changed';
  report.weekly.usedPct = 90;

  assert.equal(JSON.stringify(b.snapshot()), before);
  assert.equal(JSON.stringify(b.eventsSince('e', 0)), log, 'the replay log is unchanged too');
});

test('REGRESSION (review 1): a listener mutating its payload cannot corrupt later listeners, the log or replay', () => {
  const b = createFixtureBackend();
  const seen: string[] = [];
  b.subscribe((env) => {
    assert.throws(() => { mutable(env.event).workerId = 'fx-paused'; }, TypeError);
    assert.throws(() => { mutable(env).seq = 0; }, TypeError);
  });
  b.subscribe((env) => seen.push(JSON.stringify(env)));
  b.report('fx-builder', 'done');
  const [replayed] = b.eventsSince(b.snapshot().epoch, b.snapshot().seq - 1)!;
  assert.equal(JSON.stringify(replayed), seen[0], 'what was pushed is exactly what is replayed');
  assert.equal(b.snapshot().workers.find((w) => w.id === 'fx-builder')!.state, 'done');
});

test('a client handed a mutable message cannot be changed through it afterwards', () => {
  const b = createFixtureBackend();
  let store!: ClientStore;
  const wire: Record<string, any>[] = [];
  store = new ClientStore({
    send: (m) => handleClientMessage(b, m).forEach((r) => {
      const copy = JSON.parse(JSON.stringify(r)); // as if from a socket: plain mutable JSON
      wire.push(copy);
      store.receive(copy);
    }),
  });
  store.connect();
  wire[0].snapshot.workers[0].state = 'paused';
  assert.notEqual(store.state!.workers[0].state, 'paused');
  assert.deepEqual(store.state, b.snapshot());
});

test('applyEvent shares no objects with its inputs and freezes its output', () => {
  const snap = JSON.parse(JSON.stringify(createFixtureBackend().snapshot()));
  const env = { epoch: snap.epoch, seq: snap.seq + 1, at: snap.generatedAt, event: { type: 'worker.message', workerId: 'fx-chief', text: 'hi' } };
  const next = applyEvent(snap, env as ReadonlyEnvelope);
  snap.workers[0].name = 'changed';
  env.event.text = 'changed';
  assert.notEqual(next.workers[0].name, 'changed');
  assert.equal(next.workers.find((w) => w.id === 'fx-chief')!.lastMessage, 'hi');
  assert.ok(Object.isFrozen(next) && Object.isFrozen(next.workers[0]));
});

test('the exported fixtures are frozen; own() rejects non-JSON data', () => {
  assert.throws(() => { mutable(FIXTURE_WORKERS[0]).state = 'done'; }, TypeError);
  assert.throws(() => { mutable(FIXTURE_TASKS).pop(); }, TypeError);
  assert.throws(() => own({ when: new Date() }), /plain object/);
  assert.throws(() => own({ n: NaN }), /finite/);
  assert.throws(() => own({ f: () => 1 }), /not API data/);
});

// ── Links ─────────────────────────────────────────────────────────────────────

/** Records every intermediate snapshot so the invariant can be checked after EACH event. */
function watched(b: FakeBackend) {
  const states: ReadonlySnapshot[] = [];
  b.subscribe(() => states.push(b.snapshot()));
  return {
    assertConsistent(label: string) {
      for (const s of states) assert.deepEqual(linkProblems(s), [], `${label}: after seq ${s.seq}`);
      states.length = 0;
    },
  };
}

const ownerOf = (s: ReadonlySnapshot, taskId: string) => s.tasks.find((t) => t.id === taskId)!.ownerWorkerId;
const taskOf = (s: ReadonlySnapshot, workerId: string) => s.workers.find((w) => w.id === workerId)!.taskId;

test('REGRESSION (review 2): assigning an owned task displaces both old halves in one ordered event', () => {
  const b = createFixtureBackend();
  const w = watched(b);
  assert.deepEqual(linkProblems(b.snapshot()), [], 'fixtures start consistent');
  const seq = b.snapshot().seq;

  const r = b.command({ type: 'worker.assign', workerId: 'fx-reviewer', taskId: 'fx-t2' });
  assert.deepEqual(r, { ok: true, seq: seq + 1 }, 'exactly one event');
  const s = b.snapshot();
  assert.equal(ownerOf(s, 'fx-t2'), 'fx-reviewer');
  assert.equal(taskOf(s, 'fx-reviewer'), 'fx-t2');
  assert.equal(taskOf(s, 'fx-builder'), null, "the displaced worker's card no longer claims t2");
  assert.equal(ownerOf(s, 'fx-t4'), null, "the reviewer's previous task has no owner now");
  w.assertConsistent('assign');

  // Map/unit card and board agree: every worker's task points back at it.
  for (const worker of s.workers) if (worker.taskId) assert.equal(ownerOf(s, worker.taskId), worker.id);
});

test('unlink, task removal, send home, re-hire and upsert keep links consistent after every event', () => {
  const b = createFixtureBackend();
  const w = watched(b);

  b.link('fx-chief', null);
  assert.equal(ownerOf(b.snapshot(), 'fx-t1'), null);
  b.link(null, 'fx-t2');
  assert.equal(taskOf(b.snapshot(), 'fx-builder'), null);
  w.assertConsistent('unlink');

  b.removeTask('fx-t3');
  assert.equal(taskOf(b.snapshot(), 'fx-codex-chief'), null, "removing a task clears its owner's link");
  w.assertConsistent('remove');

  b.report('fx-designer', 'done');
  assert.equal(b.command({ type: 'worker.send-home', workerId: 'fx-designer' }).ok, true);
  assert.equal(ownerOf(b.snapshot(), 'fx-t5'), null, 'a worker sent home no longer owns its task');
  w.assertConsistent('send home');

  b.upsertTask({ ...b.snapshot().tasks.find((t) => t.id === 'fx-t6')!, ownerWorkerId: 'fx-reviewer' });
  assert.equal(taskOf(b.snapshot(), 'fx-reviewer'), 'fx-t6');
  assert.equal(ownerOf(b.snapshot(), 'fx-t4'), null);
  b.upsertTask({ ...b.snapshot().tasks.find((t) => t.id === 'fx-t6')!, title: 'Renamed' });
  assert.equal(ownerOf(b.snapshot(), 'fx-t6'), 'fx-reviewer', 'a plain upsert keeps the current owner');
  w.assertConsistent('upsert');

  b.hire({ ...FIXTURE_WORKERS[0], id: 'fx-new', taskId: 'fx-t6' });
  assert.equal(ownerOf(b.snapshot(), 'fx-t6'), 'fx-new');
  assert.equal(taskOf(b.snapshot(), 'fx-reviewer'), null);
  w.assertConsistent('hire with a task');
});

test('the reducer itself keeps links consistent, whatever ownerWorkerId/taskId a payload carries', () => {
  const snap = createFixtureBackend().snapshot();
  const env = (seq: number, event: unknown) => ({ epoch: snap.epoch, seq, at: snap.generatedAt, event }) as ReadonlyEnvelope;
  const t2 = snap.tasks.find((t) => t.id === 'fx-t2')!;
  // A payload that tries to claim ownership through upsert is ignored: links change only via link.set.
  let s = applyEvent(snap, env(snap.seq + 1, { type: 'task.upserted', task: { ...t2, ownerWorkerId: 'fx-chief' } }));
  assert.equal(ownerOf(s, 'fx-t2'), 'fx-builder');
  s = applyEvent(s, env(s.seq + 1, { type: 'worker.hired', worker: { ...snap.workers[0], id: 'fx-builder', taskId: 'fx-t1' } }));
  assert.equal(taskOf(s, 'fx-builder'), null, 're-hire starts unlinked');
  assert.equal(ownerOf(s, 'fx-t2'), null);
  assert.deepEqual(linkProblems(s), []);
  assert.throws(() => applyEvent(s, env(s.seq + 1, { type: 'link.set', workerId: 'ghost', taskId: 'fx-t1' })), /no worker/);
});

test('inconsistent initial links are refused', () => {
  assert.throws(() => new FakeBackend({
    epoch: 'e', now: () => 0, timeZone: 'UTC',
    workers: [{ ...FIXTURE_WORKERS[0], taskId: 'fx-t2' }], tasks: [{ ...FIXTURE_TASKS[1], ownerWorkerId: null }],
  }), /inconsistent/);
});
