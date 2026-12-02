# Icathos Ledger panel (Stage 4, S4-L3 part 2: read-only)

What each finished worker turn used, from the office's per-turn records (S4-L1) through the Ledger API
(S4-L3 part 1, `icathos/api/usage.ts`), in three tabs:
- **Today:** since midnight in the owner's zone;
- **Session:** the current 5-hour window, from its reported reset time;
- **Weekly:** the current weekly window, by district and then by task.

Each tab has one card per provider, Claude and then Codex. A card shows:
- the window;
- the plan figure: today's share of the weekly limit, or the window's own %;
- the totals: turns, tokens in and out, and cost;
- the per-task rows.

The layout follows the Approvals screen: a header with Back to map, then the tabs and the cards. It is plain
TypeScript and DOM, with no framework and no new package.

**Owner:** the Panels desk (`icathos/panels/ledger/`, tests in `icathos/tests/panels/ledger*`). This first version
was built as a one-off by the Backend desk, on the Ledger API it owns.

## How the app uses it

```ts
const panel = mountLedger(host, { onBack, onPeriod: (p) => ask(p), names });
// `ask(p)` sends `ledger-get {id, ledgerVersion: 1, period: p}`; on the answer:
panel.update(p, { kind: 'view', view });                        // `ledger-view`
panel.update(p, { kind: 'unavailable', reason: answer.message }); // `ledger-error`, or no answer
```

- **`onPeriod`** fires for the opening period and whenever the owner opens a tab. Until the answer comes, the tab
  says "Asking the office…".
- **`names`** (task titles, unit names, district names) come from the host's v1 snapshot. Without them, the ids
  are shown, never a made-up title.

## Unknown stays unknown (L-3)

- **"≥ N"** marks a total that leaves out unmeasured turns. The card says how many were left out.
- **"—"** means nothing was measured. The tooltip says why.
- **Codex cost** is "not reported". Claude cost is an API-equivalent **estimate** ("est."), not the plan's price.
- **A window with no reset time,** or one that has already reset, is an unknown window. It has no rows, only its
  reason. The window's % is still shown when it's known.
- **Records that start after the window began** add a note that every total is a lower bound.
- **No records in the feed** says so ("Per-turn records are not in the feed yet."). The office not answering is
  said plainly, with no number at all.
- **A known window with no turns** is a measured nothing (0), and says so.

**Turns without a task (L-2)** have their own row. So do turns whose task the office couldn't tell, which are never
shown as "no task". Plan percentages are per account and sampled: they sit beside the rows and are never split per
task (Decision 12).

## Read-only

- **Nothing here sends a command** or reads anything itself. `onPeriod` only tells the host which period to ask
  for.
- **From the API, the panel takes types only.** The preview asks the Backend's FIXTURE ledger source through the
  real `ledger-get` → `ledger-view` handler.
- **Text reaches the DOM through `textContent` only.**
- **The tabs are a real tablist:** arrow keys switch them, one tab stop, with a visible focus ring. Back to map is
  natively disabled, with its reason, when there is no map (the preview).

## Preview and shots

```
npx vite build --config icathos/panels/ledger/vite.config.ts
node --import tsx icathos/tests/panels/ledger-shots.ts <out-dir> [port]
```

**Preview URL options:**
- `?period=session` and `?period=weekly`;
- `?records=late`, `?feed=off`, `?state=unavailable` and `?state=loading`;
- `?motion=reduced`.

**The shots:** 10 screenshots, the DOM checks with the exact FIXTURE figures, a keyboard check and a page-only
recording. All captures go through the recorder guard (`capture-guard.ts`).
