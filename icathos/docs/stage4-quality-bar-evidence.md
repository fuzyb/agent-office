# Stage 4 quality bar: the evidence run (S4-G)

The screenshots and recordings Sky's sign-off is asked against (`stage4-plan.md` §5.4 and its S4-G row): every
Stage 3 and 4 surface, at 1920×1080 and 1366×768, compared with the approved mockup (`Main.dc.html`,
`Board.dc.html`, `Approvals.dc.html` and its README's palette; read only, never copied here).

- **Run:** 2026-12-02, on `main` `20bf694` (with fuzyb/agent-office#77), by the Icathos Scene desk. Windows, Chrome
  headless, Node v26.13.1. `main` then gained only the Sites runner (fuzyb/agent-office#75: `icathos/sites/`, no
  screen changed), so the evidence stands for `main` `15c044c` too.
- **How:** each surface's own shot script (`icathos/tests/scene/shots.ts`, `record.ts`, and
  `icathos/tests/panels/{shots,board-shots,app-board-shots,ledger-shots,tray-shots,sites-shots}.ts`) on its built
  preview, plus one throwaway capture for the sizes the scripts take at one size only (the media viewer, the
  paused card, the chat thread and team message, the evening wrap-up). Every capture goes through the capture
  guard (page only, this run's preview, headless). Every script's own checks passed.
- **Data:** FIXTURE only, labelled on screen. No office, session, cookie, desktop proof or key is in any shot,
  recording or `results.json` (each was scanned for token and secret shapes: none).
- **Evidence:** branch `icathos-s4-g-evidence`, commit `fdae166`, under `s4g/<surface>/`: 128 files (111 shots,
  10 recordings, 7 `results.json`, the DOM reads).

## Scores against the mockup

A score is how close the surface is to the mockup's look and layout, and whether it shows what it should, out of
100. A screen the mockup doesn't have is scored against the mockup's language (palette, panels, fonts).

| Surface | Score | Evidence (`s4g/…`) | Gaps |
| --- | --- | --- | --- |
| **The map** (citadel, units, conduits, obelisk, day and night) | **85** | `scene/map-{1920x1080,1440x900,1366x768}`, `dawn`, `dusk`, `night`, `work-landed`, `walking`, `talk-beam`, `spoke`; `scene/map-standup-pause-recording-1366x768.webm` | The projection, island and positions match the mockup exactly; the Art kit replaces its flat prisms (a richer look than the mockup, by design). The mockup's bubble is drawn only when the track stream sends a message. |
| **Stand-ups** (the war table) | **80** | `scene/standup-{1920x1080,1366x768}`, `standup-walking`, `standup-ended`, `standup-night-1920x1080`, `standup-not-in-feed`, `standup-1366x768-reduced-motion` | The mockup has no war table: it is scene-local placement behind the obelisk, in the mockup's palette. Shown only when the track stream reports a stand-up, which the live office's meetings now do (fuzyb/agent-office#62). |
| **The paused look** (card and map) | **65** | `panels-extra/card-paused-{1920x1080,1366x768}`, `panels/panels-main-1366x768-paused`, `panels/pause-from-feed-1366x768`, `scene/paused-selected-{1920x1080,1366x768}`, `scene/paused-1920x1080`, `scene/pausing-1366x768` | **The colours don't match the mockup:** its README sets paused to `#7f86a3` (grey). The card uses violet `#b9a7ff` (fuzyb/agent-office#68), and the map's chip is amber. Three colours for one state. The rule itself holds: "Paused" only from the feed, never after a press. |
| **Chat** (the chat bar and threads) | **80** | `panels-extra/chat-chief-thread-team-message-{1920x1080,1366x768}`, `panels/panels-main-1366x768-chief-thread`, `panels/talk-*`, `panels/talk-recording.webm` | The bar matches the mockup (Chief, unit, district; the cyan Send). The thread above it is the panels' own. **In the assembled app the thread says "not in the feed yet"**: the app page doesn't hand the track stream to the panels (see below). |
| **The team channel** | **80** | `panels-extra/chat-chief-thread-team-message-*`, `panels/panels-main-1366x768-team-message` | Matches the mockup (violet border, label, names in cloak colours). Same gap in the assembled app. |
| **The rundown** (morning and evening) | **85** | `panels/panels-main-{1920x1080,1366x768}`, `panels-extra/rundown-evening-{1920x1080,1366x768}`, `panels/panels-main-1366x768-evening` | The four tiles and their colours match. The mockup's "From Claude Chief · 9:00 AM" briefing paragraph isn't in the feed: the rundown is composed from the feeds. |
| **The Task board** | **80** | `board/board-{1920x1080,1366x768,…}`, `board/board-recording.webm`, `app-board/*` (opened from the map) | Five columns, owner dots, steps, PR and checks, as in `Board.dc.html`. Missing: card screenshots and drag-to-move (no command for moving cards; said on screen). |
| **Media** (the card's strip and the viewer) | **75** | `panels-extra/media-viewer-{fit,not-served}-{1920x1080,1366x768}`, `panels/media-viewer-*-1440x900`, `panels/media-zoom-recording.webm` | The mockup has only the card's placeholder ("Latest screenshot or recording appears here"); the viewer is the panels' own, in the mockup's palette. Files read "not served yet" until the office serves `/api/icathos/media/<id>`. |
| **The Ledger panel** | **75** | `ledger/ledger-{1920x1080,1366x768}-{today,weekly}`, `ledger-1440x900-session`, `ledger-1366x768-{late,feed-off,unavailable,loading}`, `ledger/ledger-recording.webm` | No Ledger screen in the mockup: it uses the Approvals screen's layout and palette. **Not reachable from the app yet** (its usage-bar entry is a Panels follow-up). Nits from its review (fuzyb/agent-office#71): `$0.00 est.` in an empty window; no `≥` on lower-bound notes. |
| **The Approvals tray** | **85** | `tray/tray-{1920x1080,1366x768,…}` (18 shots), `tray/tray-recording.webm` | Close to `Approvals.dc.html`: the header ("Approvals · 4 waiting · 1 held"), the list, the card's chips, before and after, the three buttons; Record is its own. Before and after read "not in the feed yet". **Not reachable from the app yet:** the top bar's Approvals button still reads "not in the feed yet". |
| **Sites** | **75** | `sites/sites-{1920x1080,1366x768,…}`, `sites/sites-recording.webm` | The mockup has only a "Sites" tab; the panel follows its palette. **Deploy is off in the panel:** the runner (S4-D2, fuzyb/agent-office#75) merged during this run, but the panel isn't connected to it yet, and its reason still says it waits for the runner. **Not reachable from the app yet:** the top bar has no Sites tab (the mockup has one). |

## The finding that matters most for the sign-off

The Stage 4 screens each work and pass their own checks **as stand-alone previews**, but the assembled app page
(`icathos/scene` with the panels) **doesn't reach them yet**:

1. **The Approvals tray:** the top bar's Approvals button reads "not in the feed yet" and opens nothing, although
   approvals are in the feed (fuzyb/agent-office#70) and the tray is live (fuzyb/agent-office#72).
2. **The Ledger panel:** no entry from the usage bars.
3. **Sites:** no tab in the top bar.
4. **Chat threads and the team channel:** the app page never calls the panels' `updateTrack`, so they read "not in
   the feed yet", while the map, fed by the same track stream, draws its bubbles, beams and stand-ups.

Sky signs Stage 4 off "by trying it in Icathos" (§5.4), so these four wirings come first. Each is small (a mount,
a tab, a button and one `updateTrack` call), in the Panels and Scene lanes.

**Also before sign-off:** one colour for paused, the mockup's `#7f86a3`, on the card and the map.

## What wasn't run

- Nothing against a live office: the evidence is FIXTURE data. Sky's own sign-off is in the real app.
- The Electron shell: the shots are of the browser previews. The shell's forwarding (fuzyb/agent-office#77) was
  checked live in Electron on its own PR.
