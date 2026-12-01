// The selection seam: the map announces every change as an `icathos:selection` DOM event, and honours
// `icathos:select-request` only for units it can select.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SELECTION_EVENT, SELECT_REQUEST_EVENT, createSelection, type SelectionDetail } from '../../scene/selection.js';

function setup(selectable: string[] = ['b2', 'rh']) {
  const target = new EventTarget();
  const heard: SelectionDetail[] = [];
  target.addEventListener(SELECTION_EVENT, (e) => heard.push((e as CustomEvent<SelectionDetail>).detail));
  const sel = createSelection(target, (id) => selectable.includes(id));
  const request = (unitId: string | null) => target.dispatchEvent(new CustomEvent(SELECT_REQUEST_EVENT, { detail: { unitId } }));
  return { target, heard, sel, request };
}

test('every change is announced once, with its source; repeats are not', () => {
  const { sel, heard } = setup();
  sel.set('b2', 'map');
  sel.set('b2', 'label');
  sel.set('rh', 'label');
  sel.set(null, 'left');
  assert.deepEqual(heard, [
    { unitId: 'b2', source: 'map' },
    { unitId: 'rh', source: 'label' },
    { unitId: null, source: 'left' },
  ]);
  assert.equal(sel.current, null);
});

test('a request selects a unit the map accepts, and clears on null', () => {
  const { sel, heard, request } = setup();
  request('rh');
  assert.equal(sel.current, 'rh');
  request(null);
  assert.equal(sel.current, null);
  assert.deepEqual(
    heard.map((d) => [d.unitId, d.source]),
    [
      ['rh', 'request'],
      [null, 'request'],
    ],
  );
});

test('a request for a unit not on the map (or leaving) changes nothing and announces nothing', () => {
  const { sel, heard, request } = setup(['b2']);
  sel.set('b2', 'map');
  request('ghost');
  request(42 as unknown as string);
  assert.equal(sel.current, 'b2');
  assert.equal(heard.length, 1);
});

test('in-process listeners hear the same changes; dispose stops requests', () => {
  const { sel, request } = setup();
  const seen: (string | null)[] = [];
  const off = sel.subscribe((d) => seen.push(d.unitId));
  request('b2');
  off();
  request('rh');
  assert.deepEqual(seen, ['b2']);
  sel.dispose();
  request('b2');
  assert.equal(sel.current, 'rh');
});

test('after dispose the selection is inert: set and clearing publish nothing, listeners are released, twice is safe', () => {
  const { target, heard, sel, request } = setup();
  const seen: (string | null)[] = [];
  sel.subscribe((d) => seen.push(d.unitId));
  sel.set('b2', 'map');
  const before = { heard: heard.length, seen: seen.length, current: sel.current };
  sel.dispose();
  sel.dispose();
  // a retained old selection must not reach the host (a new mount listens on the same container)
  sel.set('rh', 'map');
  sel.set(null, 'left');
  request('rh');
  const late: (string | null)[] = [];
  sel.subscribe((d) => late.push(d.unitId));
  sel.set('rh', 'map');
  assert.deepEqual({ heard: heard.length, seen: seen.length, current: sel.current }, before, 'no host event, no listener call, no change');
  assert.deepEqual(late, [], 'a listener added after dispose hears nothing');
  // a new selection on the same target works on its own
  const fresh = createSelection(target, () => true);
  fresh.set('rh', 'map');
  assert.equal(heard.length, before.heard + 1);
  assert.equal(heard.at(-1)!.unitId, 'rh');
});
