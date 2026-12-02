// Stage 3 talk, read side: the team channel and the owner's threads from the track stream, on the
// contract's own types (icathos/api/track.ts) and the backend's own track fixture: no mirror left.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deepFreeze } from '../../panels/freeze.js';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import type { DeepReadonly } from '../../api/own.js';
import { threadWith, type ReadonlyTrackSnapshot, type TrackMessage } from '../../api/track.js';
import { channelView, threadView, type LineView } from '../../panels/talk-view.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

const TZ = 'America/New_York';
// The backend's own track fixture (already detached and deep-frozen).
const T: ReadonlyTrackSnapshot = createFixtureTrackBackend().trackSnapshot();
const S = FIXTURE_SNAPSHOT;
const withTrack = (p: Partial<DeepReadonly<ReadonlyTrackSnapshot>>): ReadonlyTrackSnapshot => deepFreeze({ ...structuredClone(T), ...structuredClone(p) }) as ReadonlyTrackSnapshot;
const said = (l: LineView) => `${l.time} ${l.from.name}${l.from.provider ? `(${l.from.provider})` : ''} → ${l.to.name}: ${l.text}${l.attachments ? ` · ${l.attachments}` : ''}`;

test('the team channel: worker-to-worker messages, who to whom, when, oldest first', () => {
  const v = channelView(T, S, TZ);
  assert.equal(v.kind, 'lines');
  if (v.kind !== 'lines') return;
  assert.deepEqual(v.lines.map(said), [
    '11:50 AM Builder 2(claude) → Designer: Is the unit art final, or should I wait?',
    '11:52 AM Designer(claude) → Builder 2: Final for this stage; it is in review now. · 1 attachment',
    '12:10 PM Reviewer H(codex) → Builder 2: Two findings on the scene PR: a missing null check, and a test name.',
  ]);
  assert.equal(v.lines[0].when, 'Dec 1, 2026, 11:50 AM');
});

test('no track stream, or its team feed off, is "not in the feed yet", never "no messages"', () => {
  assert.deepEqual(channelView(null, S, TZ), { kind: 'not-in-feed', text: 'Worker-to-worker messages are not in the feed yet.' });
  assert.deepEqual(channelView(withTrack({ feeds: { ...T.feeds, team: false } }), S, TZ).kind, 'not-in-feed');
  assert.deepEqual(channelView(withTrack({ messages: T.messages.filter((m) => m.channel === 'chat') }), S, TZ), { kind: 'empty', text: 'No worker-to-worker messages yet.' });
});

test("the owner's thread with the Chief: both directions, oldest first; team messages are not in it", () => {
  const v = threadView(T, { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ);
  assert.equal(v.kind, 'lines');
  if (v.kind !== 'lines') return;
  assert.deepEqual(v.lines.map((l) => `${l.time} ${l.from.name}: ${l.text}`), [
    '11:40 AM You: Morning. What shipped overnight?',
    '11:42 AM Claude Chief: Two PRs merged overnight: units walking, and the board columns. The package approval waits on you.',
  ]);
});

test('a thread with no messages says so with the name; no chat feed is "not in the feed yet"', () => {
  assert.deepEqual(threadView(T, { kind: 'worker', workerId: 'fx-builder' }, 'Builder 2', S, TZ), { kind: 'empty', text: 'No messages with Builder 2 yet.' });
  assert.deepEqual(threadView(T, { kind: 'district', districtId: 'icathos' }, 'Icathos district', S, TZ), { kind: 'empty', text: 'No messages with Icathos district yet.' });
  assert.deepEqual(threadView(null, { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ), { kind: 'not-in-feed', text: 'Your conversations are not in the feed yet.' });
  assert.deepEqual(threadView(withTrack({ feeds: { ...T.feeds, chat: false } }), { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ).kind, 'not-in-feed');
  assert.deepEqual(threadView(T, null, null, S, TZ), { kind: 'empty', text: 'Choose who to talk to.' });
});

test("a district thread, an unidentified sender keeps its own label, and a unit not in the snapshot has no colour", () => {
  const msgs: TrackMessage[] = (
    [
    { id: 'x1', at: '2026-12-01T17:00:00.000Z', channel: 'chat', from: { kind: 'owner' }, to: { kind: 'district', districtId: 'icathos' }, text: 'Stand-up at 2.', media: [] },
    { id: 'x2', at: '2026-12-01T17:01:00.000Z', channel: 'chat', from: { kind: 'district', districtId: 'icathos' }, to: { kind: 'owner' }, text: 'Noted.', media: [] },
    { id: 'x3', at: '2026-12-01T17:02:00.000Z', channel: 'team', from: { kind: 'unknown', label: 'a hook with no worker id' }, to: { kind: 'worker', workerId: 'gone', name: 'Old Builder' }, text: 'ping', media: ['a', 'b'] },
    { id: 'x4', at: 'not a time', channel: 'chat', from: { kind: 'owner' }, to: { kind: 'district', districtId: 'galexii' }, text: 'Other district', media: [] },
    ] as Omit<TrackMessage, 'source'>[]
  ).map((m) => ({ ...m, source: 'fixture' as const }));
  const t = withTrack({ messages: msgs });
  // The thread is the contract's own threadWith.
  assert.deepEqual(threadWith(t, { kind: 'district', districtId: 'icathos' }).map((m) => m.id), ['x1', 'x2']);
  const c = channelView(t, S, TZ);
  assert.ok(c.kind === 'lines');
  if (c.kind !== 'lines') return;
  assert.deepEqual(c.lines.map(said), ['12:02 PM a hook with no worker id → Old Builder: ping · 2 attachments']);
  const g = threadView(t, { kind: 'district', districtId: 'galexii' }, 'Galexii district', S, TZ);
  assert.ok(g.kind === 'lines' && g.lines[0].time === 'time unknown' && g.lines[0].to.name === 'Galexii district');
});

test('the views never write to the track snapshot', () => {
  const before = JSON.stringify(T);
  channelView(T, S, TZ);
  threadView(T, { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ);
  assert.equal(JSON.stringify(T), before);
});

// ── No mirror: the panels are on icathos/api/track.ts ─────────────────────

test('the temporary track mirror and its copied fixture are gone', () => {
  const panels = path.resolve(import.meta.dirname, '../../panels');
  assert.ok(!existsSync(path.join(panels, 'track-shim.ts')), 'panels/track-shim.ts is deleted');
  assert.ok(!existsSync(path.join(panels, 'track-fixture.ts')), 'panels/track-fixture.ts is deleted');
});
