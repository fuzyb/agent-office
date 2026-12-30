# Auto-swap

Back to [Features](features.md).

A Claude session costs more and works worse the longer it gets: every turn sends the whole conversation again, and as the context window fills, Claude Code compacts it by itself and details are lost. Auto-swap replaces a worker whose session has grown long with a fresh one that takes over from its handoff.

**⚙️ Settings → Workers → *Auto-swap***: a switch and two limits. It's saved in `.agent-office/auto-swap.json`, it's off until an admin turns it on, and only admins can set it, because it has the office hire and send home by itself.

### Turning it on

1. Update the office to a version that has it. In Icathos: top bar → **Update & restart** → type the short SHA it shows → **Update when idle**. An office run from a terminal: run the install line again and restart it.
2. Open the office in a browser, signed in as an admin, on the Chief's floor.
3. **⚙️ Settings → Workers → *Wake an idle Chief***: pick the Chief.
4. **⚙️ Settings → Workers → *Auto-swap***: **On**. The limits can stay as they are.

Without step 3, only the other desks are looked after. **Off** in step 4 stops all of it.

## When a worker is due

Its size is the tokens sent with its session's **latest turn** (input, cache read and cache creation), from the end of its own session log. It's never an all-time total. The log is read asynchronously, 4 MB from its end at most.

- **The Chief** at 250,000 tokens, **every other desk** at 200,000 (an admin can set 100,000 to 900,000), or at **80% of that session's own context window** when that's less. On a 200k window both are due at 160,000.
- **A coming compaction** makes it due at any size: Claude Code's `PreCompact` hook (`auto`), or a compaction in its log that no turn has followed yet. One from before the setting was last changed doesn't count.
- **A desk whose pull request merged** is due at any size once it's at rest. With *go home once merged* on, it goes home instead.

The window is the one Claude Code's hooks report. Until they have, a turn over 200k means 1M, and otherwise the model decides: 1M for the models Claude Code runs at 1M by default, 200k for the rest and for a model the office doesn't know, or when `CLAUDE_CODE_DISABLE_1M_CONTEXT` is set. Guessing low only swaps early.

**The Chief is the worker an admin named under *Wake an idle Chief*** ([Chief wake-up](chief-wake.md)), never one picked by its role. With nobody named there, no worker is treated as the Chief.

## What happens

1. The office asks the worker for a handoff. The Chief is asked only at rest. Another desk may be working: it finishes the step it's on, commits and pushes first.
2. Once its turn has ended with a handoff in its reply (below a line saying `HANDOFF`) and everything is pushed, a fresh worker is hired: same model, effort, account and role label, with the old one's standing brief and the handoff. It only reads, and replies `READY`.
3. The office moves the chief wake-up to a fresh Chief, or the open pull request to a fresh desk, sends the old worker home, and tells the fresh one to start.

The fresh one is named after the old one: *Mochi*, *Mochi 2*, *Mochi 3*.

## A Chief that has stopped

A Chief whose process has ended can't be woken, asked or swapped. With auto-swap on, the office looks after that too, for the worker named under *Wake an idle Chief* and nobody else, while its floor has work open.

1. Once it has been down for 2 minutes, the office **resumes** it, as **R** at its desk does, with the wake-up prompt. It counts as back once it has taken a turn.
2. If the resume fails, if it hasn't taken a turn within **5 minutes** (it sits at a login, say), or if its conversation couldn't be resumed and it came up empty, the office **replaces** it: a fresh one on the same model, with its brief and its last handoff (else its last reply, and the handoff it was itself hired with). Once that one says `READY`, the wake-up moves to it, and only then does the old one go home. Uncommitted or unpushed work stays where it is, and the new Chief is told where. A Chief that keeps stopping though every resume works is replaced the third time.
3. Only when **both** fail, or for an hour neither may be tried (plan usage unknown or used up), is there a notice: on the floor, in ⚙️ Settings, and in the team's Slack or Discord channel if one is set. A recovery that worked is only in the log.

**Up means able to work.** A Chief stuck at a login or trust screen, or still starting after 5 minutes, counts as down whoever started it, the office itself after a restart included, unless someone is typing there. One that somebody starts at its desk is well again as soon as it's past that: the office drops what it had planned, and if it had given up, it starts counting afresh.

**One a person stopped is left alone.** The office has no stop button, so it goes by two signs: the Chief quit cleanly (exit code 0), or a person was typing to it in the 2 minutes before it stopped. With either one it stays down until somebody presses **R**; a paused Chief, or one sent home, isn't touched either. Another worker's message doesn't count as typing.

- **Both signs:** a person's doing. It's only in the log.
- **Only one:** it may be wrong, so the owner gets one notice that the Chief is down and was left that way, if work is open.

This holds whatever the exit codes mean. Checked with Claude Code 2.1.355 on Windows: `/exit`, Ctrl+C twice and Ctrl+D twice end with 0, a killed process with 1. On macOS and Linux a process killed by a signal counts as killed (128 and the signal), not as a clean exit. Other versions, and a crash inside Claude Code, weren't tried. If a crash ever ended with 0, the Chief would stay down, but you'd hear of it. If an `/exit` ever ended with another code, more than 2 minutes after the typing, the Chief would be started again.

A stop isn't remembered across an office restart: the office starts everyone again then, as it always has.

**Tries are bounded:** at most 5, with 5, 15, 30 and 60 minutes between them, counted across restarts and passed on to a replacement. Then the office stops, and says so. They start over once the Chief has been up for an hour, another is named, or an admin changes auto-swap's setting (off and on, say).

**The hourly limit.** One Chief swap an hour keeps the office from replacing a Chief that works over and over. A stopped Chief does no work, so waiting out that hour would only cost time: its replacement doesn't wait for the last ordinary swap. It has an hour of its own instead: at most one replacement of a stopped Chief is hired an hour, and the next ordinary swap waits an hour from it too. A resume hires nobody and isn't counted. A replacement cut short by an office restart isn't either.

There is only ever one Chief to wake, because the setting names one worker. If the old one runs again before its replacement is ready, it stays the Chief and the replacement goes home. Nothing is started while the office is closing. The worker limit, the budget and used-up usage hold here as they do for a swap. Like a swap, it's for Claude Code workers at a desk of their own.

## Safety

- Never in the middle of a turn, within two minutes of someone typing to it, while someone has its terminal open and has typed there (or opened it) in the last 30 minutes, or while it's paused, in a meeting or waiting on someone.
- Never with uncommitted changes or unpushed commits, commits left behind on a detached HEAD and other worktrees inside its own included. It's asked once more, then kept.
- **Work on no remote is never deleted.** The worker is stopped first, with what it left running as far as the office can tell. Then its worktree is looked at again, and the remote is asked if it still has the commits. The delete itself isn't forced: git refuses it when a file has turned up since, and the branch only goes at the very commit that was checked. If anything is there, a check fails (git, the remote or the list of running programs gives no answer), or something still runs, the folder and branch stay, and the floor is told. (A commit made in the moment git is removing the folder keeps its branch, but not the folder. On a detached HEAD there's no branch to keep it: it takes a program that outlived the stop and commits in that very second.) This goes for everyone the office sends home by itself, *go home once merged* included. A repository with submodules always keeps the folder, since git won't remove one unforced.
- **What git doesn't report, it can't protect:** ignored files (`.env`, build folders), a separate clone inside an ignored folder, and edits to files marked `--skip-worktree` or `--assume-unchanged` go with the worktree, as for anyone sent home. On Windows the office can't see every program left running in the folder: not one from a worker that had already stopped, nor one whose own parent program has ended. What it has written by then still keeps the folder. A second office that a worker started from its terminal is stopped with it.
- One Chief swap at a time, and at most one an hour (for a stopped Chief, see above). One other desk at a time; a desk that was kept, or that has just taken over, is left alone for an hour. After 3 replacements in a row that didn't work out, a worker is left alone until an admin changes auto-swap's setting. One of those is a fresh worker that is past the limit before it has started: then the limit is too low.
- Until the fresh one is ready, the old one stays at its desk. If that isn't within **10 minutes** of the hire, or anything else goes wrong, the fresh one goes home, the old one is told to carry on, and a notice says why. The last outcome also shows in ⚙️ Settings.
- It holds while the worker's plan usage is unknown or used up (the office reads it with no page open while auto-swap is on: see [Chief wake-up](chief-wake.md#when)), and while nobody can be hired (the worker limit, the budget, no free desk). The fresh worker needs a place of its own beside the old one, so an office always at its worker limit never swaps.
- If the office stops in the middle of a swap, it undoes it when it's back, or finishes one whose wake-up had already moved.
- If someone sends the old one home half-way, or an admin names the fresh Chief under *Wake an idle Chief*, the fresh one has the job and the swap is finished, not undone. The worker the wake-up is on is never sent home.
- A worker with a running queue task or a review to give finishes that first. Shells, other agents than Claude Code, board agents and workers across repositories aren't swapped.

While both Chiefs are at their desks, the [owner inbox](owner-inbox.md) holds its notes, as it does whenever there isn't exactly one Chief, and delivers them after.

A worker without a worktree of its own works in the project's checkout. Nothing there is deleted, and the office doesn't check it for unpushed work, since it can't tell whose it is.

## The log

Every step is a line in `.agent-office/auto-swap-log.jsonl`: when, who, why, the size, the limit and the window, and why a worker was kept. Never what a worker wrote. A handoff passes to the next worker with what looks like a key, a token, a password or a credential path withheld. That goes by their shape, so it can miss one: the workers are told never to put one in.

## Where it is

- `src/server/auto-swap.ts`: the setting, the limits and the record on disk.
- `src/server/swap-runner.ts`: who is due, and a swap one step at a time.
- `src/server/chief-rescue.ts`: a Chief that has stopped: when it's resumed, replaced or given up on.
- `src/server/swap-prompts.ts`: what the workers are told.
- `src/server/stop-worker.ts` and `src/server/worktree-delete.ts`: stopping whoever goes home, and the delete that refuses by itself.
- `src/server/session-tail.ts`: the end of a session's log.
- `src/server/office/auto-swap.ts`: the runner over the building's floors, started with the office's other timers.
- `src/client/ui/settings-auto-swap.ts`: the rows in ⚙️ Settings. On the wire: `autoSwap.set` (admins) and `autoSwap`.
- `tests/swap-runner.test.ts`, `tests/chief-rescue.test.ts`, `tests/auto-swap.test.ts`, `tests/worktree-delete.test.ts`.
