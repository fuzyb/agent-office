// The renderer's app.ready (scene/app-ready.ts): sent once, after the office's first live snapshot is on screen; never
// for the fixture, never while connecting or resyncing; and only through the desktop shell's own door.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SyncStatus } from '../../api/client.js';
import type { ReadonlySnapshot } from '../../api/events.js';
import { shellAppReady, watchAppReady, type ReadyFeed } from '../../scene/app-ready.js';
import { createFeedSource } from '../../scene/feed/source.js';

/** A stand-in live feed the test moves through its states. */
function liveFeed() {
  const listeners = new Set<() => void>();
  const f = {
    mode: 'live' as const,
    status: 'connecting' as SyncStatus,
    state: null as ReadonlySnapshot | null,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
  const set = (status: SyncStatus, state: ReadonlySnapshot | null) => {
    f.status = status;
    f.state = state;
    for (const fn of [...listeners]) fn();
  };
  return { feed: f as ReadyFeed, set, listeners };
}
const SNAP = { workers: [] } as unknown as ReadonlySnapshot;

test('app.ready: once, when the live feed first shows a live snapshot; never while connecting or resyncing', () => {
  const { feed, set, listeners } = liveFeed();
  let sent = 0;
  watchAppReady(feed, () => sent++);
  set('connecting', null);
  set('resyncing', null);
  set('live', null); // live but no snapshot yet: not ready
  assert.equal(sent, 0);
  set('resyncing', SNAP); // a snapshot, but not live
  assert.equal(sent, 0);
  set('live', SNAP);
  assert.equal(sent, 1, 'the first live snapshot');
  set('resyncing', SNAP);
  set('live', SNAP);
  assert.equal(sent, 1, 'once only');
  assert.equal(listeners.size, 0, 'it stops watching once sent');
});

test('app.ready: already live when watched: sent at once; stopped before: never', () => {
  const a = liveFeed();
  a.set('live', SNAP);
  let sent = 0;
  watchAppReady(a.feed, () => sent++);
  assert.equal(sent, 1);
  const b = liveFeed();
  let other = 0;
  const stop = watchAppReady(b.feed, () => other++);
  stop();
  b.set('live', SNAP);
  assert.equal(other, 0);
});

test('app.ready: the fixture feed never sends it (sample data is not the office answering)', () => {
  const feed = createFeedSource();
  let sent = 0;
  watchAppReady(feed, () => sent++);
  feed.tick(0);
  feed.tick(9000);
  assert.equal(feed.status, 'live', 'the fixture is live');
  assert.equal(sent, 0);
});

test("app.ready goes only through the desktop shell's own door (its preload's window.icathos.appReady)", async () => {
  assert.equal(shellAppReady(undefined), null);
  assert.equal(shellAppReady({}), null, 'a browser: no door, nothing sent');
  assert.equal(shellAppReady({ icathos: { command() {} } }), null, 'an older shell without appReady');
  let calls = 0;
  let self: unknown;
  const icathos = {
    appReady(this: unknown) {
      calls++;
      self = this;
      return Promise.resolve(true);
    },
  };
  const send = shellAppReady({ icathos });
  assert.ok(send);
  send!();
  assert.equal(calls, 1);
  assert.equal(self, icathos, 'called on the preload object');
});
