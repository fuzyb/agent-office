import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BASE_RADIUS, MAX_ISLANDS, STATE, bridges, clearOf, extent, figures, layOut, radiusFor, stateOf, totals } from '../src/client/features/archipelago/layout.js';
import { panInput } from '../src/client/features/commander/rig.js';
import { View } from '../src/client/core/registry.js';
import type { FloorInfo } from '../src/shared/protocol.js';

// The archipelago overview (features/archipelago): every floor as an island, from the floors the office
// sends everyone, and what it says about each.

const floor = (id: string, over: Partial<FloorInfo> = {}): FloorInfo => ({ id, name: id.toUpperCase(), dir: `/p/${id}`, palette: 0, addedBy: 't', addedAt: 0, workers: 0, busy: 0, waiting: 0, people: 0, wing: 0, ...over }) as FloorInfo;

test('a floor says what it is up to: being cloned, someone waiting on you, at work, resting, or nobody there', () => {
  assert.equal(stateOf({ cloning: true, workers: 3, busy: 3, waiting: 1 }), 'cloning');
  assert.equal(stateOf({ workers: 5, busy: 4, waiting: 1 }), 'needs-you');
  assert.equal(stateOf({ workers: 5, busy: 2, waiting: 0 }), 'working');
  assert.equal(stateOf({ workers: 2, busy: 0, waiting: 0 }), 'idle');
  assert.equal(stateOf({ workers: 0, busy: 0, waiting: 0 }), 'empty');
  // Red is only ever for what needs you.
  for (const [s, { color }] of Object.entries(STATE)) if (s !== 'needs-you') assert.notEqual(color, STATE['needs-you'].color, s);
});

test('every floor is an island, none on another, and bigger the more workers it has', () => {
  const floors = Array.from({ length: 12 }, (_, i) => floor(`f${i}`, { workers: i * 2 }));
  const islands = layOut(floors);
  assert.equal(islands.length, 12);
  assert.deepEqual(islands.map((i) => i.floor.id), floors.map((f) => f.id), 'in the building’s order');
  for (let a = 0; a < islands.length; a++)
    for (let b = a + 1; b < islands.length; b++) {
      const d = Math.hypot(islands[a].x - islands[b].x, islands[a].z - islands[b].z);
      assert.ok(d > islands[a].radius + islands[b].radius, `${a} and ${b} overlap (${d.toFixed(1)} m apart)`);
    }
  assert.equal(radiusFor(0), BASE_RADIUS);
  assert.ok(radiusFor(9) > radiusFor(1));
  assert.ok(radiusFor(10_000) <= 13, 'but only so big');
  // The first floor is in the middle.
  assert.deepEqual([islands[0].x, islands[0].z], [0, 0]);
});

test('the bridges join every island, one fewer than there are, each to a near neighbour', () => {
  assert.deepEqual(bridges([]), []);
  assert.deepEqual(bridges([{ x: 0, z: 0 }]), []);
  const islands = layOut(Array.from({ length: 9 }, (_, i) => floor(`f${i}`)));
  const joined = bridges(islands);
  assert.equal(joined.length, islands.length - 1);
  // Everything is reachable from the first island.
  const seen = new Set([0]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [a, b] of joined)
      if (seen.has(a) !== seen.has(b)) {
        seen.add(a).add(b);
        grew = true;
      }
  }
  assert.equal(seen.size, islands.length);
  // Three in a row are joined in a row, not first to last.
  assert.deepEqual(new Set(bridges([{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 20, z: 0 }]).map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`)), new Set(['0-1', '1-2']));
});

test('the building’s totals and each island’s figures are the floors’ own counts', () => {
  const floors = [floor('hq', { workers: 6, busy: 4, waiting: 1 }), floor('galexii', { workers: 3, busy: 3 }), floor('new', { cloning: true })];
  assert.deepEqual(totals(floors), { workers: 9, busy: 7, waiting: 1, floors: 2 });
  assert.deepEqual(figures(floors[0]), ['needs-you', 'working', 'working', 'working', 'working', 'idle']);
  assert.deepEqual(figures(floors[1]), ['working', 'working', 'working']);
  assert.equal(figures(floor('big', { workers: 40, busy: 40 })).length, 12, 'a dozen at most');
  // Counts that don't add up (busy and waiting overlap in a moment between updates) never make extra figures.
  assert.equal(figures(floor('odd', { workers: 2, busy: 5, waiting: 4 })).length, 2);
  const e = extent(layOut(floors));
  assert.ok(e.reach >= BASE_RADIUS);
});

test('the frame is drawn from the first view effect that has a scene of its own, else the building’s', () => {
  const view = new View<never, never, never, string>();
  assert.equal(view.scene('building'), 'building');
  let on = false;
  view.add({ scene: () => (on ? 'archipelago' : null) });
  assert.equal(view.scene('building'), 'building');
  on = true;
  assert.equal(view.scene('building'), 'archipelago');
});

test('the overview is installed before the commander view, so its camera and scene come first', () => {
  const main = readFileSync(path.join(import.meta.dirname, '../src/client/main.ts'), 'utf8');
  const a = main.indexOf('installArchipelago(ctx');
  const c = main.indexOf('installCommander(ctx');
  assert.ok(a > 0 && c > 0 && a < c, 'installArchipelago comes before installCommander in main.ts');
});

// ---- Reviewer Chain F's findings on I6 (#14) ----------------------------------------------------------

test('the commander view under the overview holds still: no panning at the edge or from held keys while it is up', () => {
  const w = 1600;
  const h = 900;
  const keyW: [number, number] = [0, 1];
  const at = { paused: false, dragging: false, focused: true };
  // Not paused: the mouse at the right edge (where the floors panel is) pans right; a held W pans up.
  assert.deepEqual(panInput([], { x: w - 3, y: 450 }, w, h, 14, at), { right: 1, up: 0 });
  assert.deepEqual(panInput([keyW], null, w, h, 14, at), { right: 0, up: 1 });
  assert.deepEqual(panInput([keyW], { x: 3, y: 3 }, w, h, 14, at), { right: -1, up: 1 });
  // While the overview is up, neither moves the floor underneath (F or Esc would land on a shifted floor).
  const paused = { ...at, paused: true };
  assert.deepEqual(panInput([], { x: w - 3, y: 450 }, w, h, 14, paused), { right: 0, up: 0 });
  assert.deepEqual(panInput([keyW], { x: 3, y: 3 }, w, h, 14, paused), { right: 0, up: 0 });
  // Dragging, or the page not focused: no edge pan (keys still count).
  assert.deepEqual(panInput([], { x: w - 3, y: 450 }, w, h, 14, { ...at, dragging: true }), { right: 0, up: 0 });
  assert.deepEqual(panInput([keyW], { x: w - 3, y: 450 }, w, h, 14, { ...at, focused: false }), { right: 0, up: 1 });
  // And the commander view pauses it on the overview being up.
  const commander = readFileSync(path.join(import.meta.dirname, '../src/client/features/commander/index.ts'), 'utf8');
  assert.ok(commander.includes('paused: parts.archipelago.active()'), 'the commander view passes paused: the overview is up');
});

test('more floors than there are islands: the first MAX_ISLANDS are laid out, and the labels with them', () => {
  const many = Array.from({ length: MAX_ISLANDS + 6 }, (_, i) => floor(`f${i}`));
  const islands = layOut(many);
  assert.equal(islands.length, MAX_ISLANDS);
  assert.deepEqual(islands.map((i) => i.floor.id), many.slice(0, MAX_ISLANDS).map((f) => f.id));
  // The overview lays out once and gives that same list to the scene and the labels.
  const index = readFileSync(path.join(import.meta.dirname, '../src/client/features/archipelago/index.ts'), 'utf8');
  assert.ok(index.includes('const islands = layOut(store.floors);') && index.includes('world.set(islands, store.floor);') && index.includes('ui.render(islands, store.floor);'));
});

test('a label under the floors panel or the hint bar is hidden; one clear of them shows', () => {
  const panel = { left: 1300, top: 76, right: 1584, bottom: 804 };
  const hint = { left: 460, top: 790, right: 1140, bottom: 870 };
  const box = (x: number, y: number) => ({ left: x - 60, right: x + 60, top: y - 40, bottom: y });
  assert.equal(clearOf(box(800, 400), [panel, hint]), true);
  assert.equal(clearOf(box(1350, 400), [panel, hint]), false, 'under the panel');
  assert.equal(clearOf(box(800, 830), [panel, hint]), false, 'under the hint bar');
  assert.equal(clearOf(box(1230, 400), [panel, hint]), true, 'just clear of the panel');
  assert.equal(clearOf(box(800, 400), []), true);
});
