// L6: Update & Restart in the observer feed. The office's projection (src/server/observer.ts setUpdate) carried through
// the app's own wire parser (observer-wire.ts): the `update` snapshot field and the `{t:'update'}` event, each strictly
// validated and bounded. An event type the parser doesn't know is still refused whole, and a frame carrying an update
// leaves the three adapters' own streams as they were.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Observer, type ObserverEnvelope } from '../../../src/server/observer.js';
import { projectUpdate, type ObservedUpdate } from '../../../src/server/icathos-update.js';
import { asUpdate, ObserverCursor, type ObsEvent, type ObsSnapshot } from '../../server/observer-wire.js';
import { LiveAdapter } from '../../server/live-adapter.js';

const SHA = 'c'.repeat(40);
const CUR = 'a'.repeat(40);
const UPDATE: ObservedUpdate = {
  current: CUR, state: 'idle', offer: { sha: SHA, commits: [{ sha: SHA, title: 'feat: a change' }], more: false }, notOffered: null,
  sha: null, message: null, waitingOn: [], checkedAt: 1_765_000_000_000,
};

/** A sink that records what the cursor hands on. */
function sink() {
  const got: { snapshots: ObsSnapshot[]; events: ObsEvent[] } = { snapshots: [], events: [] };
  return { got, sink: { rebuild: (s: ObsSnapshot) => void got.snapshots.push(s), apply: (e: ObsEvent) => void got.events.push(e) } };
}
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test('the snapshot carries the update; an office without the service (or an older observer) reads as null', () => {
  const o = new Observer(500, 'e1');
  assert.equal(o.snapshot().update, null);
  o.setUpdate(UPDATE);
  const { got, sink: s } = sink();
  assert.equal(new ObserverCursor().ingest('snapshot', json(o.snapshot()), s), 'ok');
  assert.deepEqual(got.snapshots[0]?.update, UPDATE);
  const older = json(o.snapshot()) as unknown as Record<string, unknown>;
  delete older.update;
  const s2 = sink();
  assert.equal(new ObserverCursor().ingest('snapshot', older, s2.sink), 'ok');
  assert.equal(s2.got.snapshots[0]?.update, null);
});

test("a change is one event, through the office's projection and the app's parser; no change, no event", () => {
  const o = new Observer(500, 'e1');
  const seen: ObserverEnvelope[] = [];
  o.subscribe((env) => void seen.push(env));
  const cursor = new ObserverCursor();
  const { got, sink: s } = sink();
  assert.equal(cursor.ingest('snapshot', json(o.snapshot()), s), 'ok');
  o.setUpdate(UPDATE);
  o.setUpdate(structuredClone(UPDATE));
  o.setUpdate({ ...UPDATE, state: 'waiting-idle', sha: SHA, waitingOn: ['Ada', 'Bo'], message: 'Waiting until no worker is mid-turn: Ada, Bo.' });
  o.setUpdate(null);
  assert.equal(seen.length, 3, 'the unchanged update sent nothing');
  assert.equal(cursor.ingest('events', json(seen), s), 'ok');
  assert.deepEqual(got.events.map((e) => (e.t === 'update' ? e.update?.state ?? null : e.t)), ['idle', 'waiting-idle', null]);
});

test("the office's projection keeps the feed within the parser's bounds (long lists and texts cut, bad values dropped)", () => {
  const big: ObservedUpdate = {
    ...UPDATE,
    offer: { sha: SHA, commits: Array.from({ length: 45 }, (_, i) => ({ sha: SHA, title: `t${i} ${'x'.repeat(300)}` })), more: false },
    // Ordinary words (a 900-letter run would be token-shaped, and scrubbed whole before the bound applies).
    message: 'word '.repeat(180), waitingOn: Array.from({ length: 30 }, (_, i) => `W${i}`), checkedAt: 9e15,
    current: 'not-a-sha', notOffered: { reason: 'bogus' as 'error', message: 'x' },
  };
  const p = projectUpdate(big)!;
  assert.equal(p.offer?.commits.length, 30);
  assert.equal(p.offer?.more, true, 'cut lists say there is more');
  assert.equal(p.offer?.commits[0]?.title.length, 200);
  assert.equal(p.message?.length, 500);
  assert.equal(p.waitingOn.length, 20);
  assert.equal(p.checkedAt, null, 'a time no Date can hold is not sent');
  assert.equal(p.current, null);
  assert.equal(p.notOffered, null);
  assert.deepEqual(asUpdate(json(p)), p, 'what the office sends, the app accepts');
});

test('asUpdate: exactly its fields, each in its bounds; anything else is not an update', () => {
  assert.equal(asUpdate(null), null);
  assert.deepEqual(asUpdate(json(UPDATE)), UPDATE);
  const bad: [string, unknown][] = [
    ['an extra field', { ...UPDATE, token: 'x' }],
    ['a missing field', (({ checkedAt: _, ...rest }) => rest)(UPDATE)],
    ['an unknown state', { ...UPDATE, state: 'deploying' }],
    ['a short SHA', { ...UPDATE, current: 'aaaaaaa' }],
    ['an offer with an extra field', { ...UPDATE, offer: { ...UPDATE.offer, url: 'x' } }],
    ['an offer with 31 commits', { ...UPDATE, offer: { sha: SHA, commits: Array.from({ length: 31 }, () => ({ sha: SHA, title: 't' })), more: true } }],
    ['a commit title over 200', { ...UPDATE, offer: { sha: SHA, commits: [{ sha: SHA, title: 'x'.repeat(201) }], more: false } }],
    ['a commit with a link', { ...UPDATE, offer: { sha: SHA, commits: [{ sha: SHA, title: 't', url: 'x' }], more: false } }],
    ['an unknown reason', { ...UPDATE, offer: null, notOffered: { reason: 'nope', message: 'x' } }],
    ['a message over 500', { ...UPDATE, message: 'x'.repeat(501) }],
    ['21 waiting workers', { ...UPDATE, waitingOn: Array.from({ length: 21 }, () => 'W') }],
    ['an empty name', { ...UPDATE, waitingOn: [''] }],
    ['a time no Date can hold', { ...UPDATE, checkedAt: 9e15 }],
    ['a list', [UPDATE]],
  ];
  for (const [why, v] of bad) assert.equal(asUpdate(v), undefined, why);
});

test('a malformed update refuses the whole snapshot, and the whole events frame', () => {
  const o = new Observer(500, 'e1');
  const snap = json(o.snapshot()) as unknown as Record<string, unknown>;
  assert.equal(new ObserverCursor().ingest('snapshot', { ...snap, update: { ...UPDATE, state: 'nope' } }, sink().sink), 'invalid');
  const cursor = new ObserverCursor();
  cursor.ingest('snapshot', snap, sink().sink);
  assert.equal(cursor.ingest('events', [{ epoch: 'e1', seq: 1, event: { t: 'update', update: { ...UPDATE, message: 'x'.repeat(501) } } }], sink().sink), 'invalid');
  assert.equal(cursor.ingest('events', [{ epoch: 'e1', seq: 1, event: { t: 'update', update: UPDATE, extra: 1 } }], sink().sink), 'invalid', 'the event itself has exactly its keys');
  assert.equal(cursor.ingest('events', [{ epoch: 'e1', seq: 1, event: { t: 'update' } }], sink().sink), 'invalid', 'an update event names its update (null or one)');
});

test('NEGATIVE: an event type the parser does not know is still refused whole, with the good events beside it', () => {
  for (const t of ['update.started', 'Update', 'updates', 'restart', 'app.update', 'bogus', '']) {
    const o = new Observer(500, 'e1');
    const cursor = new ObserverCursor();
    const { got, sink: s } = sink();
    cursor.ingest('snapshot', json(o.snapshot()), s);
    const frame = [
      { epoch: 'e1', seq: 1, event: { t: 'update', update: UPDATE } },
      { epoch: 'e1', seq: 2, event: { t, update: UPDATE } },
    ];
    assert.equal(cursor.ingest('events', frame, s), 'invalid', JSON.stringify(t));
    assert.deepEqual(got.events, [], 'nothing of a refused frame is applied');
    assert.equal(cursor.resume(), 'e1:0', 'the cursor stays where it was');
  }
});

test("an update event leaves the adapters' own streams as they were (they ignore it), and the frame is accepted", () => {
  const live = new LiveAdapter({ now: () => 1_765_000_000_000, timeZone: 'UTC' });
  const o = new Observer(500, 'e1');
  const seen: ObserverEnvelope[] = [];
  o.subscribe((env) => void seen.push(env));
  assert.equal(live.ingest('snapshot', json(o.snapshot())), 'ok');
  const before = JSON.stringify(live.snapshot());
  o.setUpdate(UPDATE);
  assert.equal(live.ingest('events', json(seen)), 'ok');
  const after = live.snapshot() as unknown as Record<string, unknown>;
  const { seq: _a, ...restAfter } = after;
  const { seq: _b, ...restBefore } = JSON.parse(before) as Record<string, unknown>;
  assert.deepEqual(restAfter, restBefore, "the v1 stream's facts are unchanged");
});
