# Chief wake-up

Back to [Features](features.md).

A Chief does a round of work and stops. Before this, something outside the office had to start its next round: a person typing "continue", or a cron the Chief set up inside its own Claude Code session. That cron is session-only: Claude Code drops it after 7 days, and it dies with the process, which every office restart on Windows ends (the office runs every worker's terminal itself). When it lapses, the office goes quiet until someone notices.

The chief wake-up is the office's own: **⚙️ Settings → Workers → *Wake an idle Chief***. It's the same for everyone in the building, saved in `.agent-office/chief-wake.json`, and off until someone turns it on.

## What it does

Once a minute, on every floor, it looks at the floor's Chiefs: agents hired as **chief of staff** or **engineering chief**. It sends a Chief `Read issue #26 and continue` when all of these hold:

- The Chief is **at rest**: its turn ended (status *idle* or *done*). A Chief that is starting, working, waiting on someone, exited, offline, paused or at the meeting table is left alone.
- It has been at rest for **12 minutes**, with **nobody typing** in its terminal in that time. The wake lands 12 to 13 minutes after the Chief came to rest, and again every 12 to 13 minutes while it stays at rest. If someone types at the moment the prompt is pasted, the line is cleared instead of submitted.
- Its floor has **work open**: an open or draft pull request, a queue task not done, or another worker starting, working or waiting on someone.
- Its **plan usage** doesn't hold it: the same reading the owner inbox uses (`src/server/office/usage-held.ts`). Unknown or used-up usage holds it.

A toast on the floor says each time it woke a Chief. A prompt the terminal refuses (the Chief isn't running) isn't counted, and is tried again a whole wait later.

It doesn't use the owner inbox, which delivers only notes that start with `@chief`, to one floor, and only on the `fuzyb/agent-office` floor ([Owner inbox](owner-inbox.md)). The two can run together: the inbox brings the owner's notes, and the wake-up keeps the Chief going between them.

## A role picks who is woken, nothing more

A role is a label, and nothing in the office decides what a worker may do by it (`tests/worker-role-label.test.ts`). The wake-up reads a role only to choose who gets the prompt, the same kind of reviewed recipient selector as the owner inbox's. That test lists both lines exactly.

## Where it is

- `src/server/chief-wake.ts`: the setting, who counts as a Chief, the rule (`shouldWake`, `openWork`) and the ticking `ChiefWaker`.
- `src/server/office/chief-wake.ts`: the waker over the building's floors, started with the office's other timers (`office/timers.ts`).
- `src/client/ui/settings-chief-wake.ts`: the row in ⚙️ Settings; `chiefWake.set` and `chiefWake` on the wire.
- `tests/chief-wake.test.ts`.
