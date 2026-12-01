// The world on the Art desk's kit: stations show the feed's three Stage 2 states and nothing else; role marks;
// reduced motion and the clock.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { STATIONS } from '../../scene/layout.js';
import { createClock, motionPreference } from '../../scene/motion.js';
import { STATE_COLOR, shownState } from '../../scene/palette.js';
import { buildCitadel } from '../../scene/world/citadel.js';
import { createStation } from '../../scene/world/stations.js';
import { roleMark } from '../../scene/world/units.js';

test('Stage 2 shows three states only: there is no paused colour, and any other state shows none', () => {
  assert.deepEqual(Object.keys(STATE_COLOR).sort(), ['done', 'needs-you', 'working']);
  assert.equal(shownState('working'), 'working');
  assert.equal(shownState('paused'), null);
  assert.equal(shownState('unknown'), null);
  assert.equal(shownState(undefined), null);
});

test("a station takes the feed's state, and idle for anything else; its conduit bead runs only while working", () => {
  const s = createStation(STATIONS[0], [5.75, 5.75]);
  const bead = () => s.object.children.find((c) => c.visible && c.name.startsWith('conduit-pulse'));
  s.setState('working');
  assert.equal(s.state, 'working');
  s.update(1.2, false);
  assert.ok(bead(), 'the bead runs while working');
  s.update(1.2, true);
  assert.equal(bead(), undefined, 'and not with reduced motion');
  s.setState(shownState('paused')); // a reported paused shows as idle
  assert.equal(s.state, null);
  s.update(1.2, false);
  assert.equal(bead(), undefined);
});

test("the citadel is built from the kit: its lights, the six workstations and the obelisk, at the mockup's positions", () => {
  const c = buildCitadel();
  const names = new Set<string>();
  c.group.traverse((o) => names.add(o.name));
  assert.ok(names.has('icathos-iso-lights'), "the kit's calibrated light");
  assert.ok(names.has('obelisk'));
  assert.equal(c.stations.length, 6);
  const obelisk = c.group.children.find((o) => o.name === 'obelisk')!;
  assert.deepEqual(obelisk.position.toArray(), [5.75, 0, 5.75]);
  let lights = 0;
  c.group.traverse((o) => {
    if (o instanceof THREE.Light) lights++;
  });
  assert.equal(lights, 2, 'one ambient and one directional light, nothing else');
});

test('role marks: the kit has four; any other role wears the nearest (builder)', () => {
  assert.equal(roleMark('chief'), 'chief');
  assert.equal(roleMark('Reviewer'), 'reviewer');
  assert.equal(roleMark('designer'), 'designer');
  assert.equal(roleMark('developer'), 'builder');
});

test('reduced motion follows the system setting unless the URL forces it', () => {
  const media = (matches: boolean) => ({ matches, addEventListener: () => {} });
  assert.equal(motionPreference('', media(true)).reduced, true);
  assert.equal(motionPreference('', media(false)).reduced, false);
  assert.equal(motionPreference('?motion=reduced', media(false)).reduced, true);
  assert.equal(motionPreference('?motion=full', media(true)).reduced, false);
});

test('a manual clock moves only when advanced; a real one follows real time', () => {
  const m = createClock(true, () => 1000);
  assert.equal(m.now(), 0);
  m.advance(1500);
  assert.equal(m.now(), 1.5);
  let t = 1000;
  const r = createClock(false, () => t);
  t = 3000;
  assert.equal(r.now(), 2);
  r.advance(5000);
  assert.equal(r.now(), 2);
});
