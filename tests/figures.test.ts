import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FIGURE_NEAR, FIGURE_WIDE, standIn } from '../src/client/features/figures/index.js';

// The draw-call budget's second pass: people far off in the commander view as simple stand-ins
// (features/figures), and the gong's still parts merged by material (features/gong/world.ts).

test('through your own eyes everyone is drawn in full; in the commander view, far off or zoomed wide, as a stand-in', () => {
  // Your own eyes (walking about, first or third person): never a stand-in, however far or wide.
  assert.equal(standIn(false, 999, 999), false);
  // The commander view, zoomed in: full near where it's looking, a stand-in further off.
  assert.equal(standIn(true, FIGURE_WIDE - 6, 3), false);
  assert.equal(standIn(true, FIGURE_WIDE - 6, FIGURE_NEAR - 0.1), false);
  assert.equal(standIn(true, FIGURE_WIDE - 6, FIGURE_NEAR + 0.1), true);
  // Zoomed out wide: everyone is a stand-in (there's no detail to see).
  assert.equal(standIn(true, FIGURE_WIDE, 0), true);
});

test('stand-ins cover you, everyone else, the herald and the guard, and are put back in full when they stop being one', () => {
  const src = readFileSync(path.join(import.meta.dirname, '../src/client/features/figures/index.ts'), 'utf8');
  for (const who of ['parts.me', 'parts.peers.remotes', 'w.herald.person', 'w.escort.guard']) assert.ok(src.includes(who), who);
  assert.ok(src.includes('for (const p of hidden) if (!now.has(p)) p.body.visible = true;'), 'anyone no longer a stand-in is drawn in full again');
  // Two instanced meshes for all of them, no shadows.
  assert.equal(src.match(/new THREE\.InstancedMesh\(/g)?.length, 1, 'one maker');
  assert.ok(src.includes("make(new THREE.CapsuleGeometry") && src.includes('make(new THREE.SphereGeometry'));
  assert.ok(src.includes('m.castShadow = false;'));
});

test('the gong’s frame and its disc are merged by material; what moves still moves', () => {
  const src = readFileSync(path.join(import.meta.dirname, '../src/client/features/gong/world.ts'), 'utf8');
  assert.ok(src.includes('group.add(mergeByMaterial(frame));'), 'the still frame, merged');
  assert.ok(src.includes('disc.add(mergeByMaterial(discParts));'), 'the disc, merged inside its own swinging group');
  assert.ok(src.includes('pivot.add(mergeByMaterial(cords));'), 'the cords, merged inside the pivot');
  // What the gong's update moves is still there to move: the pivot, the disc, the brass's glow and the wave.
  for (const moved of ['pivot.rotation.x =', 'disc.rotation.z =', 'brass.emissiveIntensity =', 'wave.visible =']) assert.ok(src.includes(moved), moved);
});
