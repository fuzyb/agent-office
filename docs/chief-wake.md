# Chief wake-up

Back to [Features](features.md).

A Chief does a round of work and stops. Before this, something outside the office had to start its next round: a person typing "continue", or a cron the Chief set up inside its own Claude Code session. That cron is session-only: Claude Code drops it after 7 days, and it dies with the process, which every office restart on Windows ends (the office runs every worker's terminal itself). When it lapses, the office goes quiet until someone notices.

The chief wake-up is the office's own: **⚙️ Settings → Workers → *Wake an idle Chief***. An admin picks **one worker** on the floor they're on, or **Off**. It's saved in `.agent-office/chief-wake.json` (the floor, the worker id and its name), and it's off, with nobody named, until an admin turns it on. It's admins only because it has the office start paid turns by itself.

## Who is woken

Only the worker named there, on its own floor. Nobody is chosen by role, and nobody else on any floor is ever sent the prompt: the prompt, `Read issue #26 and continue`, only means something to the worker whose own instructions say what issue #26 is. This keeps to Decision 21 ([Owner inbox](owner-inbox.md)): the owner's messages go to one Chief, and a role is a label, never a reason to receive them (`tests/worker-role-label.test.ts` is unchanged).

If that worker is sent home, or its floor closes, nothing is woken until an admin names another.

## When

Once a minute the office looks at the named Chief. It sends the prompt when all of these hold:

- The Chief is **at rest**: its turn ended (status *idle* or *done*). A Chief that is starting, working, waiting on someone, exited, offline, paused or at the meeting table is left alone. (With [Auto-swap](auto-swap.md) on, one that stopped is started again.)
- It has been at rest for **12 minutes**, with **nobody typing** in its terminal in that time. The wake lands 12 to 13 minutes after the Chief came to rest. At the Enter, the paste is cleared instead of submitted if someone typed, the Chief is no longer at rest, or the switch changed.
- **Its own floor** has **work open**: an open or draft pull request, a queue task not done, or another worker starting, working or waiting on someone. Open work on any other floor doesn't count.
- Its **plan usage** doesn't hold it: the same reading the owner inbox uses (`src/server/office/usage-held.ts`). Unknown or used-up usage holds it.

**After an office start** the first wake comes sooner: **2 to 3 minutes** after the Chief comes to rest, because the restart may have cut its round short. Everything else above still has to hold, and it's sent once, to the Chief that was named when the office started; then the 12 minutes apply. Once a person has typed to the Chief since the start, there's no early wake: they get the usual 12 minutes. An office that starts again within 10 minutes of sending it, after a crash say, doesn't send it again: when it was last sent is kept in `.agent-office/chief-wake-start.json`. Turning the wake-up on, or naming another Chief, in a running office isn't a start.

**Nobody has to have the office open.** While the wake-up or [Auto-swap](auto-swap.md) is on, the office itself reads the plan usage of the accounts its workers run on, from its own start, about every two minutes: the office's own Claude sign-in, each account's own, and the office's Codex plan if a worker runs on it. A plan read as used up is read again until it has reset. With no network when the office starts, usage is known within about two minutes of the network coming back. It's the same reading as the ⏳ **Claude limits** meter, it costs nothing, and an account's numbers still show only to that account. With both off, nothing is read unless someone has the office open.

**Back-off.** A wake after which the Chief did less than 2 minutes of work found nothing to do, so the next wait doubles: 12, 24, 48, then 60 minutes at most. A wake that leads to real work, or anyone typing to the Chief, puts the wait back to 12 minutes.

A toast on the Chief's floor says each time it was sent the prompt. A prompt the terminal refuses (the Chief isn't running) isn't counted, and is tried again a whole wait later. A tick that fails is logged and skipped; it never takes the office down.

It doesn't use the owner inbox, which delivers only notes that start with `@chief`. The two can run together: the inbox brings the owner's notes, and the wake-up keeps the Chief going between them.

## Where it is

- `src/server/chief-wake.ts`: the setting (`ChiefWake`), the rule (`shouldWake`, `openWork`) and the ticking `ChiefWaker`.
- `src/server/office/chief-wake.ts`: the waker over the building's floors, started with the office's other timers (`office/timers.ts`).
- `src/server/office/usage-reads.ts`: whose plan usage the office reads with no page open.
- `src/client/ui/settings-chief-wake.ts`: the row in ⚙️ Settings. On the wire: `chiefWake.set` (admins, `{ worker }` on your floor, or `null` for off) and `chiefWake`.
- `tests/chief-wake.test.ts`, `tests/usage-reads.test.ts`.
