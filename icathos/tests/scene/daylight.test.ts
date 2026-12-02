// Day and night on the owner's clock, and the obelisk brightening as work lands (scene/daylight.ts, the citadel,
// the fixture feed).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { DAY_KEYS, dayPhase, daylightAt, easeEnergy, hourSource, obeliskEnergy, ownerHour } from '../../scene/daylight.js';
import { createFeedSource } from '../../scene/feed/source.js';
import { buildCitadel } from '../../scene/world/citadel.js';

const MOCKUP_DAY = { skyInner: '#1a1f3d', skyOuter: '#070912', haze: '#a66bff', hazeOpacity: 0.16, stars: 1, light: 1 };

test('daytime is the mockup look exactly; night is darker with brighter stars; dawn and dusk sit between', () => {
  for (const h of [8, 9.5, 12, 13, 15.25, 17]) assert.deepEqual(daylightAt(h), { phase: 'day', ...MOCKUP_DAY }, String(h));
  for (const h of [0, 2, 4.9, 21, 23.5]) {
    const d = daylightAt(h);
    assert.equal(d.phase, 'night');
    assert.ok(d.light < 1 && d.stars > 1, `${h}: dimmer light, brighter stars`);
  }
  assert.equal(dayPhase(6.5), 'dawn');
  assert.equal(dayPhase(18.5), 'dusk');
  assert.equal(dayPhase(24), 'night');
  assert.equal(dayPhase(-1), 'night');
  // no jumps: a minute never changes the light by more than a small step
  for (let m = 0; m < 24 * 60; m++) {
    const [a, b] = [daylightAt(m / 60), daylightAt((m + 1) / 60)];
    assert.ok(Math.abs(a.light - b.light) < 0.01 && Math.abs(a.stars - b.stars) < 0.02, `minute ${m}`);
  }
  assert.equal(DAY_KEYS[0].at, 0);
  assert.equal(DAY_KEYS.at(-1)!.at, 24);
});

test("the owner's clock: the hour in their time zone, to the minute", () => {
  const at = Date.UTC(2026, 11, 2, 0, 40); // 00:40 UTC on 2 December
  assert.equal(ownerHour(at, 'UTC'), 0 + 40 / 60);
  assert.equal(ownerHour(at, 'America/New_York'), 19 + 40 / 60, 'the evening before in New York (EST)');
  assert.equal(ownerHour(Date.UTC(2026, 6, 1, 12, 0), 'America/New_York'), 8, 'summer time in July (EDT)');
});

test('where the hour comes from: ?hour= pins it, a manual clock pins midday, else the owner\'s clock (?tz= or this machine)', () => {
  assert.deepEqual(hourSource('?hour=21.5', false, 'UTC'), { pinned: 21.5 });
  assert.deepEqual(hourSource('?hour=0', true, 'UTC'), { pinned: 0 });
  assert.deepEqual(hourSource('?clock=manual', true, 'UTC'), { pinned: 13 });
  assert.deepEqual(hourSource('', false, 'America/New_York'), { timeZone: 'America/New_York' });
  assert.deepEqual(hourSource('?tz=Europe/London', false, 'UTC'), { timeZone: 'Europe/London' });
  assert.deepEqual(hourSource('?tz=Not/AZone', false, 'UTC'), { timeZone: 'UTC' }, 'an unknown zone: this machine');
  for (const bad of ['?hour=25', '?hour=-1', '?hour=x', '?hour=']) assert.deepEqual(hourSource(bad, false, 'UTC'), { timeZone: 'UTC' }, bad);
});

test("the obelisk's energy is the share of tasks done; no tasks keeps the kit's default; it eases, or jumps with reduced motion", () => {
  assert.equal(obeliskEnergy([]), null);
  assert.equal(obeliskEnergy([{ column: 'done' }, { column: 'todo' }, { column: 'in-progress' }]), 1 / 3);
  assert.equal(obeliskEnergy([{ column: 'done' }]), 1);
  assert.equal(easeEnergy(0, 1, 0.05, true), 1, 'reduced motion: at once');
  let e = 0;
  const seen: number[] = [];
  for (let t = 0; t < 4; t += 0.05) seen.push((e = easeEnergy(e, 1, 0.05, false)));
  assert.ok(seen.every((v, i) => i === 0 || v >= seen[i - 1]), 'never goes back');
  assert.ok(seen[Math.round(0.5 / 0.05)] < 0.75, 'not at once');
  assert.equal(seen.at(-1), 1, 'there within a few seconds');
});

test("the citadel: the time of day scales the kit's lights (exactly the kit's at day); energy starts measured, then eases", () => {
  const c = buildCitadel();
  const lights: THREE.Light[] = [];
  c.group.traverse((o) => {
    if (o instanceof THREE.Light) lights.push(o);
  });
  const base = lights.map((l) => l.intensity);
  c.setDaylight(daylightAt(2).light);
  lights.forEach((l, i) => assert.ok(l.intensity < base[i], 'dimmer at night'));
  c.setDaylight(daylightAt(13).light);
  assert.deepEqual(lights.map((l) => l.intensity), base, 'exactly the kit at day');

  assert.equal(c.energy, 1, "the kit's default until measured");
  c.setEnergy(0); // the first measure: no task done yet
  assert.equal(c.energy, 0, 'where it starts');
  c.update(0, false);
  c.setEnergy(1 / 3); // a task lands
  c.update(0.5, false);
  assert.ok(c.energy > 0 && c.energy < 1 / 3, 'eases');
  c.update(5, false);
  assert.equal(c.energy, 1 / 3);
  c.setEnergy(2 / 3);
  c.update(5.05, true);
  assert.equal(c.energy, 2 / 3, 'at once with reduced motion');
  c.setEnergy(null);
  c.update(5.1, true);
  assert.equal(c.energy, 1, "no tasks: the kit's default");
});

test('the fixture lands two tasks as events, so the obelisk brightens only then', () => {
  const feed = createFeedSource();
  feed.tick(0);
  const done = () => feed.store.state!.tasks.filter((t) => t.column === 'done').length;
  feed.tick(19_000);
  assert.equal(done(), 0);
  feed.tick(20_000);
  assert.equal(done(), 1, 'Unit card art pass lands at 20 s');
  feed.tick(27_000);
  assert.equal(done(), 2, 'World scene lands after Builder 2 is done');
  assert.equal(obeliskEnergy(feed.store.state!.tasks), 2 / feed.store.state!.tasks.length);
  const landed = feed.store.state!.tasks.find((t) => t.id === 'fx-t2')!;
  assert.deepEqual(landed.progress, { done: 5, planned: 5, label: null });
});
