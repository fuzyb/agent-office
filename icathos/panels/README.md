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
  onSelectWorker: (id) => highlightUnit(id), // a panel picked a unit (a Task board card)
  reducedMotion: motion.reduced,
  onCommand: (command) => sendCommand(command), // resolves with the contract's CommandResult
});
const store = new ClientStore({ send, onChange: (state, status) => panels.update(state, status) });
// Stage 3, once fuzyb/agent-office#40 is on main: the track stream (messages) beside it
const tstore = new TrackStore({ send: sendTrack, onChange: (track, status) => panels.updateTrack(track, status) });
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
- **The Task board** (`../board/`) is mounted inside the overlay, hidden. The top bar's **Task board**
  tab opens it over the map and the HUD (`showBoard(true)`; the HUD behind it is hidden from the eye,
  the pointer and Tab), on the same snapshots. Back to map and Escape close it, and focus returns to the
  tab. A click on a card closes it and calls `onSelectWorker(ownerId)`; on the app page that is the
  map's own `icathos:select-request`, so the map highlights the unit and its `icathos:selection`
  answer reaches the unit card. Without `onSelectWorker` (the preview, which has no map) the panels
  select the unit themselves. Nothing changes on the Scene side.
- `updateTrack(track, status)` takes exactly what the track stream's `TrackStore.onChange` gives
  (Stage 3, fuzyb/agent-office#40). The chat bar's thread and the team channel read its messages.
  Without it (or with `null`), both say "not in the feed yet", never "no messages". Its own status
  gets the same never-live-during-a-gap guard as the v1 store; not live, the lines are dimmed and
  say "not live". Nothing from it shows before the first v1 snapshot.
- `media()` (option): every media reference the feed has (the track stream's `media`, typed by
  `icathos/api/track.ts`), until the panels read it from the track stream. Without it, the card says
  screenshots and recordings are "not in the feed yet".
- `onCommand(command)` sends the unit card's commands (`worker.send-home`) and resolves with the
  contract's `CommandResult`. Without it the panels have no command channel, and Send home says so.
  Every result, including a refusal such as `busy` or `not-available`, is said on screen.
- `talk` is where the chat bar's Send goes (see "Live Talk, Pause and Resume" below). By default it's the office's
  command route, in a browser and inside the desktop shell (which forwards that one route).
- `control` is where the unit card's Pause and Resume go, the same way as `talk`: the office's
  command route, in a browser and inside the desktop shell.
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
- **Stage 2 has three real states: working, needs you and done** (Sky, fuzyb/ai-operations-hq#26
  7320139175; `stage.ts`). A unit in any other state reads "State unavailable", and its own last message
  (which can describe that state) is left off its card, the card saying "Message hidden: its state isn't
  shown in Stage 2" instead. Districts count and order by those three only.
- **Stage 3 lifts that rule for `paused` only, on the unit card** (Pause and Resume, Sky's decision B,
  fuzyb/ai-operations-hq#26 7331868919). When the feed reports a worker `paused` (the live adapter does
  once a held worker is at rest, with the source `command`), its card reads **Paused**: the mockup's paused grey ring (`#7f86a3`, as on the map), a
  pause mark in the pill, the avatar and task bar dimmed, the note "Paused by the owner: it takes no new
  turn until it is resumed.", and its last message shown. **"Paused" comes from the feed only:** pressing
  Pause draws nothing (the status line says "Pause accepted for …"), and the card stays Paused after
  Resume's press until the feed reports otherwise. A paused worker isn't busy, so no district counts it or
  says "paused".
- **Fixture data says so on screen** (the `origin.label` note under the top bar) until Backend's
  read-only live feed lands.
- **Until Backend adds the feeds, the panels use the labels both Chiefs agreed** (`feed-labels.ts`):
  - **Approvals count and team channel:** "not in the feed yet". No derived counts are shown. The
    rundown's shipped count is "—" without the track stream.
  - **Approvals count and rundown:** "not in the feed yet". No derived counts are shown. The team
    channel and the chat thread say it when the track stream (or its `chat` or `team` feed) is absent.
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
  Update & restart (off without the live feed's update source, or when the office has no update service: a
  hand-run checkout), Assign (the office has no assign command), Send
  and the message box before there's a target, and Send home when there's no command channel. The media viewer's zoom buttons are disabled too, with their reason, when there's
  no screenshot file to zoom.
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
| Approvals count | the host's approvals stream (`approvals` option, icathos/api/approvals.ts): the number waiting, as the stream reports it ("4 waiting · 1 held" in its label); "not in the feed yet" when the office's feed has no approvals list, or when no stream is given (the button is then off) |
| The Stage 4 screens | the top bar opens them over the map, each only with the host's source: **Approvals** opens the Approvals tray (`approvals`), a **usage bar** opens the Ledger (`ledger`; the bars are buttons then, by click or Enter), the **Sites** tab opens Sites (`sites`, read only). Back to map or Escape closes them, and focus returns to where they opened from. The preview gives none, so it keeps "not in the feed yet" and display-only bars |
| Rundown | the contract's `composeRundown` on the v1 snapshot and the track stream, as is. Without the track stream (or its `shipped` feed), what shipped is "—" (never 0) and the briefing's own unknowns say why. The Morning / Evening switch picks the briefing; until it's pressed, the morning rundown shows before 3 PM in the owner's zone, the evening wrap-up after. The tiles count `shipped`, `inProgress`, `blocked` and `needsYou`. The detail lists what needs you, what's blocked and why, each task in progress with its progress bar ("No progress reported" for none, never 0%), what shipped (≈ for an approximate merge time), the usage left (a window with no fresh or stale reading is "unknown", never 100% left), and the briefing's `unknowns` as written. An empty list is said ("Nothing is blocked."). Before the first snapshot: no figures |
| Districts panel | "tasks done / total" per district (task completion); no milestone is claimed. Below it, **progress items done / planned**: `task.progress` summed over the district's tasks that report any, with how many do ("5 of 5 tasks report progress"). For live tasks, that progress is each worker's definition-of-done checklist (Sky's decision F: items ticked ÷ total). A district where no task reports progress has no items bar, never an empty 0% |
| Task progress | `task.progress`. When its label is `Definition of done` (the office's checklist), it reads "4 of 6 definition-of-done items ticked"; otherwise "3 of 5 steps done · Lighting"; none is "No progress reported", never 0% |
| Unit card media | the media references (`icathos/api/track.ts`) on the unit's current task or made by it, oldest first (the `media()` option): one tile each, with its title, role, kind and time. A same-origin `/api/icathos/media/<id>` file shows as a thumbnail; anything else (`null`, or any URL the contract's `isMediaUrl` refuses) reads "not served yet" and is never loaded. A tile opens the viewer. No source: "Screenshots and recordings are not in the feed yet"; none for this unit: "No screenshot or recording reported yet" |
| Media viewer | a dialog over the map: the file at Fit; zoom out, Fit, 100% and zoom in (buttons, `-`, `0`, `+`, Ctrl+wheel); previous and next through the unit's files; Close or Escape returns focus to the tile. Without a served screenshot the zoom buttons are disabled with their reason. Tab stays inside the dialog |
| Unit card | the selected worker: name, role and provider; its state (Working, Needs you, Done, Paused when the feed reports it, or "State unavailable"); a paused unit's note; its blocker; its linked task's title and `progress` ("No task linked", "Its task is not in the snapshot" and "No progress reported" are said as such, never 0%); `lastMessage`, with its age "unknown"; and "provider usage, shared by all Claude/Codex workers" |
| Team channel | the track stream's `messages` with `channel === 'team'`: time (owner's zone), from → to (coloured by the unit's provider when the v1 snapshot has it), text, and an attachment count; the newest 20, scrolled to the newest. "not in the feed yet" without the stream or its `team` feed; "No worker-to-worker messages yet." when the feed is on and empty |
| Chat thread | the owner's `chat` messages with the current target, both ways, oldest first (the contract's `threadWith` rule). "not in the feed yet" without the stream or its `chat` feed; "No messages with … yet." when empty |
| Chat targets | "Chief" is a worker whose role is chief (Claude first); the unit is the selection; the district is the one in view in the top bar (its id in title case). Send sends to the chosen one: the unit, the Chief, or every unit in the district |
| Chat status line | the office's answer to the last Send, in its own words: "Sending to …", "Sent to …", "Not sent. <each refusal>", "Not sent: <why>" (see "Live Talk, Pause and Resume") |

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

## The rundown: on the contract

The panels call the contract's own `composeRundown` (`icathos/api/rundown.ts`, fuzyb/agent-office#40, on
`main`). They pass the kind on show, the v1 snapshot, the owner's clock and time zone.
- **What shipped.** The panels pass the track stream they get through `updateTrack`. Without it (or with
  its `shipped` feed off), the shipped count is "—" (never 0), and the briefing's own unknowns say why
  ("What shipped: the Stage 3 feed is not available from this office.").
- **A time zone the runtime doesn't know** makes `composeRundown` throw; the panel then shows no
  briefing rather than a wrong one.
- **The panels compose nothing themselves.** `rundown-view.ts` only puts the result into words.
  `shim.test.ts` allows the one value import (`composeRundown`) beside the two usage helpers.
- **No mirror.** The temporary mirror (`rundown-shim.ts`), its copied fixture (`rundown-fixture.ts`)
  and the `rundown(kind)` stand-in option are deleted; `tests/panels/rundown-view.test.ts` checks
  they're gone.
## The track stream: on the contract

Backend's Stage 3 contract (`icathos/api/track.ts`, fuzyb/agent-office#40) is on `main`.
- The chat thread and the team channel read `ReadonlyTrackSnapshot`, `TrackMessage` and `Party` from it.
- The thread is the contract's own `threadWith`; `shim.test.ts` allows that value import (and
  `isMediaUrl`, below) beside the two usage helpers.
- The preview reads the backend's own track fixture (`createFixtureTrackBackend()`).
- The temporary mirror (`track-shim.ts`) and its copied fixture (`track-fixture.ts`) are deleted;
  `tests/panels/talk-view.test.ts` checks they're gone.

## Live Talk, Pause and Resume

The chat bar's Send is live in a browser (`talk-client.ts`, `chatbar.ts`). It sends the contract's
`talk.send` (`TrackCommand` in `icathos/api/track-protocol.ts`) to the office's command route,
`POST /api/icathos/command` (fuzyb/agent-office#49):
- **The request:** same origin, `credentials: 'same-origin'` (the page's existing session, nothing
  added), `content-type: application/json`, `x-icathos: 1`, and a body of exactly
  `{ type: 'talk.send', target, text }`. The target is `{ kind: 'worker', workerId }` for the unit or
  the Chief and `{ kind: 'district', districtId }` for the district.
- **Nothing shows as sent until the office says it was delivered.** While a send is out, the status line
  says "Sending to …" and a second Enter or click sends nothing more. Only a 200 answer with `ok: true`
  and someone in `delivered` counts as sent; then the box clears. Every other answer keeps the text in the
  box and says why, in the server's own words where it gives them:
  - refused per worker (`ok: true`, nobody delivered): busy (mid-turn, still starting, or a prompt open
    in its terminal), paused, not running, a shell: "Not sent. <the server's message>";
  - the whole command refused (`ok: false`, e.g. an unknown worker or district): "Not sent: <message>";
  - 429: "Not sent: Too many messages in the last minute; wait a minute and try again.";
  - any other HTTP status: "Not sent: The office refused the request (HTTP n: …)";
  - no answer, or one that can't be read: "Not sent: …", never a guess that it went.
- **A district** may be delivered to some units and refused by others; the status says who got it and
  who didn't, with each refusal's reason.
- **Inside the desktop shell** (its preload exposes `window.icathos`), the request is the same: the shell
  forwards exactly this route to its office, with its own session and the desktop proof
  (`icathos/shell/office.ts`, Sky fuzyb/ai-operations-hq#26 7340653569). When the shell has no office it
  answers itself, in the route's refusal shape: "Not sent: This desktop app isn't connected to an office
  (ICATHOS_OFFICE_URL isn't set), so nothing was sent."
- The preview has no office behind it, so a send there fails and says so. `tests/panels/talk-checks.ts`
  answers the route in the browser with the route's own answer shapes and checks every request;
  `tests/panels/talk-client.test.ts` covers the request and every answer in Node.
- **Pause and Resume** on the unit card are live in a browser too, through the same route and request
  headers: the body is exactly `{ type: 'worker.pause', workerId }` or `{ type: 'worker.resume', workerId }`
  (the contract's v1 commands; the office's pause is fuzyb/agent-office#47). One at a time: the status line
  says "Pausing …" / "Resuming …" while the office answers. Only `ok: true` is done:
  - Pause: "Pause accepted for Builder 2: it takes no new turn until you resume it. A turn already
    running isn't interrupted." (the office's pause holds new turns and never interrupts one);
  - Resume: "Resume accepted for Builder 2. Nothing is sent; it takes its next turn when someone talks to
    it." (resuming sends nothing);
  - refused, in the office's words: "Not paused: Builder 2 is already paused", "Not resumed: Builder 2 is
    not paused", a shell, an unknown worker; the rate limit and HTTP errors as for Talk.
  An accepted press is said as accepted, never as a state: the card reads **Paused** only once the feed
  reports the worker `paused` (see the Stage 3 rule above), and stays Paused after Resume's press until the
  feed reports otherwise. Both buttons stay available and the office says which applies, inside the
  desktop shell too. A refusal is said in the office's words at any status: the owner gate's 403
  (fuzyb/agent-office#63) reads "Not paused: Only the owner can pause or resume workers.", not "HTTP 403".

## Media references: on the contract

- The panels import `MediaRef`, `MediaKind` and `MediaRole` from `icathos/api/track.ts`, and load a
  file only when the contract's own `isMediaUrl` accepts its URL (`media-view.ts` `servedUrl`).
- The preview reads the backend's own track fixture (`createFixtureTrackBackend().trackSnapshot().media`).
- There's no mirror and no copied fixture; `tests/panels/media-view.test.ts` checks they're gone.
- The `media()` option stands in until the panels read `media` from the track stream they already take
  through `updateTrack`. Then it goes.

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
- **From `hud.ts`:** the mockup's "Task board" tab in the top bar. It opens the Task board (see "The mount point").

## Contract needs (raised through the Claude Chief to the Backend desk)

- **District names and milestones**: the snapshot has district ids only, so names are the id in
  title case, marked "not in the feed yet", and the districts panel can't show "stage 1 mockup · 80%"
  until a district model exists.
- **Approvals**: there is no approvals model (plain summary, review verdict, risk, media, head). The
  button says "not in the feed yet" until one exists.
- **Update & restart** (the one-click launcher's L7, `update/update.ts`): the button opens the Update screen only
  on the live feed, in the app the Icathos launcher opened, after its first staged release (the office's update
  service is in the feed). The screen shows the installed version, What's new, and where an update is; "Update when
  idle" (the default) and "Update now" each need the short SHA typed, and go to the office as `app.update`, which
  decides (owner only, desktop only). With the fixture feed or a preview the button stays disabled ("no update
  command"); in a hand-run checkout it stays disabled, saying exactly that.
- **The rundown**: composed from the feeds by the contract's `composeRundown`. Reading it aloud is an
  open question for Sky.
- **The team channel**: no worker-to-worker messages (from, to, text, time). The panel says "not in
  the feed yet" until they exist.
- **The rundown**: no Chief-written briefing (what shipped overnight, blockers in words, the time it was
  written). The panel says "not in the feed yet" until one exists.
- **The team channel and the chat thread**: in the track stream (`icathos/api/track.ts`). The app page shows them once the Scene desk feeds a `TrackStore` to
  `updateTrack`; until then they say "not in the feed yet".
- **Per-worker usage**: the unit card shows "provider usage, shared by all Claude/Codex workers".
- **A timestamp on the last message**: until there is one, its age is "unknown".
- **Talk** (to a unit or a district): live in a browser through fuzyb/agent-office#49's route (see
  "Live Talk, Pause and Resume"), and inside the desktop shell, which forwards that one route.
- **Media**: references are in the contract (`icathos/api/track.ts`). Serving the files at
  `/api/icathos/media/<id>` is Backend's later work; until then every reference reads "not served yet".
- **A paused state in the live feed**: in since fuzyb/agent-office#62. The live adapter reports a held
  worker at rest as `paused` (source `command`), and the card shows it. A held worker still mid-turn keeps
  its real state until the turn ends (the track stream's `pausing` list covers that), so the card shows
  Working until then.

## Commands (from the repository root)

```sh
npx tsc -p icathos/panels/tsconfig.json                      # typecheck (panels and their tests; board/ has its own tsconfig)
node --import tsx --test icathos/tests/panels/*.test.ts      # tests
npx vite build --config icathos/panels/vite.config.ts        # preview build to icathos/dist/panels-preview
npx vite --config icathos/panels/vite.config.ts              # preview dev server on 127.0.0.1:4805 (ICATHOS_PANELS_PORT)
node --import tsx icathos/tests/panels/shots.ts <out-dir> 4796  # screenshots, DOM and keyboard checks, recordings
node --import tsx icathos/tests/panels/app-board-shots.ts <out-dir> 4813  # the Task board over the real map (see ../board/README.md)
```

The screenshot run serves the build with `vite preview` on the given port and stops it afterwards. It
uses the system Chrome (`ICATHOS_CHROME` to point elsewhere), the fixture's fixed clock, and checks
what the top bar and side panels say (`side-checks.ts`), that nothing overlaps at 1366×768, the
chat threads for the Chief, the unit and the district, the team channel (with no track stream, a
not-live one, and a new message landing in view), live Talk (`talk-checks.ts`: the request, delivered,
each refusal, the rate limit, a district, one send at a time, the desktop shell; Pause and Resume: the
request, done, refused, the rate limit, one at a time, the desktop shell), Send home and its refusal,
the Tab order and focus ring,
focus surviving a data update, and reduced motion. The recording is encoded by Chrome's own
MediaRecorder from captured frames, so no ffmpeg or download is needed.

Every screenshot and recorded frame goes through the recorder guard (`tests/panels/capture-guard.ts`):
it refuses unless the page is this run's loopback preview, in a headless browser, with the panels'
`data-icathos-panels` marker present. So it captures the app page only, never the desktop or another
window. Each run starts with a self-test showing that the guard refuses a blank page, another origin,
the preview without the app, and a non-headless browser, and writes no file for any of them.

Fonts: Space Grotesk and Inter are not bundled (no font files were approved, nothing is fetched at
run time), so the stacks fall back to Bahnschrift and Segoe UI on Windows.
