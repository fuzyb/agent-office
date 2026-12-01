<!-- The Claude Chief's handoff for icathos-s2-scene, saved as of 2026-12-01 from F:\Ai-Projects\HQ\scratch\chief\icathos-scene-brief.md.
Verbatim, except 1 local path to the owner's read-only mockup folder is replaced with a placeholder, because this repository is public. -->

# Handoff: icathos-s2-scene (Icathos Stage 2, the world: the Scene and shell lane)

You are the Developer. Read roles/developer.md and AGENTS.md first.

## Context
Sky approved the Icathos spec and mockup. Icathos is a **new isometric command-center app** (TypeScript + Three.js, Electron shell, Node backend) that will replace AI Operations HQ and Mission Control. **It is not a reskin of agent-office.**
- **Spec:** `F:\Ai-Projects\HQ\scratch\chief\icathos-spec.md`, a read-only export.
- **Plan in force:** HQ issue fuzyb/ai-operations-hq#26 comments 7319207814, 7319222544, 7319249136, 7319317797 and 7319329326. Read each with `gh api repos/fuzyb/ai-operations-hq/issues/comments/<id>`.
- **Coordination:** the Claude Chief coordinates you. The Codex Chief coordinates the Backend desk and the Codex reviewer.

## The visual target (read-only; never commit it or copy it into a repo)
`<owner's local mockup folder>\` holds:
- `Main.dc.html`: the command map;
- `Board.dc.html`;
- `Approvals.dc.html`;
- `README.md`: the exact palette, fonts, isometric projection, island shape and object positions.

Open them with the Read tool. They are layout and style specs and won't run on their own.

## OWNER UPDATE (7319805970): your scope is narrower
Two new desks take parts of your old scope:
- **Icathos Panels** owns `icathos/panels/` and `icathos/board/`: the HUD and top bar with the usage bars, the unit card, the side panels, the chat bar, the team channel, the Task board and the Approvals tray.
- **Icathos Art** owns `icathos/assets/`: pillars, arch, walls, obelisk, workstations, hooded units, status rings and rock tiles, each a code factory returning an `Object3D`.

**You keep `scene/` and `shell/`, and you stay the only manifest and lock editor.** Your job now:
- the world: island layout, camera, lighting, glow and bloom, conduits placed, day and night later;
- **placing Art's assets** (use simple stand-ins until they land);
- unit walking and pathing, and station state visuals driven by events;
- clicking a unit fires a selection event that Panels' unit card reads;
- a canvas mount point under Panels' DOM overlay (agree it through the Chief);
- the Electron shell.

**Drop items 5 and 6 below** (unit card, HUD); Panels builds them. Add the scripts other desks ask for through the Chief.

## Where you work
- **Repo:** `fuzyb/agent-office`. Make a fresh clone or worktree from `origin/main` in `F:\Ai-Projects\HQ\scratch\icathos-scene\`, on a new branch. Recheck main first; the baseline is `ce48ef56374a6f9cf4aca071fff73c303ddfb6aa`.
- **Your lane:** the new top-level `icathos/` folder, specifically `scene/`, `board/` (presentation), `shell/`, and their tests (`tests/scene/`, `tests/shell/`).
- **The renderer imports NOTHING from `src/client`.**
- **The Backend desk owns `icathos/server/` and the shared `icathos/api/` contracts.** Consume its contract and don't edit those folders.
  - Until its contract lands, use a local fixture event feed that matches its draft.
  - If anything is unclear, ask the Claude Chief.

## Stage 2 definition of done (your part)
1. **The citadel:** the isometric citadel from the command-map artboard (floating island, ruins, obelisk glow and conduits), using the README's palette, projection and positions.
2. **The camera:** a fixed orthographic isometric camera. There's no walking around and no character picker.
3. **Units and stations:** hooded units walk to their workstations. A station glows while its unit works, pulses on "needs you" and turns green when done.
4. **States:** they come from the event feed only (working, needs you, done, paused). **Never fake a state with animation.**
5. **The click-a-unit card:** the task, progress (steps done out of planned), last message and usage, plus Talk, Assign, Pause and Send home buttons. Wire the buttons to the contract's commands, or disable them with a reason if they aren't available yet.
6. **The HUD panels,** laid out as in the mockup, including Claude and Codex usage bars:
   - a session bar and a weekly bar;
   - "today's share of the weekly limit (%)", display only;
   - **unknown or stale readings shown as unknown**, never invented.
7. **Reduced motion,** and readable text in glass panels.

## Packages
- **`electron` 45.5.0 is approved by Sky** (7319329326): an exact pin, as a devDependency, in `icathos/`'s own manifest. **It is the only new package.**
- **`three` stays at the locked 0.186.1**, with no manifest or lock change.
- **You are the only desk that edits the manifest and lock.**
- **You don't install anything.** The install is owner-run:
  - add the manifest entry in its own small commit;
  - put the **exact install command for Sky** in the PR body;
  - leave the lockfile to that install, and say so.
- **Until Electron is installed, build and test in the browser** with the Vite, TypeScript and playwright-core that agent-office already has.
- **node_modules:** borrow them from `F:\Ai-Projects\HQ\scratch\icathos-builder\agent-office\node_modules` through per-entry junctions. Unlink the junctions before deleting anything, and never delete recursively.

## Electron shell (`shell/`): write it now, run it after the install
- **Renderer security:**
  - sandboxed renderer, `contextIsolation: true` and `nodeIntegration: false`;
  - a narrow, validated IPC through the preload;
  - no shell or filesystem access from the renderer.
- **The backend runs as a separate process on the host's Node 26.13.1, never inside Electron.**
- **Never load host-native modules (`node-pty` and similar) in Electron,** and don't add rebuild tools.

## Tests and proof
- typecheck, tests and build;
- **deterministic headless screenshots** (Playwright on the Vite build) at 1920×1080 and 1366×768;
- **a short recording** of units walking and states changing;
- **in the PR body:** the screenshots side by side with the mockup screens, and a **self-score out of 100 against the mockup** (the target is 60+);
- **never run the agent-office `dsh`, `repos`, `workers`, `clone` or `install` test files on Windows:** they call the real gh and npm;
- use unique ports, and stop every server you start.

## Delivery
- **Small PRs** to agent-office `main`, with no stacking. Suggested order:
  1. scene skeleton plus the citadel;
  2. units, stations and states from the fixture feed;
  3. the unit card plus the HUD and usage bars;
  4. the Electron shell plus the manifest pin.
- **Post "New head: <full SHA>"** on each PR.
- **Reviews:** the Codex reviewer reviews every PR, cross-provider. The Electron and manifest PR **also** gets a second review from **a fresh non-author Claude reviewer**, hired by the Codex Chief when that PR's exact head posts. (Builder 2 has gone home.) Post that PR's head promptly, and tell the Claude Chief.

## Don'ts
- Never touch, stop or run anything under `mission-control` or `hq-2`.
- No GOVERNANCE paths (the list in `src/shared/merge.ts`) and no `.github` changes.
- No art purchases or paid generation. Use primitives and the mockup's shapes, and list any model needs in the PR.
- Work in the foreground only.
- Commit and push before you stop.
- End each turn with the PR link and head.
