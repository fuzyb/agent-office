# Auto-swap

Back to [Features](features.md).

A Claude session costs more and works worse the longer it gets: every turn sends the whole conversation again, and as the context window fills, Claude Code compacts it by itself and details are lost. Auto-swap replaces a worker whose session has grown long with a fresh one that takes over from its handoff.

**⚙️ Settings → Workers → *Auto-swap***: a switch and two limits. It's saved in `.agent-office/auto-swap.json`, it's off until an admin turns it on, and only admins can set it, because it has the office hire and send home by itself.

## When a worker is due

Its size is the tokens sent with its session's **latest turn** (input, cache read and cache creation), from the end of its own session log. It's never an all-time total. The log is read asynchronously, 4 MB from its end at most.

- **The Chief** at 250,000 tokens, **every other desk** at 200,000 (an admin can set 50,000 to 900,000), or at **80% of that session's own context window** when that's less. On a 200k window both are due at 160,000.
- **A coming compaction** makes it due at any size: Claude Code's `PreCompact` hook (`auto`), or a compaction in its log that no turn has followed yet. One from before the setting was last changed doesn't count.
- **A desk whose pull request merged** is due at any size once it's at rest. With *go home once merged* on, it goes home instead.

The window is the one Claude Code's hooks report. Until they have, a turn over 200k means 1M, and otherwise the model decides: 1M for the models Claude Code runs at 1M by default, 200k for the rest and for a model the office doesn't know, or when `CLAUDE_CODE_DISABLE_1M_CONTEXT` is set. Guessing low only swaps early.

**The Chief is the worker an admin named under *Wake an idle Chief*** ([Chief wake-up](chief-wake.md)), never one picked by its role. With nobody named there, no worker is treated as the Chief.

## What happens

1. The office asks the worker for a handoff. The Chief is asked only at rest. Another desk may be working: it finishes the step it's on, commits and pushes first.
2. Once its turn has ended with a handoff in its reply (below a line saying `HANDOFF`) and everything is pushed, a fresh worker is hired: same model, effort, account and role label, with the old one's standing brief and the handoff. It only reads, and replies `READY`.
3. The office moves the chief wake-up to a fresh Chief, or the open pull request to a fresh desk, sends the old worker home, and tells the fresh one to start.

The fresh one is named after the old one: *Mochi*, *Mochi 2*, *Mochi 3*.

## Safety

- Never in the middle of a turn, within two minutes of someone typing to it, or while it's paused, in a meeting or waiting on someone.
- Never with uncommitted changes or unpushed commits. It's asked once more, then kept. Its worktree goes the way it does for anyone sent home: kept if it holds work.
- One Chief swap at a time, and at most one an hour. One other desk at a time; a desk that was kept is left alone for an hour.
- Until the fresh one is ready, the old one stays at its desk. If that isn't within **10 minutes** of the hire, or anything else goes wrong, the fresh one goes home, the old one is told to carry on, and a notice says why. The last outcome also shows in ⚙️ Settings.
- It holds while the worker's plan usage is unknown or used up, and while nobody can be hired (the worker limit, the budget, no free desk). The fresh worker needs a place of its own beside the old one, so an office always at its worker limit never swaps.
- If the office stops in the middle of a swap, it undoes it when it's back, or finishes one whose wake-up had already moved.
- A worker with a running queue task or a review to give finishes that first. Shells, other agents than Claude Code, board agents and workers across repositories aren't swapped.

While both Chiefs are at their desks, the [owner inbox](owner-inbox.md) holds its notes, as it does whenever there isn't exactly one Chief, and delivers them after.

A worker without a worktree of its own works in the project's checkout. Nothing there is deleted, and the office doesn't check it for unpushed work, since it can't tell whose it is.

## The log

Every step is a line in `.agent-office/auto-swap-log.jsonl`: when, who, why, the size, the limit and the window, and why a worker was kept. Never what a worker wrote. A handoff passes to the next worker with keys, tokens and credential paths withheld.

## Where it is

- `src/server/auto-swap.ts`: the setting, the limits and the record on disk.
- `src/server/swap-runner.ts`: who is due, and a swap one step at a time.
- `src/server/swap-prompts.ts`: what the workers are told.
- `src/server/session-tail.ts`: the end of a session's log.
- `src/server/office/auto-swap.ts`: the runner over the building's floors, started with the office's other timers.
- `src/client/ui/settings-auto-swap.ts`: the rows in ⚙️ Settings. On the wire: `autoSwap.set` (admins) and `autoSwap`.
- `tests/swap-runner.test.ts`, `tests/auto-swap.test.ts`.
