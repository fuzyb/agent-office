# Icathos panels: the HUD over the map

The DOM overlay of the Icathos command map, in glass panels over the Scene desk's canvas: the top bar
with the usage bars (PR 1), the side panels (PR 2: the rundown, the districts, the unit card, the chat
bar and the team channel), then the Task board and the Approvals tray (`../board/`). Plain TypeScript and DOM: no React, no lit, no new package. It imports nothing
from `src/client` or from outside `icathos/` (a test checks this).

Owner of `icathos/panels/`, `icathos/board/` and `icathos/tests/panels/`: the Icathos Panels desk.
The world (`scene/`, `shell/`) is the Scene desk's; the contract (`api/`, `server/`) is the Backend
desk's, and the panels never edit it.

## The mount point (for the Scene desk)

```ts
import { mountPanels } from '../panels/index.js';

const panels = mountPanels(document.getElementById('app')!, {
  onSelectWorker: (id) => highlightUnit(id), // a panel picked a unit (board card, later PRs)
  reducedMotion: motion.reduced,
  onCommand: (command) => sendCommand(command), // resolves with the contract's CommandResult
});
const store = new ClientStore({ send, onChange: (state, status) => panels.update(state, status) });
// when the player clicks a unit on the map:
panels.select(workerId);
```

- `mountPanels(host)` appends one `div.icp-overlay[data-icathos-panels]` to `host`: `position:
  absolute; inset: 0; z-index: 10; pointer-events: none`. Only the panels themselves take pointer
  events, so the map stays clickable between them. Mount it after the canvas, in the same host.
- `update(state, status)` takes exactly what `ClientStore.onChange` gives, and never writes to
  `state`. Before the first snapshot (`state === null`) the panels show "Connecting… · not live"
  and no figures.
- `select(id)` is the map's unit selection; the unit card shows that unit (or asks for one).
- `onCommand(command)` sends the unit card's and chat bar's commands (`worker.talk`,
  `worker.send-home`) and resolves with the contract's `CommandResult`. Without it the panels have no
  command channel, and Send and Send home say so. Every result, including a refusal such as `busy` or
  `not-available`, is said on screen; a refused chat message stays in the box.
- `setReducedMotion(r)` follows the scene's `?motion=reduced`; the system setting and the scene's
  `ic-reduced-motion` class already turn transitions off.
- Every class is prefixed `icp-`; the stylesheets (`panels.css`, `side.css`) are imported by `index.ts`.

## Rules the panels keep

- **Every number and state comes from the snapshot.** A fact the snapshot lacks is shown as
  "unknown" (or "…" before the first snapshot), never as 0 or a guess. Codex usage is unknown in the
  fixtures, and the bars say so with a hatched, empty track.
- **Usage is display only** and follows `api/README.md`. Each window is fresh (the number), stale
  (greyed, with its age), reset or unknown (no number, with the reason in the tooltip). A bar warns at
  80%.
- **Today's share follows the contract's `describeToday` rule, and is never a false 0%.** Today's share
  of the weekly limit is `today.usedPctOfWeekly`, which covers readings only up to
  `today.throughObservedAt`.
  - With no `throughObservedAt`, it's **unknown**, with the contract's `unknownReason`. Nothing was
    measured since midnight, so it's never shown as 0%.
  - A number measured on an earlier local day is **unknown** ("a new day has started").
  - When `throughObservedAt` is older than `staleAfterMs`, the number is **stale**: greyed, with its
    age in the tooltip.
  - When `partial` is set, it's a lower bound ("≥ N%").
- **Snapshots are read-only.** The panels only read them; the preview and the tests deep-freeze every
  snapshot they pass in, so a write would throw.
- **Never "live" while the feed may have a gap; not live is said plainly** (`sync-view.ts`). The
  panels can't see the event stream, so they never claim more than the store does, and they fail
  closed:
  - they show "live" only when there is a snapshot and the store reports exactly `live`;
  - with no snapshot, they show "Connecting… · not live" and no figures at all;
  - with a snapshot and any other status, they show "Resyncing · not live". That includes a status a
    later API might add, or a bad value. The last synced figures are dimmed, and their tooltips and
    labels say so.
- **Stage 2 has three real states: working, needs you and done** (Sky, #26 7320139175; `stage.ts`).
  Pause moves to Stage 3, so "paused" is never shown as a state, label or count, even when a worker
  reports it: no district says "paused"; a unit in any state but those three reads "State
  unavailable", and its own last message (which can describe that state) is left off its card and the
  team channel; and the unit card's Pause button stays disabled with "Pause comes later".
- **Fixture data says so on screen** (the `origin.label` note under the top bar) until Backend's
  read-only live feed lands.
- **A button with no contract command yet** stays focusable, is marked `aria-disabled`, and says why
  (tooltip and a described-by note). Update & restart has no command until Stage 4. The Approvals
  button shows a live count; its tray is a later PR, and it never merges anything (merging is Stage 4).
- Data reaches the DOM through `textContent` only (a test bans `innerHTML`).
- Keyboard: every control is reachable with Tab, with a visible cyan focus ring, and data updates
  change text in place, so focus is never lost.

## Where the numbers come from

| On screen | From |
| --- | --- |
| Usage bars, reset times | `snapshot.usage[]` session and weekly windows, by the `describeWindow` rule, in the reading's time zone |
| Today's share | `usage[].today` (`usedPctOfWeekly`, `throughObservedAt`, `partial`, `dayStart`), by the `describeToday` rule |
| Districts | the `district` ids on workers and tasks, most workers in a Stage 2 state first |
| Approvals count | tasks in Ready to merge, tasks with a `needs-owner` blocker, and workers with a `needs-owner` blocker whose task isn't already counted |
| Rundown | counts from the snapshot, "as of" the owner's clock: tasks done today, tasks in progress, things blocked on anything but the owner, and things that need the owner (the Approvals items plus any needs-you worker not among them). The headline is the first blocker, else the first thing waiting for the owner. No Chief-written rundown exists in the contract yet. |
| Districts panel | tasks done out of tasks listed in each district; no milestone is claimed |
| Unit card | the selected worker: name, role and provider; its state (Working, Needs you, Done, or "State unavailable"); its blocker; its linked task's title and `progress` ("No task linked", "Its task is not in the snapshot" and "No progress reported" are said as such, never 0%); `lastMessage`; and its provider's usage (the contract has no per-worker usage) |
| Team channel | each unit's `lastMessage`, units in a Stage 2 state, most recent state change first: the contract has no worker-to-worker messages yet, and the panel says so |
| Chat targets | "Chief" is a worker whose role is chief (Claude first); the unit is the selection; "District" is unavailable (no command) |

## The contract shim (TEMPORARY read-only mirror of #21 at 07de8e8; deleted when #21 merges)

The panels consume `icathos/api/` and never redefine it. The Backend desk's contract (#21) is frozen
at `07de8e8e48307628f16c8d834ecd77b652f6370b` and is still unapproved until its two reviews pass. Its
`icathos/api/README.md` is the canonical spec. It isn't on `main` yet, so `contract.ts` stands in for
it under the owner's rule:
- **minimal and read-only:** it declares only the fields the panels read, all `readonly`, with the
  names and types of #21 at `07de8e8`, and none of the old shapes;
- **marked:** its first line is "TEMPORARY read-only mirror of icathos/api (#21) at 07de8e8; deleted
  when #21 merges";
- **no logic beyond reading:** types and interfaces only.

`tests/panels/shim.test.ts` enforces this: the marker and the full head, every field and array
`readonly`, no functions or values, and no declared field that the panels don't read.

The shim holds no logic, so until #21 merges the panels follow the contract's two display rules in
their own code, in `usage-view.ts`:
- `windowStatus` follows `describeWindow` (whether a window is fresh, stale, reset or unknown);
- `todayStatus` follows `describeToday`, keyed on `throughObservedAt`.

There is one difference: `describeToday` uses the contract's `startOfLocalDay` to spot a new day, while
`todayStatus` compares local calendar dates. The result is the same.

`fixture-snapshot.ts` is fixture data, not schema: the exact snapshot #21's `createFixtureBackend()`
serves at the fixture's "now" (generated by running that code), typed through the shim.

**When #21 merges:**
1. Delete `contract.ts`, and import the same types from `icathos/api/` (`model.js`, `client.js`,
   `protocol.js`).
2. Replace `windowStatus` with the contract's `describeWindow`, and `todayStatus` with its
   `describeToday` (both in `icathos/api/usage.js`).
3. Feed the preview from `createFixtureBackend()` through a `ClientStore`, and delete
   `fixture-snapshot.ts`.

## Contract needs (raised through the Claude Chief to the Backend desk)

- **District names and milestones**: the snapshot has district ids only, so names are the id in
  title case and the districts panel can't show "stage 1 mockup · 80%" until a district model exists.
- **Approvals**: there is no approvals model (plain summary, review verdict, risk, media, head). The
  count is derived from tasks and blockers until one exists.
- **Update & restart**: no command (Stage 4, owner-gated).
- **The rundown**: no Chief-written briefing (what shipped overnight, blockers in words, the time it was
  written). The panel counts from the snapshot until one exists.
- **The team channel**: no worker-to-worker messages (from, to, text, time). The panel shows each
  unit's latest words until they exist.
- **Per-worker usage**: the unit card shows its provider's usage, labelled "all workers".
- **District talk**: no command to message a whole district.
- **Media**: no screenshots or recordings on workers or tasks, so the card's media box says none are reported.

## Commands (from the repository root)

```sh
npx tsc -p icathos/panels/tsconfig.json                      # typecheck (panels, board and their tests)
node --import tsx --test icathos/tests/panels/*.test.ts      # tests
npx vite build --config icathos/panels/vite.config.ts        # preview build to icathos/dist/panels-preview
npx vite --config icathos/panels/vite.config.ts              # preview dev server on 127.0.0.1:4795 (ICATHOS_PANELS_PORT)
node --import tsx icathos/tests/panels/shots.ts <out-dir> 4796  # screenshots, DOM and keyboard checks, recording
```

The screenshot run serves the build with `vite preview` on the given port and stops it afterwards. It
uses the system Chrome (`ICATHOS_CHROME` to point elsewhere), the fixture's fixed clock, and checks
what the top bar and side panels say (`side-checks.ts`), that nothing overlaps at 1366×768, the
chat and Send home commands and their refusals, Pause doing nothing, the Tab order and focus ring,
focus surviving a data update, and reduced motion. The recording is encoded by Chrome's own MediaRecorder from captured frames, so no ffmpeg
or download is needed.

Fonts: Space Grotesk and Inter are not bundled (no font files were approved, nothing is fetched at
run time), so the stacks fall back to Bahnschrift and Segoe UI on Windows.
