// The map's feed is the contract's own ClientStore over its fixture backend (#21, merged locally on this branch):
// fixture data is labelled, state is frozen, and the map is never live while a gap it has seen is uncovered.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REPLY_DELAY_MS, createFeedSource } from '../../scene/feed/source.js';

test('it connects at once to labelled fixture data', () => {
  const f = createFeedSource();
  f.tick(0);
  assert.equal(f.store.status, 'live');
  assert.deepEqual(f.store.state?.origin, { kind: 'fixture', label: 'FIXTURE: sample data, not live workers' });
  assert.equal(f.store.state?.apiVersion, 1);
});

test("the state is the contract's: deep-frozen", () => {
  const f = createFeedSource();
  f.tick(0);
  const s = f.store.state!;
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.workers) && Object.isFrozen(s.workers[0]));
  assert.throws(() => {
    (s.workers[0] as { state: string }).state = 'paused';
  }, TypeError);
});

test('the timeline drives the backend, and events reach the store in order', () => {
  const f = createFeedSource();
  f.tick(0);
  f.tick(1000);
  assert.equal(f.store.state?.workers.some((w) => w.id === 'fx-designer'), false, 'the Designer was sent home');
  f.tick(4000);
  assert.equal(f.store.state?.workers.find((w) => w.id === 'fx-reviewer-k')?.state, 'working');
  assert.equal(f.store.status, 'live');
});

// The contract's rule (icathos/api/client.ts on main): a gap sends a hello; its answer covers everything the server had
// emitted before it, so the map goes live on that answer, unless a push seen WHILE the hello was outstanding is
// still beyond it (a late reply). Then the store asks again, and the map stays not live until an answer covers it.

test('after a gap the map is not live until the answer to its hello arrives', () => {
  const f = createFeedSource();
  f.tick(0);
  f.tick(5000);
  f.injectGap(); // a push from two ahead: one event was missed
  assert.equal(f.store.status, 'resyncing');
  f.tick(5000 + REPLY_DELAY_MS - 50);
  assert.equal(f.store.status, 'resyncing', 'not live while the hello is outstanding');
  f.tick(5000 + REPLY_DELAY_MS);
  assert.equal(f.store.status, 'live');
});

test('a late reply does not end the resync when a push seen meanwhile is beyond it: the store asks again', () => {
  const f = createFeedSource();
  f.tick(0);
  f.tick(5000);
  f.injectGap(2); // the gap: a hello goes out
  f.injectGap(3); // a later push seen while that hello is outstanding
  const hellos = () => f.sent.filter((m) => m.type === 'hello').length;
  const before = hellos();
  f.tick(5000 + REPLY_DELAY_MS); // the answer: the backend's snapshot is behind the push seen meanwhile
  assert.equal(f.store.status, 'resyncing', 'a late reply does not end it');
  assert.equal(hellos(), before + 1, 'a follow-up hello is sent');
  f.tick(5000 + 2 * REPLY_DELAY_MS); // the follow-up's answer covers everything emitted before it
  assert.equal(f.store.status, 'live');
});

test("recovery is snapshot-only: each hello goes out with resume: null and the store's own id, and the reply is correlated", () => {
  const f = createFeedSource();
  f.tick(0);
  f.tick(5000);
  f.injectGap();
  const hello = f.sent.at(-1)!;
  assert.equal(hello.type, 'hello');
  if (hello.type !== 'hello') return;
  assert.equal(hello.resume, null, 'a fresh snapshot is asked for');
  assert.match(hello.id, /^h[0-9]+$/, "the ClientStore's own id is kept");
  f.tick(5000 + REPLY_DELAY_MS);
  assert.ok(f.sent.every((m) => m.type !== 'hello' || m.resume === null));
  assert.equal(f.store.status, 'live', 'the correlated fresh snapshot ends the resync');
});
