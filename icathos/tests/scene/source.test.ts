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

test('after a gap the map is not live until an answer covers what was seen, even through a late reply', () => {
  const f = createFeedSource();
  const statuses: string[] = [];
  f.subscribe((_s, status) => statuses.push(status));
  f.tick(0);
  f.tick(5000); // seq has moved on with the timeline
  f.injectGap(); // a push from two ahead: one event was missed
  assert.equal(f.store.status, 'resyncing');
  f.tick(5000 + REPLY_DELAY_MS); // the first answer: the backend is not there yet
  assert.equal(f.store.status, 'resyncing', 'a late reply does not end it');
  f.tick(7000); // the backend's next event: still one short
  f.tick(8000); // and the one that reaches the position seen
  f.tick(8000 + 2 * REPLY_DELAY_MS);
  assert.equal(f.store.status, 'live');
  assert.ok(!statuses.slice(statuses.indexOf('resyncing'), statuses.lastIndexOf('live')).includes('live'), 'never live in between');
});

test("recovery is snapshot-only: each hello goes out with resume: null and the store's own id, and the reply is correlated", () => {
  const f = createFeedSource();
  const received: string[] = [];
  f.tick(0);
  f.tick(5000);
  f.injectGap();
  const hello = f.sent.at(-1)!;
  assert.equal(hello.type, 'hello');
  if (hello.type !== 'hello') return;
  assert.equal(hello.resume, null, 'a fresh snapshot is asked for');
  assert.match(hello.id, /^h[0-9]+$/, "the ClientStore's own id is kept");
  f.subscribe((_s, status) => received.push(status));
  f.tick(5000 + REPLY_DELAY_MS);
  assert.ok(f.sent.every((m) => m.type !== 'hello' || m.resume === null));
  assert.equal(f.store.status, 'resyncing', 'the fresh snapshot is behind what was seen, so not live yet');
});
