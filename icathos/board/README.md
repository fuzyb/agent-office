# Icathos Task board

The Task board screen of the approved mockup (the Board screen): a header with the ICATHOS mark,
"Task board", district tabs, the selected district's task completion and Back to map, and five
columns (To do, In progress, In review, Ready to merge, Done). Each card is a task from the feed,
showing its owner unit, steps done out of planned (a progress bar), its PR and its checks. Clicking a
card highlights its owner unit on the map. It's plain TypeScript and DOM: no framework, no new package.

Owner: the Icathos Panels desk (`icathos/board/`, tests in `icathos/tests/panels/board*` and
`app-board-shots.ts`).

**On the contract, with no shim.** The board reads `icathos/api/` types only (`ReadonlySnapshot`,
`SyncStatus` and the model's names), and never redefines them; the preview reads the backend's own
fixture (`createFixtureBackend().snapshot()`). Apart from those, it imports nothing outside
`icathos/board/`, not even the panels (a test checks this). The panels mount it, so the Scene desk's
app page gets it without importing it.

## The mount point

The app page needs nothing new: the panels (`../panels/`) mount the board inside their overlay, hidden,
open it from the top bar's **Task board** tab, and close it with Back to map or Escape. A click on a
card closes it and asks the map to select the card's owner unit through the panels' `onSelectWorker`,
which on the app page is the map's own selection request (`icathos:select-request`); the map's answer
(`icathos:selection`) reaches the unit card as before. Stand-alone:

```ts
import { mountBoard } from '../board/index.js';

const board = mountBoard(host, {
  onBack: () => showMap(),                     // without it, Back to map is disabled with its reason
  onSelectWorker: (id) => highlightUnit(id),   // a click on a card; without it, cards aren't clickable
});
store = new ClientStore({ send, onChange: (state, status) => board.update(state, status) });
board.focus();                                 // move keyboard focus into it (its district tab)
```

- `mountBoard(host)` appends one `section.icb-board[data-icathos-board]` that covers its host
  (`position: absolute; inset: 0`). The host shows and hides it.
- `update(state, status)` takes exactly what `ClientStore.onChange` gives, and never writes to
  `state`.
- Every class is prefixed `icb-`, and `index.ts` imports the stylesheet.

## Rules the board keeps

- **Every number and state comes from the snapshot.** Columns are the tasks' real `column`s. A fact
  the feed lacks is said as such: "No owner", "Owner not in the snapshot", "No progress reported" (an
  empty, hatched bar, never 0%), "No PR yet", "Checks unknown". An empty column says "No tasks".
- **Progress bars:** each card's bar is `progress.done / progress.planned` (steps done out of planned).
  The header's bar is task completion for the tab, labelled **"tasks done / total"**, never "milestone
  progress": the feed has no milestones yet.
- **District tabs** come from the tasks' districts (most tasks first), then "All".
- **No worker state on the board,** so nothing can read "paused".
- **Clicking a card** (anywhere on it; its title is the button, stretched over the card, so it's one Tab
  stop) asks the host to highlight the owner unit. It sends no command. A card with no owner in the
  snapshot isn't clickable.
- **Moving cards and reprioritising** have no command in the API. Cards don't drag, and the board says
  "not in the feed yet".
- **Never "live" during a gap** (`sync.ts`): "live" only with a snapshot and exactly the store's
  `live`; anything else shows "Resyncing · not live" (or "Connecting… · not live"). That includes a
  snapshot that goes backwards within its epoch (a late reply). The last synced cards are dimmed.
- **Fixture data says so on screen** (the `origin.label` in the footer).
- **A command known to be unavailable is disabled, with its reason,** and can't be clicked (Back to
  map without a map).
- Data reaches the DOM through `textContent` only (a test bans `innerHTML`). Every button is reachable
  with Tab, with a visible focus ring, and focus survives data updates. Reduced motion turns the bar
  transitions off.

## Contract needs (through the Claude Chief to the Backend desk)

- **Commands to move, reprioritise and assign tasks** (the mockup's drag between columns).
- **Media on tasks** (the mockup's screenshot slots on cards): Stage 3's media references.
- **District names and milestones** (the tabs title-case the district ids; the header can't show
  "tasks done toward the milestone" until a milestone exists).

## Commands (from the repository root)

```sh
npx tsc -p icathos/board/tsconfig.json                         # typecheck (board and its tests)
node --import tsx --test icathos/tests/panels/board.test.ts    # unit tests
npx vite build --config icathos/board/vite.config.ts           # preview build to icathos/dist/board-preview
npx vite --config icathos/board/vite.config.ts                 # preview dev server on 127.0.0.1:4798 (ICATHOS_BOARD_PORT)
node --import tsx icathos/tests/panels/board-shots.ts <out> 4799  # screenshots, DOM and keyboard checks, recording
node --import tsx icathos/tests/panels/app-board-shots.ts <out> 4813  # on the real app page: tab, card click selects the unit on the map
```

`app-board-shots.ts` builds the Scene desk's app page (its own `scene/vite.config.ts`, unchanged) into
`icathos/dist/app-board-check` and checks the board over the real map: the tab opens it on the map's
own feed, a mouse click on a card closes it and the map selects the card's owner through
`icathos:select-request` (its `icathos:selection` event says source "request"), the unit card follows,
focus returns to the tab, and Escape and Back to map close it without changing the selection.

The screenshot run serves the build with `vite preview` on the given port and stops it afterwards. It
captures the page only, in headless Chrome, never the desktop or other windows. The recording is
encoded by Chrome's own MediaRecorder from page frames, with no ffmpeg or download.

**The recorder guard** (the owner's ask, HQ #26 7321946495; `tests/panels/capture-guard.ts`): every
screenshot and every recorded stretch is refused unless:
- the page's origin is exactly this run's loopback preview server;
- the browser is headless (a HeadlessChrome user agent and `navigator.webdriver`);
- the app's own marker (`[data-icathos-board]`; `[data-icathos-panels]` on the app page) is on the page.

A refused capture throws before any pixel is taken. Each run starts with a self-test showing that the
guard refuses a blank page, another origin carrying the marker, the preview without the app, and a
non-headless browser, and that it writes no file for any of them. `record.ts` is unchanged
(byte-identical to the panels PRs); the guard wraps it.
