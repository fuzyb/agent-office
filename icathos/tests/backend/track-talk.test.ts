// talk.send: the validator, the delivery rules (the same as the proposed office route), what is
// posted, and the async track handler.

import test from 'node:test';
import assert from 'node:assert/strict';
import { talkRefusal, TRACK_VERSION } from '../../api/track.js';
import { MAX_TALK_TEXT, parseTrackClientMessage, parseTrackCommand } from '../../api/track-protocol.js';
import { WORKER_STATES, type Worker } from '../../api/model.js';
import { createFixtureBackend, FIXTURE_NOW } from '../../server/fixtures.js';
import { FakeTrackBackend } from '../../server/fake-track.js';
import { handleTrackMessage } from '../../server/track-adapter.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

function setup() {
  const core = createFixtureBackend();
  const track = createFixtureTrackBackend(() => core.snapshot());
  return { core, track };
}

test('parseTrackCommand accepts exactly talk.send to a worker or a district, and drops unknown fields', () => {
  assert.deepEqual(parseTrackCommand({ type: 'talk.send', target: { kind: 'worker', workerId: 'w', extra: 1 }, text: 'hi', evil: true }),
    { type: 'talk.send', target: { kind: 'worker', workerId: 'w' }, text: 'hi' });
  assert.deepEqual(parseTrackCommand({ type: 'talk.send', target: { kind: 'district', districtId: 'd' }, text: 'hi' }),
    { type: 'talk.send', target: { kind: 'district', districtId: 'd' }, text: 'hi' });
  for (const bad of [
    null, [], 'talk', {},
    { type: 'worker.talk', workerId: 'w', text: 'hi' },
    { type: 'talk.send', target: { kind: 'chief' }, text: 'hi' },
    { type: 'talk.send', target: { kind: 'worker', workerId: '' }, text: 'hi' },
    { type: 'talk.send', target: { kind: 'worker', workerId: 'x'.repeat(201) }, text: 'hi' },
    { type: 'talk.send', target: { kind: 'district' }, text: 'hi' },
    { type: 'talk.send', target: { kind: 'worker', workerId: 'w' }, text: '   ' },
    { type: 'talk.send', target: { kind: 'worker', workerId: 'w' }, text: 'x'.repeat(MAX_TALK_TEXT + 1) },
    { type: 'talk.send', target: { kind: 'worker', workerId: 'w' } },
    { type: 'merge', pr: 1 }, { type: 'deploy' }, { type: 'worker.hire' },
  ]) assert.equal(parseTrackCommand(bad), null, JSON.stringify(bad)?.slice(0, 80));
  assert.ok(parseTrackCommand({ type: 'talk.send', target: { kind: 'worker', workerId: 'w' }, text: 'x'.repeat(MAX_TALK_TEXT) }));
});

test('parseTrackClientMessage validates hellos and commands', () => {
  assert.deepEqual(parseTrackClientMessage({ type: 'track-hello', id: 'h', trackVersion: 1 }), { type: 'track-hello', id: 'h', trackVersion: 1, resume: null });
  assert.deepEqual(parseTrackClientMessage({ type: 'track-hello', id: 'h', trackVersion: 1, resume: { epoch: 'e', seq: 3, x: 1 } }),
    { type: 'track-hello', id: 'h', trackVersion: 1, resume: { epoch: 'e', seq: 3 } });
  for (const bad of [
    { type: 'track-hello', trackVersion: 1 },
    { type: 'track-hello', id: 'h', trackVersion: '1' },
    { type: 'track-hello', id: 'h', trackVersion: 1, resume: { epoch: 'e', seq: -1 } },
    { type: 'track-hello', id: 'h', trackVersion: 1, resume: { epoch: 'e', seq: 1.5 } },
    { type: 'track-command', command: { type: 'talk.send', target: { kind: 'worker', workerId: 'w' }, text: 'hi' } },
    { type: 'track-command', id: 'c', command: { type: 'worker.pause', workerId: 'w' } },
    { type: 'hello', id: 'h', apiVersion: 1, resume: null },
  ]) assert.equal(parseTrackClientMessage(bad), null, JSON.stringify(bad));
});

test('talkRefusal: only idle and done units take a message; every other state says why', () => {
  const w = (state: Worker['state']) => ({ id: 'w', name: 'Unit', role: 'builder', provider: 'claude', district: null, taskId: null, state, stateSince: 'x', stateSource: 'fixture', blocker: null, lastMessage: null, hiredAt: 'x' }) as Worker;
  const codes = Object.fromEntries(WORKER_STATES.map((s) => [s, talkRefusal(w(s))?.code ?? 'deliver']));
  assert.deepEqual(codes, { starting: 'busy', working: 'busy', 'needs-you': 'busy', done: 'deliver', idle: 'deliver', paused: 'invalid-transition', unknown: 'not-available' });
  assert.match(talkRefusal(w('needs-you'))!.message, /answer there first/);
});

test('talk to one unit: delivered to a done unit and posted once to the chat; refused units post nothing', () => {
  const { track } = setup();
  const before = track.trackSnapshot();
  // fx-designer is done
  const ok = track.talk({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-designer' }, text: 'Ship it after review.' });
  assert.deepEqual(ok, { ok: true, seq: before.seq + 1, delivered: ['fx-designer'], refused: [] });
  const last = track.trackSnapshot().messages.at(-1)!;
  assert.deepEqual({ ...last, id: undefined }, {
    id: undefined, at: new Date(FIXTURE_NOW).toISOString(), channel: 'chat', from: { kind: 'owner' },
    to: { kind: 'worker', workerId: 'fx-designer', name: 'Designer' }, text: 'Ship it after review.', media: [], source: 'command',
  });
  for (const [workerId, code] of [['fx-builder', 'busy'], ['fx-codex-chief', 'busy'], ['fx-paused', 'invalid-transition']] as const) {
    const seq = track.trackSnapshot().seq;
    const r = track.talk({ type: 'talk.send', target: { kind: 'worker', workerId }, text: 'hello' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok && r.delivered, []);
    assert.equal(r.ok && r.refused[0].code, code);
    assert.equal(r.ok && r.seq, seq);
    assert.equal(track.trackSnapshot().seq, seq, `${workerId}: nothing posted`);
  }
  assert.deepEqual(track.talk({ type: 'talk.send', target: { kind: 'worker', workerId: 'nobody' }, text: 'x' }), { ok: false, code: 'unknown-worker', message: 'No worker nobody.' });
});

test('talk to a district: each unit there is delivered or refused, one message to the district is posted', () => {
  const { core, track } = setup();
  core.report('fx-chief', 'idle');
  const r = track.talk({ type: 'talk.send', target: { kind: 'district', districtId: 'icathos' }, text: 'Stand-up at the war table.' });
  assert.ok(r.ok);
  assert.deepEqual(r.delivered.sort(), ['fx-chief', 'fx-designer']);
  assert.deepEqual(r.refused.map((x) => x.workerId).sort(), ['fx-builder', 'fx-codex-chief', 'fx-reviewer']);
  assert.ok(!r.refused.some((x) => x.workerId === 'fx-paused'), 'only units in that district are addressed');
  assert.deepEqual(track.trackSnapshot().messages.at(-1)!.to, { kind: 'district', districtId: 'icathos' });
  const g = track.talk({ type: 'talk.send', target: { kind: 'district', districtId: 'galexii' }, text: 'hi' });
  assert.ok(g.ok && g.delivered.length === 0 && g.refused[0].code === 'invalid-transition');
  assert.equal(track.talk({ type: 'talk.send', target: { kind: 'district', districtId: 'nowhere' }, text: 'x' }).ok, false);
  const empty = new FakeTrackBackend({ epoch: 'e', now: () => FIXTURE_NOW, core: () => core.snapshot() });
  empty.putDistrict({ id: 'quiet', name: 'Quiet', repo: null, source: 'fixture' });
  assert.deepEqual(empty.talk({ type: 'talk.send', target: { kind: 'district', districtId: 'quiet' }, text: 'x' }),
    { ok: false, code: 'not-available', message: 'No units are in Quiet right now.' });
});

test('handleTrackMessage: hello, resume, version, invalid input, and commands answer with their id', async () => {
  const { track } = setup();
  const snap = track.trackSnapshot();
  const [s] = await handleTrackMessage(track, { type: 'track-hello', id: 'h1', trackVersion: TRACK_VERSION, resume: null });
  assert.equal(s.type === 'track-snapshot' && s.id, 'h1');
  const [r] = await handleTrackMessage(track, { type: 'track-hello', id: 'h2', trackVersion: TRACK_VERSION, resume: { epoch: snap.epoch, seq: snap.seq - 2 } });
  assert.equal(r.type === 'track-resumed' && r.events.length, 2);
  const [f] = await handleTrackMessage(track, { type: 'track-hello', id: 'h3', trackVersion: TRACK_VERSION, resume: { epoch: 'gone', seq: 1 } });
  assert.equal(f.type, 'track-snapshot');
  // Another version, older (a track-v1 client, whose reducer would throw on stand-ups) or newer, is refused plainly.
  for (const other of [1, TRACK_VERSION + 1]) {
    const [v] = await handleTrackMessage(track, { type: 'track-hello', id: 'h4', trackVersion: other, resume: null });
    assert.equal(v.type === 'track-error' && v.code, 'unsupported-version', String(other));
  }
  const [i] = await handleTrackMessage(track, { type: 'track-command', id: 'c0', command: { type: 'worker.send-home', workerId: 'fx-designer' } });
  assert.equal(i.type === 'track-error' && i.code, 'invalid-message');
  const [c] = await handleTrackMessage(track, { type: 'track-command', id: 'c1', command: { type: 'talk.send', target: { kind: 'worker', workerId: 'fx-designer' }, text: 'hi' } });
  assert.ok(c.type === 'track-command-result' && c.id === 'c1' && c.result.ok);
  const throwing = { ...track, trackSnapshot: () => snap, trackEventsSince: () => null, subscribeTrack: () => () => {}, trackCommand: async () => { throw new Error('boom'); } };
  const [x] = await handleTrackMessage(throwing, { type: 'track-command', id: 'c2', command: { type: 'talk.send', target: { kind: 'worker', workerId: 'w' }, text: 'hi' } });
  assert.deepEqual(x, { type: 'track-command-result', id: 'c2', result: { ok: false, code: 'not-available', message: 'The command could not be run.' } });
});
