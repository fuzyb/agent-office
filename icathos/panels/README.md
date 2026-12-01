# Icathos panels: the HUD over the map

The DOM overlay of the Icathos command map, in glass panels over the Scene desk's canvas: the top bar
with the usage bars (this PR), then the unit card and side panels, the Task board and the Approvals
tray (`../board/`). Plain TypeScript and DOM: no React, no lit, no new package. It imports nothing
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
- `select(id)` is the map's unit selection; the unit card (next PR) reads it.
- `setReducedMotion(r)` follows the scene's `?motion=reduced`; the system setting and the scene's
  `ic-reduced-motion` class already turn transitions off.
- Every class is prefixed `icp-`; the stylesheet is imported by `index.ts`.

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
  reports it: no district says "paused", and the unit card's Pause button (PR 2) stays disabled with
  "Pause comes later".
- **Fixture data says so on screen** (the `origin.label` note under the top bar) until Backend's
  read-only live feed lands.
- **A command known to be unavailable is natively `disabled`**: it can't be focused or clicked, and
  says why in its tooltip and a described-by note. Update & restart has no command until Stage 4.
  Approvals aren't in the feed yet, so the Approvals badge reads **"not in the feed yet"** (no derived
  count) and the button is disabled; its tray is a later PR, and it never merges anything (merging is
  Stage 4). The Task board tab is disabled until its screen lands in the next panels PR.
- **District names aren't in the feed yet**: a district tab shows its id in title case, and its
  tooltip and accessible name say its name and milestone are "not in the feed yet".
- **Usage is the provider's**: each usage group's tooltip and accessible name say it is "provider
  usage, shared by all Claude workers" (or Codex workers), display only.
- Data reaches the DOM through `textContent` only (a test bans `innerHTML`).
- Keyboard: every control is reachable with Tab, with a visible cyan focus ring, and data updates
  change text in place, so focus is never lost.

## Where the numbers come from

| On screen | From |
| --- | --- |
| Usage bars, reset times | `snapshot.usage[]` session and weekly windows, by the `describeWindow` rule, in the reading's time zone |
| Today's share | `usage[].today` (`usedPctOfWeekly`, `throughObservedAt`, `partial`, `dayStart`), by the `describeToday` rule |
| Districts | the `district` ids on workers and tasks, most workers in a Stage 2 state first (names and milestones: not in the feed yet) |
| Approvals | nothing yet: approvals aren't in the feed, so the badge says "not in the feed yet" |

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
1. Delete `contract.ts`, and import the same types from `icathos/api/` (`model.js`, `client.js`).
2. Replace `windowStatus` with the contract's `describeWindow`, and `todayStatus` with its
   `describeToday` (both in `icathos/api/usage.js`).
3. Feed the preview from `createFixtureBackend()` through a `ClientStore`, and delete
   `fixture-snapshot.ts`.

## Contract needs (raised through the Claude Chief to the Backend desk)

- **District names and milestones**: the snapshot has district ids only, so a tab shows the id in
  title case and says its name and milestone are "not in the feed yet" until a district model exists.
- **Approvals**: there is no approvals model (plain summary, review verdict, risk, media, head), so
  the badge says "not in the feed yet" and shows no count until one exists.
- **Update & restart**: no command (Stage 4, owner-gated).

## Commands (from the repository root)

```sh
npx tsc -p icathos/panels/tsconfig.json                      # typecheck (panels and their tests; board/ has its own tsconfig)
node --import tsx --test icathos/tests/panels/*.test.ts      # tests
npx vite build --config icathos/panels/vite.config.ts        # preview build to icathos/dist/panels-preview
npx vite --config icathos/panels/vite.config.ts              # preview dev server on 127.0.0.1:4805 (ICATHOS_PANELS_PORT)
node --import tsx icathos/tests/panels/shots.ts <out-dir> 4796  # screenshots, DOM and keyboard checks, recording
```

The screenshot run serves the build with `vite preview` on the given port and stops it afterwards. It
uses the system Chrome (`ICATHOS_CHROME` to point elsewhere), the fixture's fixed clock, and checks
what the top bar says, the Tab order and focus ring, focus surviving a data update, and reduced
motion. The recording is encoded by Chrome's own MediaRecorder from captured frames, so no ffmpeg
or download is needed.

Every screenshot and recorded frame goes through the recorder guard (`tests/panels/capture-guard.ts`):
it refuses unless the page is this run's loopback preview, in a headless browser, with the panels'
`data-icathos-panels` marker present. So it captures the app page only, never the desktop or another
window. Each run starts with a self-test showing that the guard refuses a blank page, another origin,
the preview without the app, and a non-headless browser, and writes no file for any of them.

Fonts: Space Grotesk and Inter are not bundled (no font files were approved, nothing is fetched at
run time), so the stacks fall back to Bahnschrift and Segoe UI on Windows.
