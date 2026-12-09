import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, parseClientMessage, parseHireResult } from '../../api/protocol.js';
import { createFixtureBackend } from '../../server/fixtures.js';
import { handleClientMessage } from '../../server/adapter.js';

const hire = { type: 'worker.hire', floorId: 'main', brief: 'Build the contract' };

test('hire uses the approved agent-only shape, including optional fields', () => {
  const full = { ...hire, provider: 'codex', model: 'model', effort: 'high', role: 'developer', name: 'Builder', worktree: true };
  assert.deepEqual(parseCommand(hire), hire);
  assert.deepEqual(parseCommand(full), full);
  assert.deepEqual(parseClientMessage({ type: 'command', id: 'c1', command: hire }), { type: 'command', id: 'c1', command: hire });
  for (const key of ['kind', 'workerId', 'deskId', 'desk', 'cleanup', 'prompt', 'extra']) {
    assert.equal(parseCommand({ ...hire, [key]: 'agent' }), null, key);
  }
  assert.equal(parseCommand({ ...hire, kind: 'shell' }), null);
});

test('hire checks required text, id syntax, bounds and optional field types', () => {
  for (const value of [null, [], {}, '', 0, true]) assert.equal(parseCommand(value), null);
  for (const floorId of ['', '../main', 'a..b', '/main', 'a b', '%61', 'a'.repeat(65), 1, null]) assert.equal(parseCommand({ ...hire, floorId }), null);
  assert.ok(parseCommand({ ...hire, floorId: 'a'.repeat(64), brief: 'x'.repeat(4000) }));
  for (const brief of ['', ' \n\t ', '\x1b', 'x'.repeat(4001), null, 1]) assert.equal(parseCommand({ ...hire, brief }), null);
  assert.deepEqual(parseCommand({ ...hire, brief: '  hello\r\nworld\x1b  ' }), { ...hire, brief: 'hello\nworld' });
  for (const provider of ['claude', 'opencode', 'codex', 'grok', 'muse', 'dsh', 'pi', 'cursor', 'custom']) assert.ok(parseCommand({ ...hire, provider }));
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) assert.ok(parseCommand({ ...hire, effort }));
  for (const [key, cap] of [['model', 200], ['role', 200], ['name', 200]] as const) {
    assert.ok(parseCommand({ ...hire, [key]: 'a'.repeat(cap) }));
    for (const value of ['', ' ', 'x'.repeat(cap + 1), 'x\n', null, 1, {}]) assert.equal(parseCommand({ ...hire, [key]: value }), null, key);
  }
  for (const [key, values] of Object.entries({ provider: ['shell', 'unknown', null, 1], effort: ['ultra', '', null, 1], worktree: ['true', 0, null] })) {
    for (const value of values) assert.equal(parseCommand({ ...hire, [key]: value }), null, key);
  }
  assert.deepEqual(parseCommand({ ...hire, worktree: false }), { ...hire, worktree: false });
});

test('send home retains its shape and accepts no cleanup override', () => {
  const command = { type: 'worker.send-home', workerId: 'w1' };
  assert.deepEqual(parseCommand(command), command);
  for (const cleanup of ['keep', 'all', 'worktree', 'auto']) assert.equal(parseCommand({ ...command, cleanup }), null);
});

test('fixture hire refuses without changing the snapshot or emitting events', () => {
  const backend = createFixtureBackend();
  const before = backend.snapshot();
  const events: unknown[] = [];
  const unsubscribe = backend.subscribe((e) => events.push(e));
  assert.deepEqual(handleClientMessage(backend, { type: 'command', id: 'hire', command: hire }), [{
    type: 'command-result', id: 'hire',
    result: { ok: false, code: 'not-available', message: 'Hiring is not supported in fixture mode.' },
  }]);
  assert.strictEqual(backend.snapshot(), before);
  assert.deepEqual(events, []);
  unsubscribe();
});

test('hire HTTP result matches PR-B and checks nested keys and bounds', () => {
  const answer = { ok: true, worker: { id: 'w1', name: 'Builder' } };
  assert.deepEqual(parseHireResult(answer), answer);
  assert.notStrictEqual((parseHireResult(answer) as typeof answer).worker, answer.worker);
  for (const value of [null, {}, { ok: true, seq: 1 }, { ...answer, seq: 1 },
    { ok: true, worker: { id: '', name: 'Builder' } },
    { ok: true, worker: { id: 'w'.repeat(65), name: 'Builder' } },
    { ok: true, worker: { id: 'w1', name: '' } },
    { ok: true, worker: { ...answer.worker, extra: true } }]) assert.equal(parseHireResult(value), null);
  const refused = { ok: false, code: 'not-available', message: 'Hiring is not supported in fixture mode.' };
  assert.deepEqual(parseHireResult(refused), refused);
  assert.equal(parseHireResult({ ...refused, code: 'unknown' }), null);
  assert.equal(parseHireResult({ ...refused, message: 'x'.repeat(4001) }), null);
  assert.equal(parseHireResult({ ...refused, extra: true }), null);
});
