# Icathos renderer: the scene

The isometric command map of Icathos: a new app (TypeScript + Three.js), not a reskin of the office. It
imports nothing from `src/client` (a test checks this), and shares only the repository's `node_modules`.

The look is the approved Stage 1 mockup (the command-map artboard): its projection
`P(i, j, z) = [720 + (i - j) * 34, 250 + (i + j) * 17 - z]`, its island, ruins, arch, six workstations,
obelisk and conduits, and its palette. A fixed orthographic camera reproduces that projection exactly
(to 0.01 px; see `tests/scene/iso.test.ts`) and frames the artboard like the mockup's SVG
(`xMidYMid slice`) at any window size. There is no walking around, orbiting or zooming.

## Layout

| Path | What it is |
| --- | --- |
| `iso.ts` | The projection, the camera's angle and framing (pure). |
| `layout.ts` | The island, ruins, arch, workstations, obelisk and gate, in the mockup's tiles and pixels (pure). |
| `palette.ts` | The mockup's palette and the state colours. |
| `camera.ts`, `stage.ts` | The fixed camera; the renderer and the frame loop. |
| `world/citadel.ts` | The island, rock, ruins, arch, wall and obelisk: the Art desk's kit (`icathos/assets`) placed at the mockup's positions, under the kit's calibrated light. |
| `world/stations.ts` | A workstation from the kit with its conduit from the obelisk and a bead of light while working; the feed's state or idle (no paused look). |
| `feed/source.ts` | The map's feed: the contract's `ClientStore` (`icathos/api`) over its fixture backend (`icathos/server/fixtures.ts`), snapshot-only recovery, and a fixture timeline that drives the backend's own drivers and commands. |
| `feed/live.ts` | The live feed: Agent Office's read-only observer (`GET /api/observer`, same origin) through the Backend desk's `LiveAdapter` into one `ClientStore`; resumes after a drop, takes a fresh snapshot after a gap, and is never shown live while the link is down. |
| `feed/choose.ts` | Live when an office answers and is signed in at this origin, else the fixture (labelled); `?feed=` decides outright. |
| `feed/sse.ts` | A small Server-Sent Events parser (pure, tested). |
| `origin-label.ts` | The map's origin label: green "live" only while the feed is live; connecting or resyncing · not live otherwise (pure, tested). |
| `office-proxy.ts` | The dev and preview proxy's rules: loopback offices only, exactly GET /api/observer and GET /api/whoami (tested). |
| `seats.ts` | Which desk each worker stands at: **scene-local placement**, not assigned by the runtime (the contract has no desk for a worker). Pure. |
| `paths.ts`, `walk.ts` | A* routes round the ruins; where each unit is over time: walking in from the gate, across, or out (pure). |
| `world/beams.ts` | Talk beams: an arc of light between two units when one messages the other on the team channel. |
| `track/source.ts` | The Stage 3 track stream the scene reads (team messages, pause requests, stand-ups), in the contract's types (`api/track.ts`), and its TEMPORARY fixture timeline. |
| `standups.ts`, `world/war-table.ts` | Stand-ups at the war table: who gathers where, from the track stream's stand-up records only (pure, tested); the table itself, from the kit's materials, lit only while one runs. |
| `world/units.ts` | The hooded units, drawn by the kit's unit crowd, kept in step with the feed; each station shows its unit's state once the unit is there. |
| `overlay.ts` | Unit names (buttons, so units can be chosen by keyboard) and the selected unit's speech bubble, which shows a message only for a worker in a Stage 2 state (`bubbleText`). |
| `mount.ts` | `mountScene(container)`: the scene layer at the bottom of a container, under any DOM overlay. |
| `app.ts` | `mountApp(container)`: **the one app page** (`main.ts`). The map, then the Panels desk's `mountPanels` over it, in the same container. |
| `connect.ts` | The wiring between the two: one `ClientStore` for both, the selection events, the feed's clock and reduced motion (tested in Node). |
| `selection.ts` | The selection seam: `icathos:selection` and `icathos:select-request` DOM events (pure, tested). |
| `motion.ts` | Reduced motion (system setting or `?motion=reduced`) and the clock (`?clock=manual` for tests). |
| `sky.ts` | The mockup's night sky and stars, behind the canvas, coloured for the time of day. |
| `daylight.ts` | Day and night on the owner's clock, and the obelisk's energy from the work that has landed (pure, tested). |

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

## The one app page

`main.ts` mounts `mountApp(#app)`: the scene, then the Panels desk's HUD from their public entry
(`../panels/index.js`, imported, never copied or edited; a boundary test holds the scene to that one import).
`connect.ts` wires them:
- **One feed.** The panels get every change of the map's own `ClientStore` (`panels.update(state, status)`),
  starting with the state at mount, and never a status the store didn't give.
- **Selection.** A unit clicked on the map (or its label) fires `icathos:selection`, which the app hands to
  `panels.select(id)`, the unit card's input. A unit picked in a panel comes back as an `icathos:select-request`.
- **Time.** The panels age readings by the feed's clock (the fixture's), refreshed once per feed second.
- **Reduced motion.** The panels follow the scene's setting.
- **One track stream.** The panels get the same Stage 3 stream the map draws (`SceneHandle.track`), through
  `panels.updateTrack(state, status)`, at mount and on every track event or feed status change, with the feed's
  status. So the team channel shows the messages the map draws as beams. With no stream (a live office without one
  yet, or `?track=none`) the panels get null and say "not in the feed yet", as the map shows nothing of it.

`app.ts` gives the panels' Stage 4 screens their sources, all already merged, none of them new data:
- **The Approvals tray:** the feed's approvals stream (`FeedSource.approvals`): the contract's fixture with the
  fixture feed; live, the office's own, from the same observer frames, through the Backend desk's
  `LiveApprovalsAdapter` (a gap it sees reconnects for a fresh snapshot, like the v1 adapter's). Its buttons go to the
  office's command route (in the desktop app the shell forwards it).
- **The Ledger:** the Backend desk's `handleLedgerMessage` over the fixture ledger; live, over the feed's own v1 usage
  with no per-turn records, so it shows the plan figures and says the records are "not in the feed yet".
- **Sites:** the fixture readings; live, none ("not read yet": sites are read on the office's machine, and no route
  gives them to the app yet). Read only: Deploy stays off.

The panels show the feed's `origin.label` under their top bar, so the scene's own fixture badge is off on this page
(`mountScene(container, { fixtureTag: false })`).

**Teardown.** `mountApp` returns `dispose()`, which is safe to call more than once:
- it disconnects the wiring (the feed subscription, the selection listener, the frame hook and the motion listener);
- it destroys the panels;
- it disposes of the scene (`SceneHandle.dispose()`): it cancels the animation-frame loop, disconnects the resize
  observer, stops listening to the system motion setting, the canvas and selection requests, frees the GPU
  resources and the renderer, and removes the scene's elements and test hooks.

Nothing reaches the old panels afterwards, and the container can be mounted again
(`tests/scene/app-page.test.ts`).

## Day, night and the obelisk (`daylight.ts`)

**The map follows the owner's clock:** the hour in the time zone of the machine the app runs on (or `?tz=`), re-read once a minute. The look steps with the clock and nothing animates by itself, so it's the same with reduced motion.
- **Day (08:00 to 17:00)** is the mockup's own look, exactly.
- **Night** has a darker sky, a dimmer light (0.58 of the kit's) and brighter stars.
- **Dawn and dusk** sit between, with a warm tint in the haze.
- **Screenshots and previews:** `?hour=` pins the hour, and a manual clock pins midday. The test hook `setHour()` sweeps it for a recording.

**The obelisk brightens as work lands.** Its energy is the share of the snapshot's tasks that are done, passed to the Art kit's `updateObelisk`.
- It changes only when the feed reports a task done, which is an event, so it never brightens by itself.
- It eases over about two seconds, or at once with reduced motion.
- With no tasks, the kit's default is kept.
- The fixture lands two tasks during its timeline, through the fake backend's own `upsertTask`, so the brightening shows on fixture data.

## Live data

`main.ts` asks `feed/choose.ts` once at start:
- **An office answers at this origin and is signed in** (`GET /api/whoami` gives a JSON 200): **live**, from the office's read-only observer through the Backend desk's `LiveAdapter` (`ingest()` on every frame, `observerResume()` on reconnect).
- **Otherwise:** the fixture (dev and preview), labelled as sample data by the panels.
- **`?feed=fixture` / `?feed=live`:** decide outright. The screenshot and recording tools ask for the fixture.

**The live feed's rules:**
- **Never live while the link is down:** connecting until the office first answers (with no snapshot shown, so the map and the panels both say connecting), and resyncing while it reconnects.
- **A gap or a new observer epoch:** a fresh snapshot, without resuming.
- **Malformed frames:** dropped. Line ends can be LF, CRLF or CR, split anywhere across chunks.
- **Facts the office doesn't give stay unknown:** messages, task progress and unread limits. The office's states that aren't Stage 2's (starting, idle, exited, offline) show no state, as before.

**On screen (`origin-label.ts`):** the map's origin label sits where the fixture's label goes, so exactly one origin label shows either way.
- **"● Agent Office (live, read-only)", in green:** only while the feed is live and there's a live snapshot.
- **"Agent Office: connecting · not live", neutral:** before the office first answers.
- **"Agent Office: resyncing · not live", neutral:** while the link is down, and after a gap until the resync completes.
- The label follows every status change, not only new snapshots.

**Where the observer comes from:**
- **In a browser:** set `ICATHOS_OFFICE=http://127.0.0.1:<office port>` for `vite` / `vite preview`, and sign in to that office on the same host. The proxy's rules are in `office-proxy.ts`.
  - **Loopback only:** the office must be on `127.0.0.1`, `localhost` or `::1`. Any other value is refused when the server starts.
  - **Exactly two GET requests reach the office,** matched on the raw URL: `/api/whoami` and `/api/observer` (with at most `?resume=`). Other methods, suffixes, prefixes, encodings and routes are answered by the dev server and never forwarded.
  - **Nothing is added:** the browser's own request is passed on as it is.
- **In the Electron shell:** the shell's own office sign-in is a separate shell PR. Until then, the shell shows the labelled fixture.

## Stage 3 on the map: speech, talk beams and Pause

Every cue here comes from an event the feed sent. Nothing appears by itself.

**Speech bubbles (`overlay.ts`):**
- **When:** the moment the feed delivers a new message from a worker (its last message changes through a `worker.message` event), that unit gets a bubble for 6 s, whether or not it's selected.
- **Never replayed:** a snapshot or a resync holds old messages and shows none.
- **The same eligibility as the unit card (`bubbleText`):** a worker in a state Stage 2 doesn't show has no message shown, and a paused worker's message stays hidden until the panels' Pause UI shows it.

**Talk beams (`world/beams.ts`):**
- **When:** a team-channel message on the track stream (`message.posted`, channel `team`, from a worker to a worker) draws an arc of light between the two units for 4.5 s, with a pulse travelling from the sender to the recipient.
- **Who:** both units must be on the map and not leaving.
- **Never replayed:** a snapshot of old messages draws none.
- **Reduced motion:** the arc stays, steady, with no pulse.

**Pause (`overlay.ts` `pauseChip`):** shown only while a track stream is present (the contract that carries Pause).
- A pause asked for mid-turn shows "Pausing after this turn".
- A worker the v1 feed reports `paused` shows "⏸ Paused" in the mockup's paused grey (`#7f86a3`, the unit card's too), and its label turns that grey's light tint.
- **With no track stream** (the Stage 2 feed, today's live observer, or `?track=none`), Stage 2's no-paused rule stands.
- The Art kit has no paused ring or station yet, so the station stays idle.

**The track stream (`track/source.ts`)** uses the Backend desk's track contract (`api/track.ts`, from fuzyb/agent-office#40): its snapshot and event types, and `applyTrackEvent` for each event.
- Its fixture timeline of team messages and a pause is TEMPORARY, until the scene is given the contract's track client over a live track feed.
- **Fixture mode** has the fixture track. **Live mode** has none yet.

**Stand-ups at the war table** (`standups.ts`, `world/war-table.ts`), from the track contract's stand-up records (track v2, fuzyb/agent-office#53). Their one real source is the office's meeting room: a meeting a person called, with seats and a status.
- **The table:** the mockup has no war table, so it is **scene-local placement** (`layout.ts` `WAR_TABLE`), just behind the obelisk on the right. It's the open floor where it overlaps nothing, its six places are walkable, every desk is still reachable, and no pillar hides it (tested). It is built from the kit's materials and palette; it adds no colour of its own.
- **Who gathers:** only when the track stream reports a **running** stand-up (`standUpsNow`). Its seats walk to their places, head first. When it's reported done or removed, they walk back to **the same desks** they kept.
  - **Empty places:** a seat whose worker isn't on the map stays empty (never someone else). Seats beyond the six places stay at their desks.
  - **Two at once:** the earliest-started one gathers, and the caption says how many more are running.
  - **Desks while away:** a unit's desk goes dark while it's at the table, as a station shows only the unit standing at it.
- **What the table says:** lit (its plan and a ring of light) only while a stand-up runs there, with a caption "War table: <title> · round r of n". With no track stream, or one that doesn't carry stand-ups (a live office today), nobody ever gathers and the caption says "Stand-ups: not in the feed yet".
- **Never by a clock:** nothing here makes, times or ends a stand-up; a test checks the sources for timers. With reduced motion the units are there, and back, at once, and the table's light holds still.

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

- **Snapshots, events and fixture data are read-only.** The fixture is frozen, the store hands out deep-frozen snapshots and makes a new one per event; scene code copies before it changes anything (the units-layer tests run against frozen data). The Backend contract (fuzyb/agent-office#21) makes the same promise.
- **Not live is shown as not live.** While the contract's `ClientStore` is connecting or resyncing, the map is greyed and says so. Resyncs, gap coverage and frozen state are the `ClientStore`'s; the transport asks for a fresh snapshot (`resume: null`, keeping the store's own `hello` id).
- **Stage 2 shows three states: working, needs you and done** (owner 7320139175). Any other reported state (paused: Stage 3) shows no state anywhere on the map: no ring, an idle desk, no state in the label, and no message in the speech bubble, the same rule the unit card keeps.
- Every visible state comes from the event feed. Animation never stands in for a state: walking is
  movement only, and a unit's ring, visor and station show the feed's state for it.
- Reduced motion: nothing bobs, hovers or pulses; the needs-you pulse becomes a steady, brighter glow.
- Fonts: Space Grotesk and Inter are not bundled (no font files were approved), so the stacks fall back to
  Bahnschrift and Segoe UI on Windows. Nothing is fetched from the network at run time.
