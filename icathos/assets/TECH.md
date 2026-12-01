# Icathos assets, part 2: the obelisk, conduits and workstations

The glowing half of the kit, generated in code like the stone half (`README.md`, PR #25), in the same palette,
with the same shared materials and light. Part 3 (units and status rings) joins the two catalogues, the two
preview pages and these notes into one.

## Using them

```ts
import { createIsoLights } from './materials.js';
import { createObelisk, updateObelisk } from './obelisk.js';
import { createConduitRun } from './conduit.js';
import { createWorkstation, setWorkstationState, updateWorkstation } from './workstation.js';

scene.add(createIsoLights());
const obelisk = createObelisk();                       // its axis on the ground
obelisk.position.set(5.75, 0, 5.75);                   // the mockup's P(5.75, 5.75)
const desk = createWorkstation('working');             // the desk's centre on the ground, the unit at +z
desk.position.set(3 + 0.55, 0, 4 + 0.35);              // the mockup's desk(3, 4)
scene.add(obelisk, desk, createConduitRun([5.75, 5.75], [3.5, 4.7]));
setWorkstationState(desk, 'needs-you');                // when the feed says so
// each frame:
updateObelisk(obelisk, seconds, energy);               // energy 0..1: the day's work landing
updateWorkstation(desk, seconds);
```

A conduit run carries its direction in its own rotation, so parent it rather than rotating it yourself.

## The pieces

| Factory | What | Triangles | Draws |
| --- | --- | --- | --- |
| `createObelisk()` | stepped dais with runes; the floating crystal (190 px tip, 160 px shoulder, 36 px foot, faces #2bb8d6 / #1b7f9c, #9ff3ff sheen, violet point); a violet and a cyan halo; three orbiting shards; the 150 × 75 px ground glow | 344 | 13 |
| `createConduitRun(from, to)` | a stone-lipped channel with a cyan core and a soft glow, sockets at both ends, any angle; equal lengths share geometry | 106 (3 tiles) | 5 |
| `createConduit(kind)` | one-tile pieces: `straight` (along x), `corner`, `tee`, `cross`, `end`; cyan or violet | 42 to 200 | 4 to 5 |
| `createConduitPulse()` | a bead of light to slide along a run with `pointAlongConduit()` | 8 | 1 |
| `createWorkstation(state)` | the mockup's desk (1.1 × 0.7 tiles, 16 px): a stone plinth, the console, a keyboard, a front light strip, an emitter post and a holo screen facing the unit | 182 | 8 |

- **States:** `setWorkstationState(ws, state)` swaps the top, the screen and its frame to shared palette
  materials: working `#3ee6ff` (the mockup's desk top), needs-you `#f2c14e`, done `#7ef0a8`. Every other value (`paused`,
  `idle`, `unknown`, `starting`, anything else) gets the idle look, dark with the screen off: Stage 2 has no paused
  cue, and no workstation mesh ever uses the palette's `paused` colour. Nothing is created; twenty stations share the same materials.
- **Motion:** `updateObelisk()` hovers the crystal, sways the halos, orbits the shards and sizes the glow;
  `updateWorkstation()` bobs the screen and pulses it for needs-you. Both change transforms only (never a shared
  material, which would change every copy), are deterministic, and stand still at `seconds = 0`, which is what
  reduced motion should pass.
- **The crystal is unlit:** its faces carry the mockup's own colours, so it reads the same at any time of day.
  The ground glow is one additive disc whose vertex alpha fades from 1 to 0 (`fx.ts`, colour from the palette,
  0.55 at the centre as in the mockup). It is marked `userData.decal`, so framing and picking can skip it.

## glTF

```
node --import tsx icathos/assets/export-tech-glb.ts
```

writes `glb/<id>.glb` for the tech catalogue (6 to 41 KB each), through the same `exportGlb()`. The ground glow
keeps its alpha fade; glows stay unlit. A test fails if a committed file no longer matches its factory.

## Preview

`preview-tech.html` shows every piece on a turntable at the fixed isometric angle, the station states, and the
obelisk, the six desks in the mockup's sample states and their conduits at the mockup's positions.

```
npx vite --config icathos/assets/vite.config.ts                  # then http://127.0.0.1:4795/preview-tech.html
node --import tsx icathos/assets/tests/shots-tech.ts <out-dir> [port] [--record]
```

The shot script builds the page through Vite's API with `icathos/assets/vite.config.ts`, overriding only the
entry and the output folder (`icathos/dist/assets-tech`), so no config changes. It serves the build on a unique
port (default 4798), takes the shots in headless Chrome with software WebGL, writes `turntable-tech.webm` with
`--record`, and stops the server.

## Checks

```
npx tsc -p icathos/assets/tsconfig.json
node --import tsx --test icathos/assets/tests/*.test.ts
```
