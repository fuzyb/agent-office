# Icathos renderer: the scene

The isometric command map of Icathos: a new app (TypeScript + Three.js), not a reskin of the office. It
imports nothing from `src/client` (a test checks this), and shares only the repository's `node_modules`.

The look is the approved Stage 1 mockup (the command-map artboard): its projection
`P(i, j, z) = [720 + (i - j) * 34, 250 + (i + j) * 17 - z]`, its island, ruins, arch, six workstations,
obelisk and conduits, and its palette. A fixed orthographic camera reproduces that projection exactly
(to 0.01 px; see `tests/scene/iso.test.ts`) and frames the artboard like the mockup's SVG
(`xMidYMid slice`) at any window size. There is no walking around, orbiting or zooming.

> **WORK IN PROGRESS: branch `icathos/scene-integration-wip`, no PR.** On this branch the Backend contract (#21, head
> `69b7fa2`) is merged **locally only**, and the map reads its `ClientStore` over the contract's fixture backend
> (`feed/source.ts`). Recovery is snapshot-only: the transport passes each `hello` on with `resume: null`, keeping
> the ClientStore's own id (the Backend desk's policy). No API type is replaced. The TEMPORARY mirror and fixture store of `icathos/scene-units` are gone here. It becomes
> a PR only after #21 and PR 2 merge.

## Layout

| Path | What it is |
| --- | --- |
| `iso.ts` | The projection, the camera's angle and framing (pure). |
| `layout.ts` | The island, ruins, arch, workstations, obelisk and gate, in the mockup's tiles and pixels (pure). |
| `palette.ts` | The mockup's palette and the state colours. |
| `camera.ts`, `stage.ts` | The fixed camera; the renderer and the frame loop. |
| `world/citadel.ts` | The island, its rock, the ruins, the obelisk. |
| `world/stations.ts`, `world/station-look.ts` | A workstation and its conduit, and how they look in each state (pure). |
| `feed/source.ts` | The map's feed: the contract's `ClientStore` over its fixture backend, plus a fixture timeline that drives the backend's own drivers and commands. |
| `seats.ts` | Which desk each worker stands at: **scene-local placement**, not assigned by the runtime (the contract has no desk for a worker). Pure. |
| `paths.ts`, `walk.ts` | A* routes round the ruins; where each unit is over time: walking in from the gate, across, or out (pure). |
| `world/unit-mesh.ts`, `world/units.ts` | The hooded units, kept in step with the feed; each station shows its unit's state once the unit is there. |
| `overlay.ts` | Unit names (buttons, so units can be chosen by keyboard) and the selected unit's speech bubble. |
| `mount.ts` | `mountScene(container)`: the scene layer at the bottom of a container, under any DOM overlay. |
| `selection.ts` | The selection seam: `icathos:selection` and `icathos:select-request` DOM events (pure, tested). |
| `world/shade.ts`, `world/mesh.ts`, `world/glow.ts` | Baked flat shading in the mockup's light; geometry helpers; glows. |
| `motion.ts` | Reduced motion (system setting or `?motion=reduced`) and the clock (`?clock=manual` for tests). |
| `sky.ts` | The mockup's night sky and stars, behind the canvas. |

## Commands (from the repository root)

```sh
npx tsc -p icathos/scene/tsconfig.json                       # typecheck (the scene and its tests)
node --import tsx --test icathos/tests/scene/*.test.ts       # tests
npx vite build --config icathos/scene/vite.config.ts         # build to icathos/dist/renderer
npx vite --config icathos/scene/vite.config.ts               # dev server on 127.0.0.1:4790 (ICATHOS_PORT to change)
node --import tsx icathos/tests/scene/shots.ts <out-dir> 4791  # deterministic screenshots of the build
node --import tsx icathos/tests/scene/record.ts <out.webm> 4793 27  # a short recording (page-only, deterministic)
```

The screenshots use the system Chrome (`ICATHOS_CHROME` to point elsewhere) with software WebGL
(SwiftShader), a manual clock, and fixed times, so the same build gives the same pictures. The recording
steps the same manual clock and screenshots the page at 15 fps, then plays the frames into a canvas that
MediaRecorder encodes: it can only ever contain the page. Both go through `tests/scene/capture-guard.ts`, which:
- launches headless Chrome only, with fixed flags, and refuses any screen- or tab-capture flag;
- disables `getDisplayMedia` and `getUserMedia` inside the page;
- before every capture, aborts unless the page is the app on its own loopback origin in headless Chrome.

## Mounting under an overlay, and selection

`mountScene(container)` adds `<div class="ic-scene">` (z-index 0) as the container's first child: the sky, the
WebGL canvas, the unit labels and the fixture badge. An overlay (the Panels desk's HUD) is added after it in the
same container, with `pointer-events: none` except on its own panels, so clicks fall through to the map.

Selection needs no Scene import. Both events are dispatched on the container, and they bubble:

| Event | Direction | `detail` |
| --- | --- | --- |
| `icathos:selection` | map → everyone | `{ unitId: string | null, source: 'map' | 'label' | 'request' | 'opening' | 'left' }`, on every change, including the selected unit leaving (`null`) |
| `icathos:select-request` | anyone → map | `{ unitId: string | null }`. The map selects only a unit that is on it and not walking out, then announces it. |

Unit ids are the feed's worker ids.

## Rules

- **Snapshots, events and fixture data are read-only.** The fixture is frozen, the store hands out deep-frozen snapshots and makes a new one per event; scene code copies before it changes anything (the units-layer tests run against frozen data). The Backend contract (#21) makes the same promise.
- **Not live is shown as not live.** While the feed is connecting or resyncing after a gap, the map is greyed and says so ("Resyncing with the feed: the map is not live"). Each snapshot request has an id, like the contract's `hello`, and only the snapshot answering that id makes the map live again. A duplicate, an in-order-looking push, or an answer to an older request does not. The store also tracks the highest `seq` it has seen (applied or not), and the map is never shown live while any observed gap is uncovered. A late reply that doesn't reach it leaves the map not live, and a fresh snapshot is requested.
- Every visible state comes from the event feed. Animation never stands in for a state: walking is
  movement only, and a unit's ring, visor and station show the feed's state for it.
- Reduced motion: nothing bobs, hovers or pulses; the needs-you pulse becomes a steady, brighter glow.
- Fonts: Space Grotesk and Inter are not bundled (no font files were approved), so the stacks fall back to
  Bahnschrift and Segoe UI on Windows. Nothing is fetched from the network at run time.
