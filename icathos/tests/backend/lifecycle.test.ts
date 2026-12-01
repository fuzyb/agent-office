// Worker lifecycle and commands against the fake adapter. No processes, network or model calls.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBackend } from '../../server/fake-adapter.js';
import type { Worker } from '../../api/model.js';

function clock(start = Date.parse('2026-12-01T15:00:00Z')) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

function newWorker(id: string, p: Partial<Worker> = {}): Worker {
  return {
    id, name: id.toUpperCase(), role: 'developer', provider: 'claude', district: 'icathos', taskId: null,
    state: 'starting', stateSince: '2026-12-01T15:00:00.000Z', stateSource: 'fixture', blocker: null,
    lastMessage: null, hiredAt: '2026-12-01T15:00:00.000Z', ...p,
  };
}

function backend(c = clock()) {
  return new FakeBackend({ epoch: 'e1', now: c.now, timeZone: 'America/New_York' });
}

const stateOf = (b: FakeBackend, id: string) => b.snapshot().workers.find((w) => w.id === id);

test('a worker goes starting → working → needs-you → working → done, each change stamped when it happened', () => {
  const c = clock();
  const b = backend(c);
  b.upsertTask({ id: 't1', title: 'T1', district: 'icathos', column: 'todo', ownerWorkerId: null, progress: null, pr: null, checks: 'unknown', blockers: [], updatedAt: '2026-12-01T15:00:00.000Z' });
  b.hire(newWorker('w1', { taskId: 't1' }));
  assert.equal(stateOf(b, 'w1')?.state, 'starting');
  assert.equal(stateOf(b, 'w1')?.taskId, 't1', 'the task link survives hiring');

  c.advance(1000);
  b.report('w1', 'working', null, 'hook');
  assert.equal(stateOf(b, 'w1')?.stateSince, '2026-12-01T15:00:01.000Z');

  c.advance(1000);
  b.report('w1', 'working', null, 'hook');
  assert.equal(stateOf(b, 'w1')?.stateSince, '2026-12-01T15:00:01.000Z', 'a repeated report keeps the original since');

  c.advance(1000);
  const blocker = { kind: 'needs-owner' as const, text: 'Permission prompt open', since: '2026-12-01T15:00:03.000Z', waitingOn: null };
  b.report('w1', 'needs-you', blocker, 'hook');
  assert.deepEqual(stateOf(b, 'w1')?.blocker, blocker);
  assert.equal(stateOf(b, 'w1')?.stateSource, 'hook');

  b.report('w1', 'working', null, 'hook');
  assert.equal(stateOf(b, 'w1')?.blocker, null, 'the blocker clears with the next report');
  b.report('w1', 'done', null, 'hook');
  assert.equal(stateOf(b, 'w1')?.state, 'done');
});

test('pause and resume: resume lands on idle, not working, because only a real report says it is working', () => {
  const b = backend();
  b.hire(newWorker('w1'));
  b.report('w1', 'working');
  const paused = b.command({ type: 'worker.pause', workerId: 'w1' });
  assert.equal(paused.ok, true);
  assert.equal(stateOf(b, 'w1')?.state, 'paused');
  assert.equal(stateOf(b, 'w1')?.stateSource, 'command');

  assert.deepEqual(b.command({ type: 'worker.pause', workerId: 'w1' }).ok, false, 'pausing twice is refused');

  const resumed = b.command({ type: 'worker.resume', workerId: 'w1' });
  assert.equal(resumed.ok, true);
  assert.equal(stateOf(b, 'w1')?.state, 'idle');

  const again = b.command({ type: 'worker.resume', workerId: 'w1' });
  assert.equal(again.ok, false);
  assert.equal(!again.ok && again.code, 'invalid-transition');
});

test('talking to a busy or paused worker is refused out loud, never dropped silently', () => {
  const b = backend();
  b.hire(newWorker('w1'));
  b.report('w1', 'working');
  const busy = b.command({ type: 'worker.talk', workerId: 'w1', text: 'hi' });
  assert.equal(!busy.ok && busy.code, 'busy');

  b.report('w1', 'done');
  const seqBefore = b.snapshot().seq;
  const ok = b.command({ type: 'worker.talk', workerId: 'w1', text: 'next step please' });
  assert.deepEqual(ok, { ok: true, seq: seqBefore });
  assert.equal(stateOf(b, 'w1')?.state, 'done', 'talking does not fake a working state');

  b.command({ type: 'worker.pause', workerId: 'w1' });
  const paused = b.command({ type: 'worker.talk', workerId: 'w1', text: 'hi' });
  assert.equal(!paused.ok && paused.code, 'invalid-transition');
});

test('assign links worker and task both ways; send home removes the unit; unknown ids are errors', () => {
  const b = backend();
  b.hire(newWorker('w1'));
  b.upsertTask({
    id: 't9', title: 'Task', district: 'icathos', column: 'todo', ownerWorkerId: null, progress: null,
    pr: null, checks: 'unknown', blockers: [], updatedAt: '2026-12-01T15:00:00.000Z',
  });
  assert.equal(b.command({ type: 'worker.assign', workerId: 'w1', taskId: 't9' }).ok, true);
  assert.equal(stateOf(b, 'w1')?.taskId, 't9');
  assert.equal(b.snapshot().tasks[0].ownerWorkerId, 'w1');
  assert.equal(b.snapshot().tasks[0].progress, null, 'progress stays unknown until reported');

  const noTask = b.command({ type: 'worker.assign', workerId: 'w1', taskId: 'nope' });
  assert.equal(!noTask.ok && noTask.code, 'unknown-task');
  const noWorker = b.command({ type: 'worker.pause', workerId: 'ghost' });
  assert.equal(!noWorker.ok && noWorker.code, 'unknown-worker');

  b.report('w1', 'working');
  const midTurn = b.command({ type: 'worker.send-home', workerId: 'w1' });
  assert.equal(!midTurn.ok && midTurn.code, 'busy', 'a mid-turn worker is not sent home (its turn would be lost)');
  b.report('w1', 'done');
  assert.equal(b.command({ type: 'worker.send-home', workerId: 'w1' }).ok, true);
  assert.equal(stateOf(b, 'w1'), undefined);
  assert.throws(() => b.report('w1', 'working'), /No worker/, 'reports for a worker that left are rejected');
});

test('hook reports are facts: a working report while paused is shown, not hidden', () => {
  const b = backend();
  b.hire(newWorker('w1'));
  b.command({ type: 'worker.pause', workerId: 'w1' });
  b.report('w1', 'working', null, 'hook');
  assert.equal(stateOf(b, 'w1')?.state, 'working');
});
