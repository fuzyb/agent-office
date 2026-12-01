# Icathos assets

The world's models: low-poly, **generated in code** with the repository's `three` (0.186.1), in the approved
mockup's palette. No downloaded models, no paid generation, no new package.

The Scene desk places them in the world (`icathos/scene/`); this folder only makes them.

## Using an asset

```ts
import { createIsoLights, createPillar, createArch, createTileField, mockupIslandCells } from '../assets/index.js';

scene.add(createIsoLights());                 // once per scene: the light the colours are calibrated for
const p = createPillar({ height: 120 });      // a new Object3D; geometry and materials are shared
p.position.set(1.2 + 0.35, 0, 3.5 + 0.35);    // the mockup's stone(1.2, 3.5, 120), by its footprint centre
scene.add(p, createTileField(mockupIslandCells()));
```

- **Units:** one world unit is one island tile; x is the mockup's `i`, z its `j`, y is up. Heights in options
  are the mockup's artboard pixels (`PX` converts them, the same projection the scene uses).
- **Origin:** the centre of the asset's footprint, on the ground (y = 0). Tiles have their top face at y = 0, so
  tile (i, j) goes at (i + 0.5, 0, j + 0.5). Plinths and cornices stand up to 0.1 tiles proud of the mockup's
  footprints, as carving does.
- **Sharing:** every call returns a new `Group`, but copies of the same variant (same options) share their
  geometry, and every asset shares the materials of `materials.ts`. Twenty pillars are twenty objects over one
  set of buffers. Each asset draws one mesh per material it uses (2 to 6 draw calls); the tile field instances
  every tile (one draw per variant and material, 8 for the whole island).
- **No bottoms:** the camera always looks down, so faces pointing straight down are left out.

## The kit (stage 2, part 1)

| Factory | What | Triangles | Draws |
| --- | --- | --- | --- |
| `createRockTile('stone' \| 'stoneAlt')` | island tile: a block and a chamfered cut-stone slab, dark seams | 20 | 2 |
| `createRockTile('moss')` | the mockup's moss tile: a ragged moss cap and tufts | 75 | 3 |
| `createRockTile('cracked')` | a split slab, one half sunk | 33 | 2 |
| `createTileField(cells)` | any set of tiles, instanced; no variant given means the mockup's pattern | 20 to 75 a tile | ≤ 8 |
| `createRockChunk({ radius, depth })` | floating rock: flat top, jagged strata to a point (the island's underside, drifting shards) | 110 | 4 |
| `createPillar({ height })` | carved pillar: stepped plinth, chamfered shaft, bands, capital, a cyan rune, moss | 231 | 5 |
| `createPillar({ broken: true })` | snapped pillar: a jagged slanted break, fallen pieces, a violet rune | 194 | 5 |
| `createArch()` | the gate: two pillars, stepped corbels, lintel, cornice, keystone with a cyan rune | 385 | 6 |
| `createArch({ broken: true })` | the lintel snapped at 60%, its end fallen across the foot | 375 | 5 |
| `createBrokenWall()` | the mockup's low wall (1.6 × 0.6 tiles, 26 px): courses of blocks, the top half gone | 145 | 3 |
| `createBrokenWall({ height: 80 })` | a taller ruined run | 309 | 3 |

The counts are for the catalogue's defaults (`catalog.ts`), and each has a budget the tests enforce. Coming
next, in later PRs: the obelisk crystal, conduits, workstations (part 2); hooded units and status rings (part 3).

## Colour and light

- `palette.ts` is the mockup README's palette plus the face colours its `renderVals()` uses. **Every material
  takes its colour from it** (a test checks every mesh of every asset).
- `material(key, kind)` returns the one shared material for a colour: `lit` (flat Lambert), `glow` (unlit,
  runes and conduits) or `holo` (unlit, additive, translucent).
- `createIsoLights()` is one ambient and one directional light, calibrated so a face lit from above shows its
  material colour exactly, and the mockup's other two faces follow: carved stone `#5c5f72` comes out with the
  mockup pillar's `#4b4d5e` left face and `#3a3b4a` right face (within 1/255 in practice; the test allows 2). Slanted faces (broken
  tops, rock, chamfers) fall in between, which is what makes them read as carved. No shadows.

## glTF

`exportGlb(object)` (`glb.ts`) writes any asset as `.glb` with three's own `GLTFExporter`, in the browser or in
Node. Lit materials become rough, metal-free PBR materials of the same colour; glows become unlit
(`KHR_materials_unlit`). The catalogue's files are committed in `glb/` (3 to 33 KB each):

```
node --import tsx icathos/assets/export-glb.ts
```

A test re-exports them and fails if a committed file no longer matches its factory.

## Preview page

`preview.html` shows every asset on a turntable at the scene's fixed isometric angle (45° round, 30° up,
orthographic), with its triangle, draw-call and material counts, the palette in use, the light's three faces,
and the kit laid out at the mockup's positions under the mockup's camera.

```
npx vite --config icathos/assets/vite.config.ts           # http://127.0.0.1:4795/preview.html
npx vite build --config icathos/assets/vite.config.ts     # icathos/dist/assets-preview
```

`?spin=0` starts at the fixed angle; `?clock=manual` stops time (`window.__icathosAssets.advance(ms)` moves it);
`?speed=` sets the turntable in radians a second. Reduced motion stops the turntable.

## Checks

```
npx tsc -p icathos/assets/tsconfig.json
node --import tsx --test icathos/tests/assets/*.test.ts
npx vite build --config icathos/assets/vite.config.ts
node --import tsx icathos/tests/assets/shots.ts <out-dir> [port] [--record]
```

The last one serves the build on a unique port (default 4796), takes the screenshots in headless Chrome with
software WebGL, writes `turntable.webm` with `--record` (encoded in the browser, so no encoder is needed), and
stops the server.
