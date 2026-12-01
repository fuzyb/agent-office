---
task-id: icathos-s2-scene
objective-id: 20261201-icathos-stage2
project: icathos
author: developer (Icathos Scene, claude)
status: partial
completed: 2026-12-01
pr: fuzyb/agent-office#22, #23 (PR 2 waits on branch icathos/scene-units)
---

# Result: Icathos Stage 2, the world (Scene and shell lane)

## Summary

**What's built:** the scene and shell lane of Stage 2, after the owner's scope split (7319805970):
- the citadel from the approved command-map mockup, under a fixed orthographic isometric camera that reproduces the mockup's projection to within 0.01 px;
- hooded units walking real routes to their desks;
- stations driven only by feed states. **Stage 2 shows three states:** working, needs you and done (Sky, HQ #26 7320139175; pause is Stage 3, so there's no paused look);
- a selection event and a canvas mount for the Panels desk;
- the secured Electron shell, plus the exact `electron` 45.5.0 pin.

**Not in this lane any more:** the HUD and unit card belong to the Panels desk. The real models belong to the Art desk; the scene uses stand-ins built from simple shapes until Art's land.

**Status is partial:** PR 2 is built and waits, because there's no stacking. Integration with the Backend contract waits for #21 to merge.

## Deliverables

| PR / branch | Head | What |
| --- | --- | --- |
| #22 `icathos/scene-citadel` | see the PR | Scene skeleton and the citadel: camera, island and rock, ruins, arch, obelisk, conduits, idle desks, reduced motion, deterministic screenshots, these notes. Frozen for review. |
| #23 `icathos/shell-electron` | `3456df2` | The Electron shell (sandboxed, context-isolated, one validated IPC channel, the backend on host Node only) and `icathos/package.json` with `electron` 45.5.0 pinned exactly. The owner runs the install. The backend-test scripts are wired in. Frozen for review. |
| `icathos/scene-units` (PR 2, opens after #22 merges) | `a1afe6d` and later | Units walking and pathing, stations from feed states, the TEMPORARY contract mirror and fixture store, the selection seam, the canvas mount, read-only snapshots, resyncing shown as not live. |
| `icathos/scene-hud` (reference only, **not to be opened**) | `bd4c00b` | The HUD and unit card built before the scope split, kept for the Panels desk. |

- **Code:** `icathos/scene/` (the renderer) and `icathos/shell/` (the Electron main process and preload).
- **Tests:** `icathos/tests/scene/` and `icathos/tests/shell/`.
- **Tools:** `icathos/tests/scene/shots.ts` (deterministic headless screenshots) and `icathos/tests/scene/record.ts` (a page-only recording).

## Definition of done (Stage 2, this lane)

| Item | Status | Evidence |
| --- | --- | --- |
| The citadel (island, ruins, obelisk glow, conduits) in the mockup's palette, projection and positions | met (#22) | `tests/scene/iso.test.ts`, `layout.test.ts`; screenshots on #22 |
| A fixed orthographic isometric camera | met (#22) | `camera.ts`, `iso.test.ts` |
| Units walk to workstations; stations glow while working, pulse on needs you, go green when done | met (PR 2 branch) | `units.test.ts`, `walk.test.ts`, `look.test.ts`; screenshots and recording |
| States from the event feed only, never faked; Stage 2 shows working, needs you and done | met (fixture) | the units-layer tests run against frozen snapshots. **Live states wait for the Backend's feed (#21 and the observer).** |
| The click-a-unit card | moved to the Panels desk | reference branch `icathos/scene-hud` |
| HUD panels and usage bars | moved to the Panels desk | reference branch `icathos/scene-hud` |
| Reduced motion; readable text | met | `?motion=reduced`; tests in `look.test.ts` |
| Electron shell, secure, with the 45.5.0 manifest pin | met (#23), apart from running it | `tests/shell/security.test.ts`. `electron .` runs after the owner's install. |
| Deterministic screenshots at 1920×1080 and 1366×768, plus a short recording | met | `shots.ts`, `record.ts` (page-only) |

## How it was verified

All commands run from the repository root on Windows:
- `npx tsc -p icathos/scene/tsconfig.json`;
- `node --import tsx --test icathos/tests/scene/*.test.ts`;
- `npx tsc -p icathos/tests/shell/tsconfig.json` and `node --import tsx --test icathos/tests/shell/*.test.ts`;
- `npx vite build --config icathos/scene/vite.config.ts`;
- `node --import tsx icathos/tests/scene/shots.ts <out> <port>`.

The exact results for each change are in its PR.

**Not verified:**
- `electron .` and typechecking `shell/main.ts` and `shell/preload.cts` against Electron's types, which both need the owner-run install;
- live worker states, since no live feed is wired yet;
- CI, which doesn't run on `icathos/**` (its path filter).

## Memory entries added

- Owner-side auto-memory: page-only recordings, never tab or screen capture. A headless `getDisplayMedia` test grabbed the desktop. It was deleted at once, never committed, and reported to the Chief.

## Open issues and questions

- **Switching to #21's types:** once #21 merges, `scene/feed/api-temporary.ts` and `scene/feed/store.ts` are replaced by imports from `icathos/api/` and its `ClientStore`.
- **Placing Art's assets:** once Art's factories merge, the scene places them (#25, the stone kit, first). The factory names and the unit and origin conventions still need agreeing through the Chief.
- **Fonts:** fallbacks (Bahnschrift and Segoe UI) by decision.
- **Desks:** the contract has no station for a worker, so the map assigns desks itself (placement only).
