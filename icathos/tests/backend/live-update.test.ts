// L7: Update & Restart's state in the app, from the observer feed. The LiveUpdateAdapter (icathos/server/live-update.ts)
// reads the office's own frames (src/server/observer.ts, through its projection), and the live feed
// (icathos/scene/feed/live.ts) gives it every frame, beside the v1 and approvals adapters, at the same seq.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Observer, type ObserverEnvelope } from '../../../src/server/observer.js';
import type { ObservedUpdate } from '../../../src/server/icathos-update.js';
import { LiveUpdateAdapter } from '../../server/live-update.js';
import { createLiveFeedSource } from '../../scene/feed/live.js';

const SHA = 'c'.repeat(40);
const CUR = 'a'.repeat(40);
const UPDATE: ObservedUpdate = {
  current: CUR, state: 'idle', offer: { sha: SHA, commits: [{ sha: SHA, title: 'feat: a change' }], more: false }, notOffered: null,
  sha: null, message: null, waitingOn: [], checkedAt: 1_765_000_000_000,
};
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** The office's observer, and every envelope it sends after the snapshot the test takes. */
function office() {
  const o = new Observer(500, 'e1');
  const sent: ObserverEnvelope[] = [];
  o.subscribe((env) => void sent.push(env));
  return { o, drain: () => json(sent.splice(0)) };
}

test('before a snapshot nothing is known; a snapshot without the service is known, and null (a hand-run office)', () => {
  const a = new LiveUpdateAdapter();
  let heard = 0;
  a.subscribe(() => heard++);
  assert.equal(a.known(), false);
  assert.equal(a.state(), null);
  const { o } = office();
  assert.equal(a.ingest('snapshot', json(o.snapshot())), 'ok');
  assert.equal(a.known(), true, 'the first snapshot makes it known');
  assert.equal(a.state(), null, 'no update service');
  assert.equal(heard, 1, 'listeners hear that it became known, even though the state is still null');
  assert.equal(a.ingest('snapshot', json(o.snapshot())), 'ok');
  assert.equal(heard, 1, 'the same again is not a change');
});

test("the office's changes reach the adapter, one notice per change; no change, no notice", () => {
  const a = new LiveUpdateAdapter();
  const { o, drain } = office();
  o.setUpdate(UPDATE);
  a.ingest('snapshot', json(o.snapshot()));
  assert.deepEqual(a.state(), UPDATE);
  const states: (string | null)[] = [];
  a.subscribe(() => states.push(a.state()?.state ?? null));
  o.setUpdate({ ...UPDATE, state: 'preparing', sha: SHA, message: 'Building and testing ccccccc while Icathos keeps running.' });
  o.setUpdate({ ...UPDATE, state: 'waiting-idle', sha: SHA, waitingOn: ['Ada', 'Bo'], message: 'Waiting: Ada, Bo.' });
  o.setUpdate({ ...UPDATE, state: 'restarting', sha: SHA, message: 'ccccccc is ready.' });
  o.setUpdate(null);
  assert.equal(a.ingest('events', drain()), 'ok');
  assert.deepEqual(states, ['preparing', 'waiting-idle', 'restarting', null]);
  assert.equal(a.known(), true, 'a null event keeps it known (the service went away)');
  assert.equal(a.observerResume(), 'e1:5', 'the first change (seq 1) was in the snapshot, then four events');
});

test("what it hands out is its own copy: changing it doesn't change the adapter", () => {
  const a = new LiveUpdateAdapter();
  const { o } = office();
  o.setUpdate(UPDATE);
  a.ingest('snapshot', json(o.snapshot()));
  a.state()!.waitingOn.push('Mallory');
  a.state()!.offer!.commits.length = 0;
  assert.deepEqual(a.state(), UPDATE);
});

test('a gap asks for a resync, another epoch too; a malformed frame is refused and changes nothing', () => {
  const a = new LiveUpdateAdapter();
  const { o } = office();
  o.setUpdate(UPDATE);
  a.ingest('snapshot', json(o.snapshot()));
  assert.equal(a.ingest('events', [{ epoch: 'e1', seq: 3, event: { t: 'update', update: null } }]), 'resync');
  assert.equal(a.ingest('events', [{ epoch: 'e2', seq: 1, event: { t: 'update', update: null } }]), 'resync');
  assert.equal(a.ingest('events', [{ epoch: 'e1', seq: 1, event: { t: 'update', update: { ...UPDATE, state: 'deploying' } } }]), 'invalid');
  assert.equal(a.ingest('events', [{ epoch: 'e1', seq: 1, event: { t: 'update.started', update: UPDATE } }]), 'invalid', 'an unknown event type is refused whole');
  assert.equal(a.ingest('snapshot', { ...json(o.snapshot()), update: { ...UPDATE, token: 'x' } }), 'invalid');
  assert.deepEqual(a.state(), UPDATE, 'still the last good state');
  assert.equal(a.ingest('events', [{ epoch: 'e1', seq: 1, event: { t: 'worker.gone', id: 'w1' } }]), 'ok', 'other events pass by');
  assert.deepEqual(a.state(), UPDATE);
});

test('clear() drops every listener; an unsubscribed listener hears nothing', () => {
  const a = new LiveUpdateAdapter();
  let one = 0;
  let two = 0;
  const stop = a.subscribe(() => one++);
  a.subscribe(() => two++);
  stop();
  const { o } = office();
  a.ingest('snapshot', json(o.snapshot()));
  assert.deepEqual([one, two], [0, 1]);
  a.clear();
  o.setUpdate(UPDATE);
  a.ingest('snapshot', json(o.snapshot()));
  assert.deepEqual([one, two], [0, 1]);
});

// ── The live feed gives it every frame ──────────────────────────────────────────────────────────────────────────

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

function scripted() {
  const urls: string[] = [];
  const streams: { push(s: string): void }[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
    const enc = new TextEncoder();
    streams.push({ push: (s) => ctl.enqueue(enc.encode(s)) });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as typeof fetch;
  const timers: (() => void)[] = [];
  const feed = createLiveFeedSource({ fetch: fetchImpl, now: () => 1_765_000_000_000, timeZone: 'UTC', setTimer: (fn) => (timers.push(fn), timers.length), clearTimer: () => {} });
  return { urls, streams, feed, runTimers: () => timers.splice(0).forEach((f) => f()) };
}
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

test("live feed: the observer's update reaches feed.update, at the same position as the other adapters", async () => {
  const { o, drain } = office();
  const { streams, feed } = scripted();
  const heard: (string | null)[] = [];
  feed.update.subscribe(() => heard.push(feed.update.state().update?.state ?? null));
  feed.tick(0);
  await settle();
  assert.deepEqual(feed.update.state(), { known: false, update: null }, 'nothing from the office yet');
  streams[0].push(frame('snapshot', json(o.snapshot())));
  await settle();
  assert.deepEqual(feed.update.state(), { known: true, update: null }, 'an office without the service');
  o.setUpdate(UPDATE);
  o.setUpdate({ ...UPDATE, state: 'preparing', sha: SHA, message: 'Building.' });
  streams[0].push(frame('events', drain()));
  await settle();
  assert.equal(feed.update.state().update?.state, 'preparing');
  assert.deepEqual(heard, [null, 'idle', 'preparing']);
  assert.equal(feed.updateAdapter.observerResume(), feed.adapter.observerResume(), 'the same frames, at the same position');
  assert.equal(feed.updateAdapter.observerResume(), feed.approvalsAdapter.observerResume());
  feed.dispose();
  o.setUpdate(null);
  assert.equal(feed.update.state().update?.state, 'preparing', 'nothing reaches a disposed feed');
});

test('live feed: a gap reconnects for a fresh snapshot, which brings the update back', async () => {
  const { o } = office();
  o.setUpdate(UPDATE);
  const { urls, streams, feed, runTimers } = scripted();
  feed.tick(0);
  await settle();
  streams[0].push(frame('snapshot', json(o.snapshot())));
  await settle();
  streams[0].push(frame('events', [{ epoch: 'e1', seq: 5, event: { t: 'update', update: null } }]));
  await settle();
  runTimers();
  await settle();
  assert.equal(urls.length, 2, 'reconnected');
  assert.equal(urls[1], '/api/observer', 'without resuming: a fresh snapshot');
  assert.equal(feed.update.state().update?.state, 'idle', 'the gap applied nothing');
  o.setUpdate({ ...UPDATE, state: 'failed', message: 'The update stopped unexpectedly. Nothing was switched.' });
  streams[1].push(frame('snapshot', json(o.snapshot())));
  await settle();
  assert.equal(feed.update.state().update?.state, 'failed');
  feed.dispose();
});
