// Baked shading reproduces the mockup's stone; stations look the way their state says; reduced motion and the clock.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClock, motionPreference } from '../../scene/motion.js';
import { STATE_COLOR, shownState } from '../../scene/palette.js';
import { stationLook } from '../../scene/world/station-look.js';
import { hexToRgb, seeded, shadeHex } from '../../scene/world/shade.js';

const close = (a: string, b: string, tol = 2 / 255) => {
  const [x, y] = [hexToRgb(a), hexToRgb(b)];
  return x.every((v, k) => Math.abs(v - y[k]) <= tol);
};

test("the fixed light gives the mockup's stone faces from its top colour", () => {
  assert.ok(close(shadeHex('#5c5f72', 0, 1, 0), '#5c5f72'), 'top');
  assert.ok(close(shadeHex('#5c5f72', 0, 0, 1), '#4b4d5e'), '+j (left) face');
  assert.ok(close(shadeHex('#5c5f72', 1, 0, 0), '#3a3b4a', 3 / 255), '+i (right) face');
});

test('the seeded generator is deterministic', () => {
  const a = seeded(7);
  const b = seeded(7);
  for (let n = 0; n < 5; n++) assert.equal(a(), b());
});

test('an idle station is dim, with no screen and no glow', () => {
  const l = stationLook(null, 3, false);
  assert.equal(l.screen, 0);
  assert.equal(l.glow, 0);
  assert.notEqual(l.top, STATE_COLOR.working);
});

test('a station glows cyan while its unit works, steadily', () => {
  const a = stationLook('working', 0, false);
  const b = stationLook('working', 0.4, false);
  assert.equal(a.top, STATE_COLOR.working);
  assert.ok(a.glow > 0 && a.screen > 0);
  assert.deepEqual(a, b);
});

test('it pulses gold on needs-you, and holds a steady, brighter gold with reduced motion', () => {
  const t = [0, 0.2, 0.45, 0.7].map((s) => stationLook('needs-you', s, false).glow);
  assert.ok(Math.max(...t) - Math.min(...t) > 0.3, 'the glow pulses');
  assert.equal(stationLook('needs-you', 0, false).top, STATE_COLOR['needs-you']);
  const r = [0, 0.2, 0.45].map((s) => stationLook('needs-you', s, true));
  assert.ok(r.every((l) => l.glow === r[0].glow && !l.pulsing));
  assert.ok(r[0].glow >= 0.7);
});

test('it turns green when done', () => {
  assert.equal(stationLook('done', 0, false).top, STATE_COLOR.done);
});

test('Stage 2 shows three states only: there is no paused colour, and any other state shows none', () => {
  assert.deepEqual(Object.keys(STATE_COLOR).sort(), ['done', 'needs-you', 'working']);
  assert.equal(shownState('working'), 'working');
  assert.equal(shownState('paused'), null);
  assert.equal(shownState('unknown'), null);
  assert.equal(shownState(undefined), null);
  // a station whose unit has no shown state is simply idle
  assert.deepEqual(stationLook(shownState('paused'), 0, false), stationLook(null, 0, false));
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
