// TrackStore keeps ClientStore's sync guarantees on the track stream: live only once the answer to
// its own hello covers what it has seen, gaps and new epochs resync, duplicates and superseded
// answers are ignored, follow-ups are bounded, and its state is frozen.

import test from 'node:test';
import assert from 'node:assert/strict';
import { TrackStore } from '../../api/track-client.js';
import { TRACK_VERSION } from '../../api/track.js';
import type { TrackClientMessage, TrackServerMessage } from '../../api/track-protocol.js';
import { handleTrackMessage } from '../../server/track-adapter.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';
import { FIXTURE_NOW } from '../../server/fixtures.js';
import { FakeTrackBackend } from '../../server/fake-track.js';
import { createFixtureBackend } from '../../server/fixtures.js';

/** A store whose hellos are queued, so a test decides when (and whether) each answer arrives. */
function harness(backend: FakeTrackBackend) {
  const sent: TrackClientMessage[] = [];
  const store = new TrackStore({ send: (m) => sent.push(m) });
  const answer = async (i = sent.length - 1) => (await handleTrackMessage(backend, sent[i])).forEach((m) => store.receive(m));
  return { store, sent, answer };
}

const fresh = () => {
  const core = createFixtureBackend();
  return new FakeTrackBackend({ epoch: 'e1', now: () => FIXTURE_NOW, core: () => core.snapshot() });
};
const district = (b: FakeTrackBackend, id: string) => b.putDistrict({ id, name: id.toUpperCase(), repo: null, source: 'fixture' });

test('connect → snapshot → live; pushes then apply in order; state is frozen', async () => {
  const b = createFixtureTrackBackend();
  const { store, sent, answer } = harness(b);
  assert.equal(store.state, null);
  store.connect();
  assert.equal(store.status, 'connecting');
  assert.deepEqual(sent[0], { type: 'track-hello', id: 't1', trackVersion: TRACK_VERSION, resume: null });
  await answer();
  assert.equal(store.status, 'live');
  assert.equal(store.state!.seq, b.trackSnapshot().seq);
  b.subscribeTrack((env) => store.receive({ type: 'track-events', events: [env] }));
  b.clearPause('fx-reviewer');
  assert.equal(store.state!.pausing.length, 0);
  assert.ok(Object.isFrozen(store.state));
  assert.throws(() => { (store.state as unknown as { seq: number }).seq = 0; }, TypeError);
});

test('it ignores v1 and unrelated messages', async () => {
  const b = fresh();
  const { store, answer } = harness(b);
  store.connect();
  await answer();
  const before = store.state;
  for (const m of [null, 'x', { type: 'snapshot', id: 't1', snapshot: {} }, { type: 'events', events: [{ seq: 99 }] }, { type: 'error', code: 'invalid-message' }]) store.receive(m);
  assert.equal(store.state, before);
  assert.equal(store.status, 'live');
});

test('a gap resyncs with resume, and the store is live only once the answer covers what it saw', async () => {
  const b = fresh();
  const { store, sent, answer } = harness(b);
  store.connect();
  await answer();
  const envs: unknown[] = [];
  b.subscribeTrack((env) => envs.push(env));
  district(b, 'a'); district(b, 'b'); district(b, 'c');
  // Deliver 1 and 3: a gap at 2.
  store.receive({ type: 'track-events', events: [envs[0]] } as TrackServerMessage);
  store.receive({ type: 'track-events', events: [envs[2]] } as TrackServerMessage);
  assert.equal(store.status, 'resyncing');
  assert.equal(store.resyncs, 1);
  assert.deepEqual(sent.at(-1), { type: 'track-hello', id: 't2', trackVersion: TRACK_VERSION, resume: { epoch: 'e1', seq: 1 } });
  // While that hello is out, more is pushed (4), and the answer computed now covers it.
  district(b, 'd');
  store.receive({ type: 'track-events', events: [envs[3]] } as TrackServerMessage);
  await answer();
  assert.equal(store.status, 'live');
  assert.deepEqual(store.state!.districts.map((d) => d.id), ['a', 'b', 'c', 'd']);
});

test('an answer computed before a later push does not end the resync: one follow-up hello', async () => {
  const b = fresh();
  const { store, sent, answer } = harness(b);
  store.connect();
  // Compute the answer now, deliver it after a later push.
  const early = await handleTrackMessage(b, sent[0]);
  const envs: unknown[] = [];
  b.subscribeTrack((env) => envs.push(env));
  district(b, 'a');
  store.receive({ type: 'track-events', events: [envs[0]] } as TrackServerMessage); // no state yet: only seen
  early.forEach((m) => store.receive(m));
  assert.equal(store.state!.seq, 0, 'the early answer is applied');
  assert.equal(store.status, 'resyncing', 'but it does not cover seq 1');
  assert.equal(sent.length, 2, 'one follow-up');
  await answer();
  assert.equal(store.status, 'live');
  assert.equal(store.state!.seq, 1);
});

test('superseded answers and duplicates are ignored; an older snapshot never replaces newer state', async () => {
  const b = fresh();
  const { store, sent, answer } = harness(b);
  store.connect();
  const old = await handleTrackMessage(b, sent[0]);
  store.connect(); // a reconnect supersedes t1
  old.forEach((m) => store.receive(m));
  assert.equal(store.state, null, 'the answer to t1 is ignored');
  await answer();
  assert.equal(store.status, 'live');
  const envs: unknown[] = [];
  b.subscribeTrack((env) => envs.push(env));
  district(b, 'a');
  store.receive({ type: 'track-events', events: [envs[0], envs[0]] } as TrackServerMessage);
  assert.equal(store.state!.seq, 1);
  assert.equal(store.resyncs, 0);
  // Now ask again and answer it with a stale snapshot of seq 0.
  store.connect();
  store.receive({ type: 'track-snapshot', id: sent.at(-1)!.type === 'track-hello' ? (sent.at(-1) as { id: string }).id : '', snapshot: { ...b.trackSnapshot(), seq: 0, districts: [] } } as TrackServerMessage);
  assert.equal(store.state!.seq, 1);
  assert.equal(store.state!.districts.length, 1);
});

test('a new epoch resyncs to a snapshot; follow-ups are bounded while unseen positions keep arriving', async () => {
  const b = fresh();
  const sent: TrackClientMessage[] = [];
  const store = new TrackStore({ send: (m) => sent.push(m), maxFollowUps: 2 });
  store.connect();
  (await handleTrackMessage(b, sent[0])).forEach((m) => store.receive(m));
  assert.equal(store.status, 'live');
  const other = new FakeTrackBackend({ epoch: 'e2', now: () => FIXTURE_NOW, core: () => createFixtureBackend().snapshot() });
  const envs: unknown[] = [];
  other.subscribeTrack((env) => envs.push(env));
  for (const id of ['x', 'y', 'z', 'w', 'v']) district(other, id);
  const push = (i: number) => store.receive({ type: 'track-events', events: [envs[i]] } as TrackServerMessage);
  push(0); // a foreign epoch: resync (t2)
  assert.equal(store.status, 'resyncing');
  assert.equal(sent.length, 2);
  // The old server keeps answering while e2 positions keep arriving: 2 follow-ups (t3, t4), then it waits.
  for (let i = 1; i <= 3; i++) {
    push(i);
    (await handleTrackMessage(b, sent.at(-1)!)).forEach((m) => store.receive(m));
  }
  assert.equal(sent.length, 4);
  assert.equal(store.status, 'resyncing');
  assert.equal(store.state!.epoch, 'e1');
  // The new server answers a reconnect: live on e2.
  store.connect();
  (await handleTrackMessage(other, sent.at(-1)!)).forEach((m) => store.receive(m));
  assert.equal(store.status, 'live');
  assert.equal(store.state!.epoch, 'e2');
  assert.equal(store.state!.districts.length, 5);
});
