# Icathos assets, part 3: hooded units and status rings

The workers and their status rings, generated in code like the rest of the kit (`README.md`, PR #25;
`TECH.md`, PR #27), in the same palette with the same shared materials and light.

## Using them

```ts
import { createIsoLights } from './materials.js';
import { createUnitCrowd } from './units.js';

scene.add(createIsoLights());
const crowd = createUnitCrowd(24);                 // 17 draw calls, however many units
scene.add(crowd);
crowd.set(0, { provider: 'claude', role: 'builder', state: 'working', x: 3.5, z: 8.9, facing: Math.PI / 4, selected: true });
crowd.set(1, { provider: 'codex', role: 'chief', state: 'needs-you', x: 7.7, z: 4.9 });
// when the feed changes a unit: crowd.set(i, { ...crowd.unitAt(i)!, state: 'done' })
// when one leaves: crowd.unset(i)
// each frame:
crowd.update(seconds);                             // the rings' motion; pass 0 for reduced motion
```

For a single unit (a close-up, the unit card) use `createUnit(spec)`, `setUnitState(unit, state, selected)` and
`updateUnit(unit, seconds)`. `createStatusRing(state)` gives a ring on its own (at a desk, say).

- **Origin:** the unit's feet, facing +z; `facing` turns it (π/4 faces the camera, as the mockup draws them).
  The mockup stands each unit at `(i, j + 0.9)` of its station.
- **Sizes, from the mockup:** 36 px tall, 22 px across the hem on screen, the dark face in the hood at 30 px with
  the visor bar at 31 px; the ring 16 px across (the mockup's 16 × 7 px ellipse).
- **Cloaks:** Claude `#d9774f`, Codex `#3fb8a8`, with the mockup's dark `#0b0d17` outline as a hem band.
- **Role marks**, a small glowing glyph on the chest: chief a gold diamond, builder a cyan square, reviewer a violet
  hexagon, designer a pale cyan triangle.

## Status rings (Stage 2)

| State | Ring | Motion |
| --- | --- | --- |
| working | `#3ee6ff` | three arcs circle it |
| needs you | `#f2c14e` | a ripple spreads out and repeats; the band breathes |
| done | `#7ef0a8` | steady |
| any other state (paused, idle, …) | **no ring**, and a **dim, neutral visor** (`#3a3c4c`) | none |

**There is no paused cue in Stage 2** (Sky: paused is hidden or unavailable). `ringStateFor(state)` returns `null`
for anything but the three, and `createStatusRing()` throws for it; the paused grey `#7f86a3` is used nowhere
here (tested). The dim visor is the palette's closest colour to Scene's `#3a3f55`, so the two look alike. States
are plain strings: this is the kit's display rule, not the API's state list (`icathos/api`, #21), which it never
redefines. A selected unit's ring is doubled (a second band just outside), as the mockup draws it thicker. All
motion is transforms only, never a shared material.

## Budgets

| Factory | Triangles | Draws |
| --- | --- | --- |
| `createUnit()` (working, with its ring) | 244 to 250 | 7 |
| `createUnit({ state: 'needs-you' })` | 346 | 7 |
| `createUnit({ state: 'done' })` | 193 | 6 |
| `createUnit({ state: 'idle' })`, or any other state (dim visor, no ring) | 138 | 5 |
| `createStatusRing('working' / 'needs-you' / 'done')` | 112 / 208 / 64 | 2 / 2 / 1 |
| `createUnitCrowd()` with 20 units | about 4,750 | **17** |

The crowd packs each part's instances and sets its `count`, so a part only costs the units that wear it.

## glTF

```
node --import tsx icathos/assets/export-units-glb.ts
```

writes the nine single units and rings as `glb/<id>.glb` (6 to 39 KB). The crowd is a runtime construct and is
not exported. A test fails if a committed file no longer matches its factory.

## Preview

`preview-units.html`: every unit and ring on a turntable at the fixed isometric angle, the 20-unit crowd, the ring
and mark tables, and the mockup's six units at its positions under its camera.

```
npx vite --config icathos/assets/vite.config.ts                    # then http://127.0.0.1:4795/preview-units.html
node --import tsx icathos/assets/tests/shots-units.ts <out-dir> [port] [--record]
```

The shot script builds the page through Vite's API (entry and output folder overridden, no config change),
serves it on a unique port (default 4825), captures **the page only** in headless Chrome, writes
`turntable-units.webm` with `--record` from page screenshots replayed into a canvas, and stops the server.
