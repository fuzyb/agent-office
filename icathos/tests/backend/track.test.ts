// The track stream's model: the reducer, its ordering and ownership rules, the media URL rule,
// the pure helpers, the fixtures, and that v1 is untouched by it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION } from '../../api/model.js';
import { ClientStore } from '../../api/client.js';
import { handleClientMessage } from '../../server/adapter.js';
import {
  applyTrackEvent, chiefsOf, emptyTrack, isMediaUrl, lastMessageOf, MESSAGE_KEEP, milestoneProgress, threadWith,
  TRACK_VERSION, type MediaRef, type TrackEnvelope, type TrackEvent,
} from '../../api/track.js';
import { ALL_FEEDS } from '../../server/fake-track.js';
import { FIXTURE_ORIGIN } from '../../server/fake-adapter.js';
import { createFixtureBackend } from '../../server/fixtures.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

const T0 = '2026-12-01T17:00:00.000Z';
const base = () => emptyTrack('e1', T0, FIXTURE_ORIGIN, ALL_FEEDS);
const env = (seq: number, event: TrackEvent, epoch = 'e1', at = T0): TrackEnvelope => ({ epoch, seq, at, event });
const media = (p: Partial<MediaRef> = {}): MediaRef => ({
  id: 'm1', kind: 'image', title: 'shot', taskId: null, workerId: null, messageId: null, role: 'after', url: null, at: T0, source: 'fixture', ...p,
});

test('v1 is unchanged: API_VERSION is still 1 and the track version is its own', () => {
  assert.equal(API_VERSION, 1);
  assert.equal(TRACK_VERSION, 2, 'track v2: stand-ups');
});

test('a v1 ClientStore ignores every track message, and a v1 server refuses track-hello as invalid', () => {
  const core = createFixtureBackend();
  const store = new ClientStore({ send: (m) => handleClientMessage(core, m).forEach((x) => store.receive(x)) });
  store.connect();
  const before = store.state;
  const track = createFixtureTrackBackend(() => core.snapshot());
  const tsnap = track.trackSnapshot();
  for (const msg of [
    { type: 'track-snapshot', id: 'h1', snapshot: tsnap },
    { type: 'track-events', events: [] },
    { type: 'track-resumed', id: 'h1', epoch: tsnap.epoch, fromSeq: 0, events: [] },
  ]) store.receive(msg as never);
  assert.equal(store.state, before);
  assert.equal(store.status, 'live');
  const answer = handleClientMessage(core, { type: 'track-hello', id: 't1', trackVersion: 1, resume: null });
  assert.deepEqual(answer.map((m) => m.type === 'error' && m.code), ['invalid-message']);
});

test('the reducer checks epoch and seq, and returns detached frozen state', () => {
  const s0 = base();
  assert.throws(() => applyTrackEvent(s0, env(2, { type: 'pause.cleared', workerId: 'w' })), /does not follow/);
  assert.throws(() => applyTrackEvent(s0, env(1, { type: 'pause.cleared', workerId: 'w' }, 'other')), /epoch/);
  const input = env(1, { type: 'district.upserted', district: { id: 'd', name: 'D', repo: null, source: 'fixture' } });
  const s1 = applyTrackEvent(s0, input);
  (input.event as { district: { name: string } }).district.name = 'changed';
  assert.equal(s1.districts[0].name, 'D');
  assert.ok(Object.isFrozen(s1) && Object.isFrozen(s1.districts[0]));
  assert.throws(() => { (s1.districts as unknown as unknown[]).push(1); }, TypeError);
  assert.equal(s0.seq, 0, 'the input snapshot is not changed');
});

test('every event type folds as documented', () => {
  let s = base();
  let seq = 0;
  const go = (e: TrackEvent, at = T0) => { s = applyTrackEvent(s, env(++seq, e, 'e1', at)); };
  go({ type: 'district.upserted', district: { id: 'b', name: 'B', repo: null, source: 'office' } });
  go({ type: 'district.upserted', district: { id: 'a', name: 'A', repo: 'o/a', source: 'office' } });
  assert.deepEqual(s.districts.map((d) => d.id), ['a', 'b']);
  go({ type: 'district.removed', districtId: 'b' });
  assert.deepEqual(s.districts.map((d) => d.id), ['a']);
  go({ type: 'milestone.upserted', milestone: { id: 'm', district: 'a', title: 'M', due: null, taskIds: ['t'], source: 'office' } });
  go({ type: 'milestone.removed', milestoneId: 'm' });
  assert.equal(s.milestones.length, 0);
  const msg = { id: 'x', at: T0, channel: 'team' as const, from: { kind: 'worker' as const, workerId: 'w1', name: 'W1' }, to: { kind: 'worker' as const, workerId: 'w2', name: 'W2' }, text: 'hi', media: [], source: 'office' as const };
  go({ type: 'message.posted', message: msg });
  go({ type: 'message.posted', message: { ...msg, text: 'hi (corrected)' } });
  assert.deepEqual(s.messages.map((m) => m.text), ['hi (corrected)'], 'same id is replaced in place');
  go({ type: 'media.added', media: media({ url: '/api/icathos/media/abc_1' }) });
  go({ type: 'media.removed', mediaId: 'm1' });
  assert.equal(s.media.length, 0);
  go({ type: 'shipped.recorded', item: { id: 's2', repo: null, number: null, title: 'later', district: null, taskId: null, at: '2026-12-01T12:00:00.000Z', atApproximate: false, source: 'office' } });
  go({ type: 'shipped.recorded', item: { id: 's1', repo: null, number: null, title: 'earlier', district: null, taskId: null, at: '2026-12-01T10:00:00.000Z', atApproximate: false, source: 'office' } });
  assert.deepEqual(s.shipped.map((x) => x.id), ['s1', 's2'], 'oldest first');
  go({ type: 'pause.requested', workerId: 'w1' }, '2026-12-01T17:01:00.000Z');
  go({ type: 'pause.requested', workerId: 'w1' }, '2026-12-01T17:05:00.000Z');
  assert.deepEqual(s.pausing, [{ workerId: 'w1', requestedAt: '2026-12-01T17:01:00.000Z' }], 'a repeated request keeps its time');
  go({ type: 'pause.cleared', workerId: 'w1' });
  assert.equal(s.pausing.length, 0);
  assert.equal(s.seq, seq);
});

test('only null or a same-origin media path is accepted as a media URL', () => {
  for (const ok of [null, '/api/icathos/media/a', '/api/icathos/media/A-b_9']) assert.ok(isMediaUrl(ok), String(ok));
  for (const bad of ['https://example.com/x.png', '//evil/x', '/api/icathos/media/', '/api/icathos/media/../x', '/api/icathos/media/a?x=1',
    'javascript:alert(1)', 'data:image/png;base64,AA', '/api/icathos/media/a/b', `/api/icathos/media/${'a'.repeat(65)}`, 1]) {
    assert.equal(isMediaUrl(bad), false, String(bad));
    assert.throws(() => applyTrackEvent(base(), env(1, { type: 'media.added', media: media({ url: bad as string }) })), /url/);
  }
});

test('the state keeps the newest MESSAGE_KEEP messages', () => {
  let s = base();
  for (let i = 1; i <= MESSAGE_KEEP + 3; i++) {
    s = applyTrackEvent(s, env(i, { type: 'message.posted', message: { id: `m${i}`, at: T0, channel: 'chat', from: { kind: 'owner' }, to: { kind: 'district', districtId: 'd' }, text: String(i), media: [], source: 'fixture' } }));
  }
  assert.equal(s.messages.length, MESSAGE_KEEP);
  assert.equal(s.messages[0].id, 'm4');
});

test('helpers: chiefs, last message, the owner thread, milestone progress', () => {
  const core = createFixtureBackend();
  const track = createFixtureTrackBackend(() => core.snapshot()).trackSnapshot();
  assert.deepEqual(chiefsOf(core.snapshot(), 'icathos').map((w) => w.id), ['fx-chief', 'fx-codex-chief']);
  assert.deepEqual(chiefsOf(core.snapshot(), 'galexii'), []);
  assert.deepEqual(lastMessageOf(track, 'fx-builder'), { text: 'Is the unit art final, or should I wait?', at: '2026-12-01T16:50:00.000Z' });
  assert.equal(lastMessageOf(track, 'fx-paused'), null, 'never said anything: null, not empty text');
  assert.deepEqual(threadWith(track, { kind: 'worker', workerId: 'fx-chief' }).map((m) => m.id), ['fx-msg-1', 'fx-msg-2']);
  assert.deepEqual(threadWith(track, { kind: 'worker', workerId: 'fx-builder' }), [], 'team messages are not the owner thread');
  assert.deepEqual(milestoneProgress(track.milestones[0], core.snapshot()), { done: 0, planned: 5, missing: 0 });
  assert.deepEqual(milestoneProgress({ ...track.milestones[0], taskIds: ['fx-t1', 'gone'] }, core.snapshot()), { done: 0, planned: 2, missing: 1 });
  assert.equal(milestoneProgress({ ...track.milestones[0], taskIds: [] }, core.snapshot()), null);
});

test('fixture track data is labelled as fixture, serves no media file, and every feed is declared', () => {
  const s = createFixtureTrackBackend().trackSnapshot();
  assert.equal(s.origin.kind, 'fixture');
  assert.match(s.origin.label, /FIXTURE/);
  assert.ok(s.media.length > 0 && s.media.every((m) => m.url === null));
  assert.ok([...s.districts, ...s.milestones, ...s.messages, ...s.media, ...s.shipped, ...s.standUps].every((x) => x.source === 'fixture'));
  assert.deepEqual(Object.keys(s.feeds).sort(), ['chat', 'districts', 'media', 'milestones', 'progress', 'replies', 'shipped', 'standups', 'team']);
  assert.deepEqual(s.pausing.map((p) => p.workerId), ['fx-reviewer']);
  assert.ok(s.shipped.every((x) => x.repo === 'example/fixture'), 'no real repository');
});
