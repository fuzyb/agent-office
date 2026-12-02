// Stage 3's map cues, the pure parts: the talk beams layer, the fixture track and its events (TEMPORARY), the pause
// chip and the bubble eligibility. The browser test (talk-page.test.ts) covers them on the assembled page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { TRACK_VERSION } from '../../api/track.js';
import { bubbleText, pauseChip } from '../../scene/overlay.js';
import { TRACK_TIMELINE, createFixtureTrack } from '../../scene/track/source.js';
import { BEAM_SECONDS, arcPoints, beamOpacity, createBeamsLayer } from '../../scene/world/beams.js';

const at = (x: number, z: number) => new THREE.Vector3(x, 0, z);

test('a beam needs both units on the map, two different units and a message it has not shown yet', () => {
  const present = new Set(['a', 'b']);
  const beams = createBeamsLayer((id) => present.has(id));
  assert.equal(beams.add('m1', 'a', 'b', 0), true);
  assert.equal(beams.add('m1', 'a', 'b', 0), false, 'the same message again: no second beam');
  assert.equal(beams.add('m2', 'a', 'a', 0), false, 'to itself: none');
  assert.equal(beams.add('m3', 'a', 'gone', 0), false, 'a unit not on the map: none');
  assert.deepEqual(beams.live().map((b) => b.id), ['m1']);
  beams.dispose();
});

test('a beam lasts its time, fades in and out, and goes at once when a unit leaves', () => {
  const anchors = new Map([
    ['a', at(1, 1)],
    ['b', at(5, 3)],
  ]);
  const beams = createBeamsLayer(() => true);
  beams.add('m1', 'a', 'b', 10);
  beams.update(10.1, false, (id) => anchors.get(id) ?? null);
  assert.equal(beams.live().length, 1);
  beams.update(10 + BEAM_SECONDS + 0.01, false, (id) => anchors.get(id) ?? null);
  assert.equal(beams.live().length, 0, 'its time is up');
  beams.add('m2', 'a', 'b', 20);
  anchors.delete('b');
  beams.update(20.5, false, (id) => anchors.get(id) ?? null);
  assert.equal(beams.live().length, 0, 'the recipient left: the beam goes');
  assert.equal(beamOpacity(-1), 0);
  assert.ok(beamOpacity(0.1) > 0 && beamOpacity(1) === 0.9 && beamOpacity(BEAM_SECONDS - 0.1) < 0.9);
  assert.equal(beamOpacity(BEAM_SECONDS), 0);
  beams.dispose();
});

test('reduced motion: the arc shows, steady, and the travelling pulse is hidden', () => {
  const beams = createBeamsLayer(() => true);
  beams.add('m1', 'a', 'b', 0);
  const anchor = (id: string) => (id === 'a' ? at(0, 0) : at(4, 0));
  beams.update(1, true, anchor);
  const pulse = beams.group.children.find((o) => o.name === 'beam-pulse-m1') as THREE.Mesh;
  const line = beams.group.children.find((o) => o.name === 'beam-m1') as THREE.Mesh;
  assert.equal((pulse.material as THREE.MeshBasicMaterial).opacity, 0);
  assert.ok((line.material as THREE.MeshBasicMaterial).opacity > 0);
  beams.update(1.5, false, anchor);
  assert.ok((pulse.material as THREE.MeshBasicMaterial).opacity > 0, 'with motion, the pulse travels');
  beams.dispose();
});

test('the arc rises between the two units and ends at both', () => {
  const pts = arcPoints(at(0, 0), at(4, 2), 10);
  assert.equal(pts.length, 11);
  assert.deepEqual([pts[0].x, pts[0].z, pts[10].x, pts[10].z], [0, 0, 4, 2]);
  assert.ok(pts[5].y > pts[0].y, 'higher in the middle');
});

test('the fixture track (TEMPORARY) sends its events as the clock reaches them, once, in order', () => {
  const track = createFixtureTrack();
  const seen: string[] = [];
  track.subscribe((_s, e) => seen.push(e.type === 'message.posted' ? `msg:${e.message.id}` : 'workerId' in e ? `${e.type}:${e.workerId}` : e.type));
  track.tick(8_999);
  assert.deepEqual(seen, []);
  track.tick(11_000);
  assert.deepEqual(seen, ['msg:fx-m1', 'pause.requested:fx-reviewer-k']);
  assert.deepEqual(track.state.pausing.map((p) => p.workerId), ['fx-reviewer-k']);
  track.tick(30_000);
  assert.equal(seen.length, TRACK_TIMELINE.length);
  assert.deepEqual(track.state.pausing, [], 'the pause took effect');
  assert.equal(track.state.messages.length, 3);
  track.tick(60_000);
  assert.equal(seen.length, TRACK_TIMELINE.length, 'nothing twice');
  track.dispose();
  track.tick(90_000);
});

test("the fixture track is a contract track snapshot: fixture origin, only the team channel, replies and stand-ups in the feed", () => {
  const m = TRACK_TIMELINE[0].event;
  // a corrected message (same id) replaces the old one, and a repeated pause request keeps its first time
  const track = createFixtureTrack([
    { at: 1, event: m },
    { at: 2, event: m },
    { at: 3, event: { type: 'pause.requested', workerId: 'w' } },
    { at: 4, event: { type: 'pause.requested', workerId: 'w' } },
  ]);
  assert.equal(track.state.trackVersion, TRACK_VERSION, "the contract's own track version, whichever it is");
  assert.equal(track.state.origin.kind, 'fixture');
  assert.deepEqual(
    Object.entries(track.state.feeds).filter(([, on]) => on).map(([k]) => k),
    ['team', 'replies', 'standups'],
  );
  track.tick(10);
  assert.equal(track.state.seq, 4);
  assert.equal(track.state.messages.length, 1);
  assert.deepEqual(track.state.pausing, [{ workerId: 'w', requestedAt: '2026-12-01T14:00:00.003Z' }]);
  assert.ok(Object.isFrozen(track.state), 'deep-frozen, as the contract serves it');
  track.dispose();
});

test('the pause chip shows only while Pause is in the feed; a paused message stays hidden, as on the unit card', () => {
  const on = { pauseShown: true, pausing: new Set(['k']) };
  const off = { pauseShown: false, pausing: new Set(['k']) };
  assert.equal(pauseChip({ id: 'p', state: 'paused' }, on), '⏸ Paused');
  assert.equal(pauseChip({ id: 'k', state: 'working' }, on), 'Pausing after this turn');
  assert.equal(pauseChip({ id: 'x', state: 'working' }, on), null);
  assert.equal(pauseChip({ id: 'p', state: 'paused' }, off), null, 'no track stream: Stage 2, no paused cue');
  assert.equal(pauseChip({ id: 'k', state: 'working' }, off), null);
  assert.equal(bubbleText({ state: 'paused', lastMessage: 'Paused, work saved' }), null);
  assert.equal(bubbleText({ state: 'working', lastMessage: 'Lighting next' }), 'Lighting next');
});
