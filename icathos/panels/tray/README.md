# Icathos Approvals tray

The Approvals screen of the approved mockup: a header ("Approvals · 4 waiting · 1 held", Waiting and
Record views, Back to map), a list of waiting items, and the selected item's card. The card shows a
plain-language summary, the review verdict, the checks, the risk, any owner-only reasons and any hold,
with Approve and merge, Ask for changes and Hold (or Release hold). Plain TypeScript and DOM; no
framework, no new package.

Owner: the Icathos Panels lane (`icathos/panels/tray/`, tests in `icathos/tests/panels/tray*`).

## Live, on the approvals contract (S4-M7)

- **Cards come from real `Approval` events**: the tray's input is the merged contract,
  `ReadonlyApprovalsSnapshot` from `icathos/api/approvals.ts` (API v2). The host passes it in with
  `update(snapshot, status)`. `null` means approvals aren't in the feed yet, and the tray says so; a
  snapshot with nothing waiting says "Nothing is waiting for you". It never invents a count.
- **The buttons use the contract's own rules**: a button is enabled only when
  `checkApprovalCommand` (`icathos/api/approvals-protocol.ts`) would pass it. Otherwise it is natively
  disabled and the reason is shown in the office's words ("It is on hold. Release the hold first.",
  "Its required checks are not passing (pending)."). Decision and spend cards are read only in Stage 4.
- **The confirmation sheet**: Approve and merge opens a dialog with the repository, the PR, the title,
  the exact head and the method (squash only). Its button stays disabled until the PR number is typed
  (`101`), and, for an owner-only change, the owner's exact line as well. Escape closes it and returns
  focus to the button that opened it.
- **Refusals are shown, never hidden**: every answer is shown on the card in the office's own words.
  Nothing reads as done unless the office answers `ok: true`.
- **The Record view** lists every request this window made: time, action, card, answer and the office's
  words, with "(not sent)" for one refused here before sending. It's this window's record only; the
  office's own audit record comes with the merge (S4-M3).
- Data reaches the DOM through `textContent` only. Every available control is reachable with Tab, with
  a visible focus ring.

## Sending: `approval.*` to the existing route

`client.ts` sends the contract's `approval.merge`, `approval.ask-changes`, `approval.hold` and
`approval.release` to the office's existing command route (`POST /api/icathos/command`, same origin,
`x-icathos: 1`) through the `fetch` the host passes in. It never throws, and it reads every answer:

| The office answers | The tray shows |
| --- | --- |
| HTTP 400 (the route on `main` today: approval commands aren't allowed) | "The office doesn't take this yet", with its words |
| `not-available` (the owner route of S4-M4: checked, but not built until S4-M3 or S4-M5) | "Not built yet", with its words: "Nothing was merged." |
| `desktop-only` (a merge from a browser) | "Desktop app only" |
| `not-owner` (a shared-password guest) | "Owner only" |
| `confirm-mismatch`, `head-moved`, `held` and the other contract codes | the contract's title and the office's words |
| HTTP 429, a network failure, an answer it can't read | "Too many requests", "Couldn't reach the office", "The answer couldn't be read" |

The rules are checked here first, so a request the office would refuse anyway isn't sent; the Record
view marks it "(not sent)".

**In the desktop app, the same route.** The shell forwards exactly `POST /api/icathos/command` to its office,
with its own session and this office run's desktop proof (`icathos/shell/office.ts`, Sky
fuzyb/ai-operations-hq#26 7340781547), so `approvalChannel(fetch)` is the one channel in a browser and in
the app. The office decides, and the tray says it in the office's words: a merge is desktop only (the
proof is how the office knows), owner only, and needs the typed number; today a checked and confirmed
command is answered "not built yet".

```ts
const tray = mountTray(host, { onBack, channel: approvalChannel(fetch.bind(window)) });
tray.update(approvalsSnapshot, status);   // null until approvals are in the feed
```

## The preview (FIXTURE, labelled on screen)

The preview shows the API's FIXTURE approvals (`icathos/server/fixtures.ts`), and **the office's answers
are simulated** there by a fixture `fetch`, in the route's own words, with a foot line saying so. The
texts copy the route on `main` and the owner route of fuzyb/agent-office#63 (S4-M4, not merged yet).
Nothing reaches an office.

| Query | Shows |
| --- | --- |
| (default) | a browser, as the owner: a merge is refused as desktop only; Hold and the rest "not built yet" |
| `?route=main` | the office as on `main`: it doesn't take approval commands (HTTP 400) |
| `?account=guest` | a shared-password guest: owner only |
| `?shell=1` | the desktop app (the same as `?shell=proof`: its shell sends the desktop proof) |
| `?shell=proof` | the desktop app with the proof: a merge is checked and confirmed, "not built yet" |
| `?feed=off`, `?feed=empty` | not in the feed yet; in the feed with nothing waiting |
| `?select=<id>`, `?status=resyncing`, `?motion=reduced` | another card; not live; transitions off |

## Boundary

The tray imports only `icathos/panels/tray/` and the API (`icathos/api/*`); the preview may also import
`icathos/server/fixtures.ts`. A test checks this, and that there is no direct `fetch(`, XMLHttpRequest,
WebSocket, `child_process`, `eval(`, `innerHTML` or merge command anywhere in the tray. The shared test
helpers `tests/panels/record.ts` and `tests/panels/capture-guard.ts` are unchanged.

## Commands (from the repository root)

```sh
npx tsc -p icathos/panels/tray/tsconfig.json                   # typecheck (tray and its tests)
node --import tsx --test icathos/tests/panels/tray.test.ts     # unit tests
npx vite build --config icathos/panels/tray/vite.config.ts     # preview build to icathos/dist/tray-preview
npx vite --config icathos/panels/tray/vite.config.ts           # preview on 127.0.0.1:4800 (ICATHOS_TRAY_PORT)
node --import tsx icathos/tests/panels/tray-shots.ts <out> 4801  # screenshots, DOM checks, recording
```

Every screenshot and recorded stretch goes through **the recorder guard** (`capture-guard.ts`, the
owner's ask, fuzyb/ai-operations-hq#26 7321946495). It refuses unless the page is this run's loopback
preview origin, in a headless browser, with the tray's marker (`[data-icathos-tray]`) present. Each run
starts with a self-test that it refuses a blank page, another origin, the preview without the app and a
non-headless browser, writing no file for any of them.
