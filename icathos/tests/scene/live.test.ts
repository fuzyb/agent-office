// The live feed (scene/feed/live.ts) on the Backend desk's real LiveAdapter and the contract's ClientStore, with
// a scripted observer standing in for the office's SSE stream. Also the SSE parser and the feed choice.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseFeed } from '../../scene/feed/choose.js';
import { createLiveFeedSource, type LiveFeedSource } from '../../scene/feed/live.js';
import { createSseParser } from '../../scene/feed/sse.js';
import { LIVE_CONNECTING, LIVE_RESYNCING, originLabel } from '../../scene/origin-label.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

const worker = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, floor: 'proj', name: id.toUpperCase(), role: null, provider: 'claude', status,
  waitingSince: null, workingSince: null, exitCode: null, createdAt: 1_700_000_000_000, ...extra,
});
const snapshotFrame = (epoch: string, seq: number, workers: unknown[]) =>
  `event: snapshot\ndata: ${JSON.stringify({ epoch, seq, workers, tasks: [], limits: { claude: null, codex: null } })}\n\n`;
const eventsFrame = (epoch: string, seq: number, event: unknown) => `event: events\ndata: ${JSON.stringify([{ epoch, seq, event }])}\n\n`;

/** A scripted observer: each connection gets a stream the test writes frames into and can end. */
function fakeOffice() {
  const urls: string[] = [];
  const streams: { push(s: string): void; end(): void }[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
    const enc = new TextEncoder();
    streams.push({ push: (s) => ctl.enqueue(enc.encode(s)), end: () => ctl.close() });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as typeof fetch;
  return { urls, streams, fetchImpl };
}

function liveWith(office: ReturnType<typeof fakeOffice>) {
  const timers: (() => void)[] = [];
  const feed = createLiveFeedSource({
    fetch: office.fetchImpl,
    now: () => Date.parse('2026-12-01T20:00:00Z'),
    timeZone: 'America/New_York',
    setTimer: (fn) => (timers.push(fn), timers.length),
    clearTimer: () => {},
  });
  const seen: { status: string; workers: string[] }[] = [];
  feed.subscribe((s, status) => seen.push({ status, workers: (s?.workers ?? []).map((w) => `${w.id}:${w.state}`) }));
  return { feed, seen, runTimers: () => timers.splice(0).forEach((f) => f()) };
}
const last = (f: LiveFeedSource) => ({ status: f.status, workers: (f.store.state?.workers ?? []).map((w) => `${w.id}:${w.state}`) });

test('SSE frames: event names, joined data lines, comments and CRLF, across chunk boundaries', () => {
  const parse = createSseParser();
  assert.deepEqual(parse(': keepalive\n\nevent: snap'), []);
  assert.deepEqual(parse('shot\r\ndata: {"a":\r\ndata: 1}\r\n\r\n'), [{ event: 'snapshot', data: '{"a":\n1}' }]);
  assert.deepEqual(parse('data: x\n\n'), [{ event: 'message', data: 'x' }]);
});

test('live: connecting until the office answers, then the real states through the adapter and the store', async () => {
  const office = fakeOffice();
  const { feed } = liveWith(office);
  feed.tick(0);
  await settle();
  assert.equal(feed.mode, 'live');
  assert.equal(feed.status, 'connecting', 'never live before the office answers');
  assert.equal(office.urls[0], '/api/observer', 'same origin, no resume the first time');
  office.streams[0].push(snapshotFrame('e1', 3, [worker('w1', 'starting')]));
  await settle();
  assert.deepEqual(last(feed), { status: 'live', workers: ['w1:starting'] });
  assert.equal(feed.store.state!.origin.kind, 'live');
  for (const [seq, status, state] of [
    [4, 'working', 'working'],
    [5, 'needs_input', 'needs-you'],
    [6, 'working', 'working'],
    [7, 'done', 'done'],
  ] as const) {
    office.streams[0].push(eventsFrame('e1', seq, { t: 'worker', worker: worker('w1', status) }));
    await settle();
    assert.deepEqual(last(feed), { status: 'live', workers: [`w1:${state}`] });
  }
  const w = feed.store.state!.workers[0];
  assert.equal(w.lastMessage, null, 'no message invented');
  assert.equal(feed.store.state!.usage.find((u) => u.provider === 'codex')!.weekly.usedPct, null, 'unread limits stay unknown');
  feed.dispose();
});

test('live: a dropped stream is not live, and reconnects resuming where it was', async () => {
  const office = fakeOffice();
  const { feed, runTimers } = liveWith(office);
  feed.tick(0);
  await settle();
  office.streams[0].push(snapshotFrame('e1', 3, [worker('w1', 'working')]));
  await settle();
  office.streams[0].end();
  await settle();
  assert.equal(feed.status, 'resyncing', 'the link is down: not live');
  runTimers();
  await settle();
  assert.equal(office.urls[1], '/api/observer?resume=e1%3A3');
  office.streams[1].push(`event: events\ndata: []\n\n`);
  await settle();
  assert.equal(feed.status, 'live');
  feed.dispose();
});

test('live: a gap asks for a fresh snapshot (no resume), and nothing shows live until it arrives', async () => {
  const office = fakeOffice();
  const { feed, runTimers, seen } = liveWith(office);
  feed.tick(0);
  await settle();
  office.streams[0].push(snapshotFrame('e1', 3, [worker('w1', 'working')]));
  await settle();
  const before = seen.length;
  office.streams[0].push(eventsFrame('e1', 9, { t: 'worker', worker: worker('w1', 'done') }));
  await settle();
  assert.equal(feed.stats.resyncs, 1);
  assert.notEqual(feed.status, 'live');
  runTimers();
  await settle();
  assert.equal(office.urls[1], '/api/observer', 'no resume after a gap');
  office.streams[1].push(snapshotFrame('e1', 9, [worker('w1', 'done')]));
  await settle();
  assert.deepEqual(last(feed), { status: 'live', workers: ['w1:done'] });
  assert.ok(seen.slice(before).every((s) => s.status !== 'live' || s.workers[0] === 'w1:done'), 'never live on the stale state after the gap');
  feed.dispose();
});

test('live: malformed frames are dropped and change nothing', async () => {
  const office = fakeOffice();
  const { feed } = liveWith(office);
  feed.tick(0);
  await settle();
  office.streams[0].push(snapshotFrame('e1', 1, [worker('w1', 'working')]));
  await settle();
  office.streams[0].push('event: events\ndata: {not json\n\n');
  office.streams[0].push(`event: events\ndata: ${JSON.stringify([{ epoch: 'e1', seq: 2, event: { t: 'worker', worker: { id: 'w1' } } }])}\n\n`);
  await settle();
  assert.equal(feed.stats.invalid, 2);
  assert.deepEqual(last(feed), { status: 'live', workers: ['w1:working'] });
  feed.dispose();
});

test('live: a paused-like or unknown office state never becomes a Stage 2 state', async () => {
  const office = fakeOffice();
  const { feed } = liveWith(office);
  feed.tick(0);
  await settle();
  office.streams[0].push(snapshotFrame('e1', 1, [worker('w1', 'idle'), worker('w2', 'exited', { exitCode: 0 }), worker('w3', 'offline')]));
  await settle();
  assert.deepEqual(last(feed).workers, ['w1:idle', 'w2:unknown', 'w3:unknown']);
  feed.dispose();
});

test('live: dispose closes the stream and stops reconnecting', async () => {
  const office = fakeOffice();
  const { feed, runTimers } = liveWith(office);
  feed.tick(0);
  await settle();
  feed.dispose();
  feed.dispose();
  runTimers();
  feed.tick(5000);
  await settle();
  assert.equal(office.urls.length, 1, 'no new connection after dispose');
});

test('the feed choice: live with a signed-in office, else the labelled fixture; ?feed= decides outright', async () => {
  assert.deepEqual(await chooseFeed('', async () => 200), { mode: 'live' });
  assert.deepEqual(await chooseFeed('', async () => 401), { mode: 'fixture', reason: 'not signed in to the office at this address' });
  assert.deepEqual(await chooseFeed('', async () => null), { mode: 'fixture', reason: 'no office reachable at this address' });
  assert.deepEqual(await chooseFeed('', async () => Promise.reject(new Error('offline'))), { mode: 'fixture', reason: 'no office reachable at this address' });
  assert.deepEqual(await chooseFeed('?feed=fixture', async () => 200), { mode: 'fixture', reason: null });
  assert.deepEqual(await chooseFeed('?feed=live', async () => null), { mode: 'live' });
});

test('SSE: a CRLF stream gives the same frames whichever byte a chunk ends on', () => {
  const stream = ': keepalive\r\n\r\nevent: snapshot\r\ndata: {"epoch":"e"}\r\n\r\nevent: events\r\ndata: [1,\r\ndata: 2]\r\n\r\n';
  const whole = createSseParser()(stream);
  assert.deepEqual(whole, [{ event: 'snapshot', data: '{"epoch":"e"}' }, { event: 'events', data: '[1,\n2]' }]);
  for (let cut = 1; cut < stream.length; cut++) {
    const parse = createSseParser();
    assert.deepEqual([...parse(stream.slice(0, cut)), ...parse(stream.slice(cut))], whole, `cut at ${cut}`);
  }
  // and byte by byte
  const parse = createSseParser();
  assert.deepEqual([...stream].flatMap((c) => parse(c)), whole);
});

test('the origin label: green "live" only with a live snapshot and a live status; connecting, then resyncing · not live', () => {
  const live = { kind: 'live', label: 'Agent Office (live, read-only)' };
  assert.deepEqual(originLabel('live', live, 'live', false), { hidden: false, text: '● Agent Office (live, read-only)', live: true, state: 'live' });
  assert.deepEqual(originLabel('live', null, 'connecting', false), { hidden: false, text: LIVE_CONNECTING, live: false, state: 'connecting' });
  assert.deepEqual(originLabel('live', live, 'connecting', false), { hidden: false, text: LIVE_CONNECTING, live: false, state: 'connecting' });
  assert.deepEqual(originLabel('live', live, 'resyncing', false), { hidden: false, text: LIVE_RESYNCING, live: false, state: 'resyncing' });
  assert.equal(originLabel('live', null, 'live', false).live, false, 'no live snapshot: not green, even if a status said live');
  for (const status of ['connecting', 'resyncing'] as const) {
    const text = originLabel('live', live, status, false).text;
    assert.doesNotMatch(text.replace(/not live/g, ''), /\blive\b|●/i, 'no live claim and no dot: only "not live"');
  }
  const fixture = { kind: 'fixture', label: 'FIXTURE: sample data, not live workers' };
  assert.deepEqual(originLabel('fixture', fixture, 'live', true), { hidden: false, text: fixture.label, live: false, state: 'fixture' });
  assert.equal(originLabel('fixture', fixture, 'live', false).hidden, true, 'the app page leaves the fixture label to the panels');
});

test('live: nothing to show (no snapshot) until the office first answers, so map and panels both say connecting', async () => {
  const office = fakeOffice();
  const { feed, seen } = liveWith(office);
  feed.tick(0);
  await settle();
  const shownState = () => feed.state; // read anew each time (not narrowed by the assertion below)
  assert.equal(shownState(), null, 'the adapter blank start is not shown');
  assert.equal(feed.status, 'connecting');
  assert.ok(seen.every((s) => s.workers.length === 0 && s.status === 'connecting'));
  office.streams[0].push(snapshotFrame('e1', 1, [worker('w1', 'working')]));
  await settle();
  assert.equal(shownState()?.workers[0].id, 'w1');
  feed.dispose();
});

test('live: the same observer frames feed the approvals stream (the panels\' Approvals tray): not in the feed without a QA list, in it with one', async () => {
  const office = fakeOffice();
  const { feed } = liveWith(office);
  let heard = 0;
  feed.approvals.subscribe(() => heard++);
  feed.tick(0);
  await settle();
  assert.equal(feed.approvals.state.inFeed, false, 'nothing from the office yet: not in the feed');
  // an observer without the QA list (an office before fuzyb/agent-office#70): still not in the feed, never "0 waiting"
  office.streams[0].push(snapshotFrame('e1', 3, [worker('w1', 'idle')]));
  await settle();
  assert.equal(feed.status, 'live');
  assert.equal(feed.approvals.state.inFeed, false);
  assert.equal(feed.approvalsAdapter.observerResume(), feed.adapter.observerResume(), 'both adapters read the same frames, at the same position');
  // an observer with the QA list (empty): in the feed, nothing waiting, and the tray hears it
  office.streams[0].push(`event: snapshot\ndata: ${JSON.stringify({ epoch: 'e2', seq: 1, workers: [worker('w1', 'idle')], tasks: [], limits: { claude: null, codex: null }, qa: [] })}\n\n`);
  await settle();
  assert.equal(feed.approvals.state.inFeed, true, 'the QA list is there: approvals are in the feed');
  assert.equal(feed.approvals.state.approvals.length, 0);
  assert.ok(heard > 0, 'the approvals listeners heard the change');
  feed.dispose();
});
