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
- `media()` (option, TEMPORARY): every media reference the feed has, a stand-in for the track stream's
  `media` (fuzyb/agent-office#40) until the panels read it. Without it, the card says screenshots and
  recordings are "not in the feed yet".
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
  team channel, the card saying "Message hidden: its state isn't shown in Stage 2" instead. **Pause and
  Resume** are approved for Stage 3 (Sky's decision B, fuzyb/ai-operations-hq#26 7331868919), and the
  unit card has both buttons. They stay disabled, sharing one reason ("Pause and Resume wait for the
  office's Pause, which Backend is building."), and no paused state is shown until the office's Pause
  lands.
- **Fixture data says so on screen** (the `origin.label` note under the top bar) until Backend's
  read-only live feed lands.
- **Until Backend adds the feeds, the panels use the labels both Chiefs agreed** (`feed-labels.ts`):
  - **Approvals count, team channel and rundown:** "not in the feed yet". No derived counts are shown.
  - **District bars:** "tasks done / total" (task completion), never "milestone progress".
  - **Usage, on the unit card and the top bar:** "provider usage, shared by all Claude/Codex workers",
    never "this worker's usage".
  - **District names:** the ids in title case; the top-bar tabs and the districts panel rows say their
    names and milestones are "not in the feed yet" (tooltips and accessible names).
  - **Last message:** its age is "unknown" (the feed has no timestamp yet). It's shown as the worker's
    words, never as raw log output.
- **A command known to be unavailable is disabled, with its reason, and can't be clicked.** It gets
  the native `disabled` attribute and its reason in the tooltip and a described-by note, and the side
  panels show that reason as text under the buttons. That covers Approvals (not in the feed yet),
  Update & restart (no command until Stage 4), the Task board tab (its screen comes next), Assign (comes with the Task board), Pause
  and Resume (until the office's Pause lands), District talk (not in the API), and Send / Send home
  when there's no command channel. The media viewer's zoom buttons are disabled too, with their
  reason, when there's no screenshot file to zoom.
  Nothing here merges anything (merging is Stage 4).
- Data reaches the DOM through `textContent` only (a test bans `innerHTML`).
- Keyboard: every available control is reachable with Tab, with a visible cyan focus ring, and data
  updates change text in place, so focus is never lost. Disabled commands are skipped.

## Where the numbers come from

| On screen | From |
| --- | --- |
| Usage bars, reset times | `snapshot.usage[]` session and weekly windows, by the `describeWindow` rule, in the reading's time zone |
| Today's share | `usage[].today` (`usedPctOfWeekly`, `throughObservedAt`, `partial`, `dayStart`), by the `describeToday` rule |
| Districts | the `district` ids on workers and tasks, most workers in a Stage 2 state first; names and milestones are "not in the feed yet" (tooltips and accessible names say so) |
| Approvals count | "not in the feed yet" (no count is derived) |
| Rundown | "not in the feed yet": the four tiles are empty ("—") |
| Districts panel | "tasks done / total" per district (task completion); no milestone is claimed. Below it, **progress items done / planned**: `task.progress` summed over the district's tasks that report any, with how many do ("5 of 5 tasks report progress"). For live tasks, that progress is each worker's definition-of-done checklist (Sky's decision F: items ticked ÷ total). A district where no task reports progress has no items bar, never an empty 0% |
| Task progress | `task.progress`. When its label is `Definition of done` (the office's checklist), it reads "4 of 6 definition-of-done items ticked"; otherwise "3 of 5 steps done · Lighting"; none is "No progress reported", never 0% |
| Unit card media | the media references on the unit's current task or made by it, oldest first (TEMPORARY `media()` option, see below): one tile each, with its title, role, kind and time. A same-origin `/api/icathos/media/<id>` file shows as a thumbnail; anything else (`null`, or any other URL) reads "not served yet" and is never loaded. A tile opens the viewer. No source: "Screenshots and recordings are not in the feed yet"; none for this unit: "No screenshot or recording reported yet" |
| Media viewer | a dialog over the map: the file at Fit; zoom out, Fit, 100% and zoom in (buttons, `-`, `0`, `+`, Ctrl+wheel); previous and next through the unit's files; Close or Escape returns focus to the tile. Without a served screenshot the zoom buttons are disabled with their reason. Tab stays inside the dialog |
| Unit card | the selected worker: name, role and provider; its state (Working, Needs you, Done, or "State unavailable"); its blocker; its linked task's title and `progress` ("No task linked", "Its task is not in the snapshot" and "No progress reported" are said as such, never 0%); `lastMessage`, with its age "unknown"; and "provider usage, shared by all Claude/Codex workers" |
| Team channel | "not in the feed yet" |
| Chat targets | "Chief" is a worker whose role is chief (Claude first); the unit is the selection; "District" is unavailable (no command) |

## The contract: icathos/api, on main

The panels consume `icathos/api/` and never redefine it. The Backend desk's contract (#21) is on
`main` (`4b91c2c`), and its `icathos/api/README.md` is the canonical spec. The temporary shim
(`contract.ts`) and the stand-in helpers (`api-usage.ts`) are deleted:
- **types** come from `api/model.js`, `api/events.js` (`ReadonlySnapshot`, what the store hands out),
  `api/own.js` (`DeepReadonly`), `api/client.js` (`SyncStatus`) and `api/protocol.js` (`Command`,
  `CommandResult`);
- **the usage bars call the API's own helpers**, `describeWindow` and `describeToday` from
  `api/usage.js`. `usage-view.ts` only turns their readouts into words. `describeToday` throws a
  `RangeError` on a time zone the runtime doesn't know, so the panels catch it and show today as
  **unknown**, with the reason, instead of breaking the top bar or the card. Reset times are written
  in the reading's time zone when the runtime knows it, else the owner's;
- **the preview and the tests read the backend's own fixture**: `fixture-snapshot.ts` is
  `createFixtureBackend().snapshot()` from `icathos/server/fixtures.ts`, the browser use that
  `api/README.md` shows. Nothing is copied or edited.

`tests/panels/shim.test.ts` holds this: no shim left, no panel type that redeclares an API name, and
nothing taken from the API but its types and its two display helpers. `tests/panels/api-usage.test.ts`
runs against the real helpers: no other panel decides freshness, resets or days, and an unknown time
zone reads unknown.

## Media references: a TEMPORARY mirror until fuzyb/agent-office#40 merges

Backend's Stage 3 contract, fuzyb/agent-office#40 (`c9478ef1f9832ca2bd247cd4e038d997cbd60cb4`, still
unapproved), carries media references in its track stream. Until it's on `main`:
- `media-shim.ts` declares **only the eight `MediaRef` fields the panels read**, all `readonly`, with
  fuzyb/agent-office#40's names and types (`MediaKind`, `MediaRole`, `MediaRef`). It has no logic and
  no values.
- `media-fixture.ts` holds the three references in fuzyb/agent-office#40's own fixture, generated by
  running its code. Every `url` is `null`, because the office serves no media files in Stage 3. Only
  the preview reads it.
- The TEMPORARY `media()` option stands in for `track.media`; the preview passes the fixture.
- `media-view.ts`'s `servedUrl` follows the contract's `MEDIA_URL` rule: only a same-origin
  `/api/icathos/media/<id>` path is ever loaded.

`tests/panels/media-view.test.ts` checks:
- the mirror's marker and head;
- that every field is `readonly` and read, and that there's no logic;
- that only the preview reads the fixture;
- the URL rule, against off-origin, protocol-relative, `..`, `data:` and `javascript:` values.

**When fuzyb/agent-office#40 merges:**
- delete both files;
- import from `icathos/api/track.js`;
- read `track.media`, with `isMediaUrl` in place of `servedUrl`.

The "no panel redeclares an API name" test in `shim.test.ts` fails as soon as those names are on
`main`.

## What came from the Scene desk's HUD branch (reference only)

The Scene desk built an earlier HUD on `icathos/scene-hud` (`bd4c00b`, unapproved, stacked on Scene's
PRs, so never used as a base) and handed it to Panels as a reference. Its `card.ts` and `usage.ts` were
written against Scene's earlier provisional feed: per-worker usage, log lines, message ages, a derived
rundown and Approvals count, and "· paused" districts. The current rules forbid all of these, and the
panels already cover the same ground under those rules, so no file was copied. Two ideas were taken,
adapted:
- **From `hud.css`:** the `max-height: 800px` and `max-width: 1400px` breakpoints. Here they tighten
  the glass panels and the top bar, so 1366×768 stays on one row with nothing overlapping (a browser
  check guards it).
- **From `hud.ts`:** the mockup's "Task board" tab in the top bar. Here it's disabled, with its
  reason, until the board screen exists.

## Contract needs (raised through the Claude Chief to the Backend desk)

- **District names and milestones**: the snapshot has district ids only, so names are the id in
  title case, marked "not in the feed yet", and the districts panel can't show "stage 1 mockup · 80%"
  until a district model exists.
- **Approvals**: there is no approvals model (plain summary, review verdict, risk, media, head). The
  button says "not in the feed yet" until one exists.
- **Update & restart**: no command (Stage 4, owner-gated).
- **The rundown**: no Chief-written briefing (what shipped overnight, blockers in words, the time it was
  written). The panel says "not in the feed yet" until one exists.
- **The team channel**: no worker-to-worker messages (from, to, text, time). The panel says "not in
  the feed yet" until they exist.
- **Per-worker usage**: the unit card shows "provider usage, shared by all Claude/Codex workers".
- **A timestamp on the last message**: until there is one, its age is "unknown".
- **District talk**: no command to message a whole district.
- **Media**: references are in fuzyb/agent-office#40 (mirrored until it merges). Serving the files at
  `/api/icathos/media/<id>` is Backend's later work; until then every reference reads "not served yet".
- **Pause and Resume**: the office side is Backend's Stage 3 work. The buttons go live, and a paused
  state shows, once it lands.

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
what the top bar and side panels say (`side-checks.ts`), that nothing overlaps at 1366×768, the
chat and Send home commands and their refusals, Pause doing nothing, the Tab order and focus ring,
focus surviving a data update, and reduced motion. The recording is encoded by Chrome's own
MediaRecorder from captured frames, so no ffmpeg or download is needed.

Every screenshot and recorded frame goes through the recorder guard (`tests/panels/capture-guard.ts`):
it refuses unless the page is this run's loopback preview, in a headless browser, with the panels'
`data-icathos-panels` marker present. So it captures the app page only, never the desktop or another
window. Each run starts with a self-test showing that the guard refuses a blank page, another origin,
the preview without the app, and a non-headless browser, and writes no file for any of them.

Fonts: Space Grotesk and Inter are not bundled (no font files were approved, nothing is fetched at
run time), so the stacks fall back to Bahnschrift and Segoe UI on Windows.
