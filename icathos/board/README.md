# Icathos renderer: the HUD (board)

The panels over the map, laid out as in the approved command-map mockup, in clean glass panels:

| File | What it is |
| --- | --- |
| `hud.ts`, `hud.css` | The top bar (wordmark, districts, Claude and Codex usage, Approvals, Update & restart), the morning rundown and districts, the click-a-unit card, the chat bar and team channel. |
| `usage.ts` | What a usage bar says (pure, tested). |
| `card.ts` | What the unit card says, and which of its buttons can be used (pure, tested). |
| `dom.ts` | A tiny element builder; feed text always goes in as text, never as HTML. |

## Rules

- **Everything shown comes from the feed.** The rundown's "in progress" is the number of units working; "need you" is the Approvals count.
- **Usage:**
  - Claude and Codex each get a session bar and a weekly bar, with the reset time, plus today's share of the weekly limit. That share is **display only** (the owner's decision, HQ #26 7319317797).
  - **Readings follow the Backend contract's rules** (`describeWindow` and `describeToday` in `icathos/api/usage.ts`, PR #21). This module will call them directly once #21 lands:
    - **fresh** shows the number;
    - **stale** (older than its own limit) shows the number greyed, with its age;
    - **reset** (the window reset since the reading) shows "—", with the reason;
    - **unknown** (never reported) shows "—", with the reason. Never a guessed number, and never 0%.
  - Codex usage stays unknown until an approved reader exists.
  - 80% and over warns, in gold.
- **The unit card:**
  - it shows the task, progress as **steps done out of planned**, the last message, the latest log lines and the unit's usage;
  - Talk, Assign, Pause and Send home stay **disabled, with the reason shown**, until the backend's command contract (`icathos/api`) lands. Only then can `CommandAvailability` enable them.
- **What isn't built yet** (chat, the task board, the Approvals tray, Update & restart) is shown disabled, saying which stage it arrives in.
