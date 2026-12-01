// The map's speech bubble keeps Stage 2's eligibility, the same as the unit card: a worker in a state Stage 2
// doesn't show (paused: Stage 3) has no message shown on the map.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bubbleText } from '../../scene/overlay.js';
import { createFixtureBackend } from '../../server/fixtures.js';

test('the bubble shows a message only for working, needs you and done; any other state shows none', () => {
  assert.equal(bubbleText({ state: 'working', lastMessage: 'Lighting pass' }), 'Lighting pass');
  assert.equal(bubbleText({ state: 'needs-you', lastMessage: 'Two findings' }), 'Two findings');
  assert.equal(bubbleText({ state: 'done', lastMessage: 'Shipped' }), 'Shipped');
  assert.equal(bubbleText({ state: 'paused', lastMessage: 'Paused, work saved' }), null);
  assert.equal(bubbleText({ state: 'unknown', lastMessage: 'anything' }), null);
  assert.equal(bubbleText({ state: 'working', lastMessage: null }), null);
});

test("the fixture's paused worker gets no bubble text", () => {
  const paused = createFixtureBackend().snapshot().workers.filter((w) => w.state === 'paused');
  assert.ok(paused.length > 0, 'the fixture has a paused worker');
  for (const w of paused) assert.equal(bubbleText(w), null, `${w.id}: ${w.lastMessage}`);
});
