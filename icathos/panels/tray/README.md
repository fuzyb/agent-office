# Icathos Approvals tray

The Approvals screen of the approved mockup: a header ("Approvals · …", Back to map), a list of waiting
items, and the selected item's card. The card shows a plain-language summary, the review verdict,
the checks and the risk, with Approve and merge, Ask for changes and Hold. Plain TypeScript and DOM;
no framework, no new package.

Owner: the Icathos Panels desk (`icathos/panels/tray/`, tests in `icathos/tests/panels/tray*`).

## UI only: nothing here merges or sends anything

- **Approvals aren't in the feed yet.** The API (#21 at `69b7fa2`) has no approvals model, so by
  default the tray says **"Approvals · not in the feed yet"** and lists nothing. It never shows a count
  derived from tasks (the label both Chiefs agreed).
- **The three buttons are natively disabled, with the reason shown:** "Approvals are not in the feed
  yet, and merging comes in Stage 4, so these buttons don't merge or send anything." There is no
  command, network or merge code here, and a test checks that.
- **Owner-only items** (payments, spending, packages, governance) say so on the card.
- **Unknowns are said plainly:** "No plain-language summary was written", "Not reviewed yet", "Review
  verdict unknown", "Checks unknown", "Risk unknown", "Head: unknown". The screenshot slots say
  screenshots are "not in the feed yet".
- **Not live is said plainly:** only exactly `live` drops the "Resyncing · not live" badge.
- Data reaches the DOM through `textContent` only. Every available control is reachable with Tab, with
  a visible focus ring, and focus survives updates.

## The input: a UI view model, not a contract

`cards.ts` defines `ApprovalCard`, the tray's input: kind, title, from, summary, verdict, checks,
risk, owner-only and head. It isn't an API type. When Backend adds approvals to the feed, the host maps
each one onto it (a contract request has been raised through the Claude Chief). Until then:

```ts
const tray = mountTray(host, { onBack });
tray.update({ cards: null, fixture: null }, status);      // the honest state: not in the feed yet
```

`fixture.ts` holds **three FIXTURE sample cards for the preview only** (`?fixture=approvals`),
labelled on screen as "FIXTURE: sample approvals, not from the feed". They point at #21's fixture
tasks, so the board and the tray tell the same sample story, but their summaries, verdicts and risk
are sample text, not reported by anything.

## Self-contained

The tray imports nothing outside `icathos/panels/tray/` (a test checks this). This PR shares only two
test helpers with the other panels PRs, both byte-identical: `tests/panels/record.ts` (with #24, #26
and #29) and `tests/panels/capture-guard.ts` (with #29). So it merges in any order.

## Commands (from the repository root)

```sh
npx tsc -p icathos/panels/tray/tsconfig.json                   # typecheck (tray and its tests)
node --import tsx --test icathos/tests/panels/tray.test.ts     # unit tests
npx vite build --config icathos/panels/tray/vite.config.ts     # preview build to icathos/dist/tray-preview
npx vite --config icathos/panels/tray/vite.config.ts           # preview on 127.0.0.1:4800 (ICATHOS_TRAY_PORT)
node --import tsx icathos/tests/panels/tray-shots.ts <out> 4801  # screenshots, DOM checks, recording
```

Every screenshot and recorded stretch goes through **the recorder guard** (`capture-guard.ts`, the
owner's ask, HQ #26 7321946495). It refuses unless the page is this run's loopback preview origin, in
a headless browser, with the tray's marker (`[data-icathos-tray]`) present. Each run starts with a
self-test that it refuses a blank page, another origin, the preview without the app and a non-headless
browser, writing no file for any of them.
