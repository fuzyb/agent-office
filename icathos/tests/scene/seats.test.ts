// Desks are the map's own placement: stable while a worker stays, freed when it leaves, first free for newcomers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignSeats, seatOrder } from '../../scene/seats.js';

const S = ['s1', 's2', 's3'];

test('newcomers take the first free desk, in feed order', () => {
  assert.deepEqual([...assignSeats(new Map(), ['a', 'b'], S)], [['a', 's1'], ['b', 's2']]);
});

test('a worker keeps its desk; a leaver frees it at once for the next newcomer', () => {
  const one = assignSeats(new Map(), ['a', 'b', 'c'], S);
  const two = assignSeats(one, ['a', 'c', 'd'], S); // b left, d joined
  assert.equal(two.get('a'), 's1');
  assert.equal(two.get('c'), 's3');
  assert.equal(two.get('d'), 's2');
  assert.equal(two.has('b'), false);
});

test('beyond the desks a worker has none, and gets one when a desk frees', () => {
  const full = assignSeats(new Map(), ['a', 'b', 'c', 'd'], S);
  assert.equal(full.get('d'), null);
  assert.equal(assignSeats(full, ['b', 'c', 'd'], S).get('d'), 's1');
});

test('desks fill going round the obelisk from s1', () => {
  assert.deepEqual(seatOrder(), ['s1', 's3', 's4', 's6', 's5', 's2']);
});
