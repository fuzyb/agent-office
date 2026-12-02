# Icathos Stage 3 backend: data, feeds and commands (design note)

**Status: a proposal, waiting on the owner.** It's written by the Backend desk against `fuzyb/agent-office` `main` at
`a8441d4`. Handoff: `icathos/docs/backend/stage3-handoff.md`.

This note changes no code. **Nothing outside `icathos/` is written until Sky approves the path list in section 3**,
through the Claude Chief. That covers every command and every governance path. The contract additions in section 4
live entirely under `icathos/` and run on fixtures, so they need no office change.

Stage 3, from the spec:
- chat (to the Chief, one unit or a district);
- the morning rundown and the evening wrap-up;
- worker-to-worker talk (beams plus a team channel);
- a task board on live data;
- progress bars;
- inline media;
- **Pause.**

The gate is Sky running a full day in it.

## 1. Read-side data: what Stage 3 needs and where it comes from

Icathos reads the office only through the read-only observer (`src/server/observer.ts`, served as
`GET /api/observer` by `src/server/http/routes/observer.ts`). The observer taps every floor broadcast at one point,
`src/server/office/floors.ts:84` (`emit: … ctx.observer.see(floor.id, msg)`). It keeps a **whitelisted
projection**: `projectWorker` (`observer.ts:75`), `projectTask` (`:91`) and `projectLimits` (`:95`). So every new
fact below is a new whitelisted field in `observer.ts`, never a new tap. `floors.ts` (GOVERNANCE) needs no change.

"Today" means what the observer sends at `a8441d4`. **Anything without an office source stays unknown on screen**
(`null`, or "not in the feed yet"), never a guess.

| Fact | Icathos field | Office source (exact) | In the observer today? | Stage 3 plan |
| --- | --- | --- | --- | --- |
| **Queue task title** | `Task.title` | `QueueTask.title` (`src/shared/protocol/queue.ts:18`), broadcast as `{t:'queue'}` | No. `projectTask` keeps id, status and workerId only. `live-adapter.ts:274` shows "Queue task <id>". | Add `title`, bounded to 120 characters with control characters stripped (like `text()`, `observer.ts:72`). **Never `prompt`.** |
| **What a directly hired worker is on** (most HQ workers are hired by `hire_worker`, not the queue) | a desk task `desk-<workerId>` with `Task.title` | `WorkerInfo.task.name` (`src/shared/protocol/workers.ts:99`, `WorkerTask` `:24`), written by `TaskNamer` (`src/server/tasks.ts:36`) through `workers/tasks.ts:41` | No | Add `taskName` (80 characters). **Never `task.summary`, `prompt` or `activity`**: they echo prompt text. The live adapter makes one desk task per worker with no queue task, titled from `taskName`, or "No task name reported". |
| **Task progress** (steps done out of planned) | `Task.progress` (exists in v1) | **None.** No office type has steps (`QueueTask` `queue.ts:9-45`, `WorkerInfo`). | — | **Unknown in Stage 3** unless Sky approves item F (section 3): a worker-reported `{done, planned, label}`. Until then the board shows "no progress reported", never 0%. |
| **PR on a task or worker** | `Task.pr` | `WorkerInfo.pr` (`workers.ts:74`); `QueueTask.pr` (`queue.ts:44`) | No | Add `pr: {number}` to both projections. The repository comes from the floor (below). |
| **Checks on that PR** | `Task.checks` | `GhPull.checks` (`src/shared/protocol/github.ts:44`), broadcast as `{t:'gh.pulls'}` from `src/server/floor.ts:226` | No | `observer.see` also picks out `gh.pulls`. It keeps `number, title, state, isDraft, checks, headRefName, updatedAt`, and **never `body`, `author` or labels**. Read only; `floor.ts` and `github.ts` (GOVERNANCE) are untouched. |
| **Last message and its time** | `Worker.lastMessage` (v1); time in the track stream (section 4) | **None.** The office keeps no worker output text. `WorkerInfo.activity` (`workers.ts:95`) is the last prompt *in*, not the reply. The transcript path is known (`h.tracker.transcript`, `src/server/providers/claude.ts:127`). | — | **Unknown** unless Sky approves item E: on `Stop` (`src/server/workers/lifecycle.ts:146`), read the last assistant text from the transcript tail, bounded to 500 characters. |
| **Owner → worker chat, and replies** | `TrackMessage` (`channel: 'chat'`) | Owner → worker: the Icathos Talk command (item C) records it. Reply: the worker's last message (item E). | — | Logged by the office when delivered (item C). A reply is the next last message from that worker. |
| **Worker → worker messages** (team channel, beams) | `TrackMessage` (`channel: 'team'`) | `POST /office/workers/tell` (`src/server/hooks/office-workers.ts:136-150`, **GOVERNANCE**). It types into the other worker through `WorkerManager.prompt(id, text, who)` (`src/server/workers/manager.ts:508`). The only trace today is `WorkerInfo.lastInput {by, at}` (`workers.ts:103`), keyed by **name**, not id. | No | Item D: the office records `{from, to, text, at}` when `/tell` delivers. That's one line in a GOVERNANCE file, or a non-governance alternative (section 3). |
| **The office's people chat** | — | `ChatLog` (`src/server/history.ts:15`), lines added in `ws/handlers/presence.ts:111` | No | **Not used.** That chat is people-to-people. Icathos talk goes to workers. |
| **Shipped** (rundown) | `ShippedItem` | `GhPull` with `state === 'MERGED'` in the `gh.pulls` broadcast above. The office follows "the last ones merged" (`hooks/office-workers.ts:35`). **There is no `mergedAt`**: `updatedAt` is the closest, an approximation. Finished queue tasks: `QueueTask.finishedAt`, `outcome` (`queue.ts:31-33`). | No | Recorded as merged PRs, with `at` marked approximate. The overnight window is only as complete as the office's pull list. Anything older shows "not in the feed". |
| **In progress, blocked, needs you** (rundown) | `Worker.state`, `Worker.blocker`, `Task.blockers` (v1) | Worker statuses (already observed) | Yes | Composed by `composeRundown` (section 4) from the snapshot. No office change. |
| **Usage left** (rundown) | `ProviderUsage` (v1) | `PlanLimitsReader` (`src/server/limits.ts:21`), `codex-limits.ts` (already observed) | Yes | No change. Unknown stays unknown. |
| **Districts** | `District` | `FloorInfo {id, name, repo}` (`src/shared/protocol/floors.ts:33`), broadcast as `{t:'floors'}`. `ObservableFloor` (`observer.ts:65`) gives the floor list to `sync`. | Floor **id only** (on each worker and task) | Add `floors: {id, name, repo}`. **Never `dir` or `branch`.** |
| **Milestones** (project progress) | `Milestone` | **None** in the office. | — | **Unknown.** No office change proposed for Stage 3. Milestones come from the track stream's own `milestone.upserted` events, which have only a fixture source today. Sky decides where they live (open question 3). |
| **Inline media** (screenshots and recordings on tasks) | `MediaRef` | Owner drops: `DropStore` (`src/server/drops.ts:12`), files in `.agent-office/drops/<worker>/` that **only the worker's terminal reads; there is no GET route**. Worker evidence lives in worktrees or PR bodies. | No | **References only in Stage 3:** `MediaRef.url` is `null` until a serving route is approved (item G, *not requested now*). The contract and fixtures carry the shape so Panels can build the card and viewer. |
| **Paused** | `Worker.state = 'paused'` (v1) | **No such state.** `WorkerStatus` (`workers.ts:6-13`) has none. | — | Item B adds `WorkerInfo.paused`, and the observer projects it. |

What the observer will still **never** send: prompts, terminal output, worktree paths, session ids, task summaries,
token or cost usage, PR bodies, the people chat, and credentials. This is the rule already in `observer.ts:4-7`.

## 2. Commands

Stage 3's first writes are **Talk**, **Pause** and **Resume**. **Assign is not in Stage 3.** Assigning a task to an
existing worker goes through `dispatch()` (`src/server/dispatch/dispatcher.ts:162`), which is GOVERNANCE, so it isn't
trivial. The live adapter keeps answering `not-available` for `worker.assign` and `worker.send-home`.

### Shared rules: transport and auth

- **One new route:** `POST /api/icathos/command`, in a new file `src/server/http/routes/icathos.ts`, registered in
  `src/server/http/routes/index.ts`. Neither file is GOVERNANCE.
  - Commands don't go over the office WebSocket, because `src/server/ws/handlers/index.ts` is GOVERNANCE.
  - Commands don't go through the worker hook route, which authenticates workers, not the owner.
- **Auth: the existing session, with no new credential.** The route is `auth: 'session'`
  (`src/server/http/router.ts:31-32`), so it uses the same `ao_session` cookie the observer uses
  (`HttpOnly; SameSite=Lax`, `src/server/auth.ts:133`). `auth.ts` itself is not changed.
- **CSRF, three locks:**
  1. **`sameOrigin(req, cfg)`** (`src/server/http/util.ts:39`), the same check the WebSocket upgrade
     (`ws/upgrade.ts:36`) and whiteboard uploads (`http/routes/files.ts:48`) use. A missing or foreign `Origin` gets
     403.
  2. **`content-type: application/json` is required.** A cross-site form can't send it without a CORS preflight,
     and the route sends no CORS headers.
  3. **A custom header, `x-icathos: 1`,** which also forces a preflight from any other origin.
- **A per-command allowlist, checked in the route before anything else:** exactly `worker.talk`, `talk.send`,
  `worker.pause` and `worker.resume`.
  - Any other `type` gets 400 and reaches nothing.
  - The route has its own validator, because `tsconfig.server.json`'s `rootDir` is `src`, so the office can't import
    `icathos/api`. Ids are at most 64 characters. Text is 1–4,000 characters, `\r\n` is normalised, and control
    characters other than `\n` and `\t` are stripped. Bodies are at most 8 KB. Unknown fields are refused.
- **Rate limit:** at most 20 commands per session per minute, then 429.
- **The authority is not new.** Any signed-in person can already type to any worker over the WebSocket
  (`worker.prompt`, `ws/handlers/workers.ts:130`, through `workerOf`). The route gives Icathos that same power and
  less: only agents, never shells, and never into an open prompt (see Talk).
- **The Electron path (Scene's lane):** the shell's office forwarder allows only `GET /api/observer` and
  `GET /api/whoami` (fuzyb/agent-office#37, open, *unapproved*). It would add exactly this one `POST`, with the
  office's own `Origin`, from the main process's session. The browser dev path (`icathos/scene/office-proxy.ts`) is
  the same. Both are Scene's files; I'll send the request through the Chief once Sky approves.
- **Nothing a command does is ever:** merge, approve, review, label, push, deploy, change settings, hire, send home,
  change budgets, touch the merge gate or the emergency stop, run git or `gh`, spawn a process, read or write files
  (except the worker record in item B), or call a model.
- **Every result is plain words.** Refusals keep the codes `busy`, `invalid-transition`, `unknown-worker`,
  `not-available` and `invalid`. Nothing is dropped silently.

### Talk: to a worker, the Chief or a district

- **The contract:**
  - v1 `worker.talk {workerId, text}` stays as it is;
  - the track stream adds `talk.send {target: {kind:'worker', workerId} | {kind:'district', districtId}, text}`;
  - "the Chief" is a worker target: the client picks the district's `role: 'chief'` unit, using `chiefsOf()`
    (section 4).
- **The office side:** `routes/icathos.ts` → `ctx.workerFloor(id)` → `floor.workers.prompt(id, text, by)`
  (`manager.ts:508`, unchanged), with `by` set to the session's person.
  - A district target is the same call for each eligible agent on that floor, with one result per worker.
  - **Delivered or refused, never queued in secret.**
- **The checks before typing** (in the route, from `floor.workers.get(id)`):
  - `kind === 'agent'`, because **a shell would run the text as a command**, so shells are refused;
  - not `paused` (item B);
  - status `idle` or `done` only:
    - `working`: refused as `busy` ("it's mid-turn, so the message wasn't sent");
    - **`needs_input`: refused**, because typed text plus Enter could answer an open permission prompt;
    - `starting`, `exited` and `offline`: refused. Talk never wakes or restarts a worker, unlike `/tell`, which
      resumes one (`hooks/office-workers.ts:147`).
  - The window between this check and typing is the same as the office's own `worker.prompt` today. It's documented,
    not closed.
- **Recorded:** a delivered message is appended to the office's talk log (item C) and reaches Icathos through the
  observer.
- **Never:** it never types into a shell, answers a permission prompt, wakes a worker, sends to another floor's
  worker by name, or puts the text into anything but that worker's input.
- **Tests:**
  - `tests/icathos-command-route.test.ts`, on a stand-in ctx with no real workers, CLIs, gh or npm:
    - 401 without a session; 403 without the same origin; 415 without JSON; 400 for a type not on the allowlist;
    - a shell is refused; `working`, `needs_input`, `starting` and `exited` are refused;
    - `idle` is delivered once, with exactly that text;
    - a district reaches only its own floor's eligible agents;
    - the rate limit;
    - the talk log gets exactly the delivered messages;
  - the Icathos side: the parsers and fixtures in `icathos/tests/backend/track*.test.ts` (the contract PR).

### Pause and Resume

**There is no pause in the office today.** "Resume" there means restarting an exited CLI (`manager.ts:317`), which is
a different thing. So pause is new worker behaviour, and I'm proposing the smallest safe version: **a hold on new
turns**.

- **`pause(id, by)`, new in `manager.ts`:**
  - agents only;
  - sets `info.paused = {by, at}` (a new optional field in `src/shared/protocol/workers.ts`), emits an update and
    persists it.
  - **It never interrupts, kills, types anything or sends Escape.** A worker in mid-turn finishes that turn, and
    its output and pushes aren't lost. Icathos shows "pausing after this turn" until the office reports `done`, then
    `paused`.
- **While paused, `WorkerManager.prompt` and `resume(id, text)` refuse with "<name> is paused".** Every automatic
  delivery goes through those two functions, so every caller is covered **without editing any of them**:
  - dispatch (`dispatcher.ts:162` → `queue.assign` aborts when delivery fails, `src/server/queue.ts:204`);
  - QA (`src/server/qa/service.ts:402` waits);
  - meetings (`src/server/meetings.ts:319-355` skip);
  - lifecycle's pending prompt (`workers/lifecycle.ts:109`);
  - worker-to-worker `/tell` (the sender gets a 400 saying the worker is paused);
  - the office's own `worker.prompt`.
- **Not held:** keys typed by a person straight into the terminal (`term.input`, `ws/handlers/workers.ts:182`). That's
  the owner's own hands, and the office page can still do it.
- **`unpause(id)`:** clears the hold and sends nothing. The worker stays `idle` or `done` until someone talks to it.
- **Survives a restart:** `paused` is added to `saveWorkers` and `loadWorkers` (`src/server/workers/persist.ts:20`,
  `:61`).
- **Icathos mapping:** the observer projects `paused: boolean`. The live adapter shows `paused` when the hold is set
  and the office status isn't `working` or `needs_input`; those stay true (a paused worker with an open question
  still needs you). The fake adapter's `invalid-transition` rules stay the same.
- **Known limit:** a paused worker still holds its desk and counts toward "workers at once". The spec's "no idle
  worker holding a slot" is the Chief's call (send it home), not pause's.
- **Never:** pause never sends home, removes a worktree, changes a task's status, changes the queue, or changes
  budgets or the hire pause (`Ledger`).
- **Tests:** `tests/worker-pause.test.ts`, on the manager with a stand-in PTY (no real CLI):
  - pause, then `prompt` is refused and nothing is written to the PTY;
  - pausing mid-turn writes nothing to the PTY;
  - `resume(id, text)` is refused while paused;
  - unpause writes nothing;
  - the hold survives `saveWorkers`→`loadWorkers`;
  - `queue.assign` fails cleanly on a paused worker;
  - the observer projects the flag.

  **None of these is the `dsh`, `repos`, `workers`, `clone` or `install` test file**, and none spawns gh, npm or a
  CLI. I'll confirm that by reading each file's imports before running it on Windows.

## 3. The office-side paths, for Sky's OK

GOVERNANCE was checked against `isGovernance` in `src/shared/merge.ts:34-53` at `a8441d4`. **Every item needs
Sky's explicit OK; the GOVERNANCE ones are marked.** Each item is a separate, small PR, so Sky can approve some and
not others.

| Item | Path | New or changed | GOVERNANCE? | What and why |
| --- | --- | --- | --- | --- |
| **A. Read data** | `src/server/observer.ts` | changed | no | Whitelist additions from section 1: task `title`, worker `taskName` and `pr`, `paused`, floors `{id, name, repo}`, the `gh.pulls` projection, and the talk log (C, D) and last message (E) when those are approved. |
| A | `src/server/http/routes/observer.ts` | changed (small) | no | Only if `sync` needs the floor names passed. The route stays GET-only. |
| A | `icathos/tests/backend/observer.test.ts` (the existing observer test, under `icathos/`) | changed | no | Each new field, and that the excluded fields (`prompt`, `summary`, `body`, `dir`) never appear. |
| **B. Pause** | `src/shared/protocol/workers.ts` | changed | no | `WorkerInfo.paused?: {by: string; at: number}` |
| B | `src/server/workers/manager.ts` | changed | no | `pause()` and `unpause()`; the hold in `prompt()` (`:508`) and `resume(id, text)` (`:317`) |
| B | `src/server/workers/persist.ts` | changed | no | Save and load `paused` |
| B | `tests/worker-pause.test.ts` | new | no | Above |
| **C. Talk route** | `src/server/http/routes/icathos.ts` | new | no | `POST /api/icathos/command`: session, same origin, JSON, `x-icathos`, allowlist, rate limit; Talk, Pause and Resume only |
| C | `src/server/http/routes/index.ts` | changed (one line) | no | Register it |
| C | `src/server/icathos-talk.ts` | new | no | The talk log: delivered messages `{id, at, from, to, text}`, in memory, the last 500, handed to the observer. No disk writes (a restart starts a new log and a new epoch). |
| C | `tests/icathos-command-route.test.ts` | new | no | Above |
| **D. Worker → worker log** | `src/server/hooks/office-workers.ts` | changed (about two lines at `:145`) | **YES (GOVERNANCE)** | When `/tell` delivers, record `{from: me.id, to: w.id, text}` in the talk log. No other change to `/tell`. |
| D, the alternative with no GOVERNANCE change | `src/server/workers/manager.ts` | changed | no | Record inside `prompt()` when `by` is exactly one agent worker's name on that floor. **Weaker:** names can repeat, so an ambiguous name is logged as "unknown sender", never guessed. |
| **E. Last message** | `src/server/workers/last-message.ts` | new | no | Bounded tail read (at most 256 KB from the end) of the worker's own transcript on `Stop`: the last assistant text, 500 characters, control characters stripped. Claude transcripts first; Codex is unknown until checked. |
| E | `src/server/workers/lifecycle.ts` | changed (one call) | no | Call it on `Stop` (`:146`) |
| E | `src/shared/protocol/workers.ts` | changed | no | `WorkerInfo.lastSaid?: {text: string; at: number}` |
| E | `tests/last-message.test.ts` | new | no | Bounds, a malformed transcript, no file outside the worker's transcript |
| **F. Progress** (optional) | `bin/office-workers.js` plus a non-governance worker route | new | no, but it's new worker-facing behaviour | A worker reports `{done, planned, label}` for its task. **I'm not asking for this now.** Stage 3 shows "no progress reported" without it. |
| **G. Media serving** (later) | a GET route for media files | new | no | **Not requested in Stage 3.** References only. |

**Not touched by any item:**
- `src/server/floor.ts`, `src/server/office/floors.ts`, `src/server/github.ts` (all GOVERNANCE; read through the
  existing tap only);
- `src/server/dispatch/`, `src/server/ws/handlers/index.ts`, `src/server/auth.ts`, `src/shared/merge.ts`;
- the merge and QA code; `package.json`; any lockfile; `.github`.

**Sky's decisions, to send back:**
1. **A, B, C:** OK, yes or no.
2. **D:** the GOVERNANCE edit, the weaker non-governance alternative, or neither (and then the team channel shows
   only Icathos-sent messages).
3. **E:** OK to read the last assistant message from the worker's own transcript (it's the text already shown in its
   terminal)?
4. **Milestones:** where they're defined (a small Icathos-side file, or GitHub milestones, which would need a `gh`
   read in a GOVERNANCE file), or left out of Stage 3.

## 4. Contract additions (`icathos/` only, fixture-backed)

These are built now in a separate PR, from `main`, not stacked on this one. **v1 doesn't change.** `API_VERSION` stays
`1`, and the `Snapshot`, `IcathosEvent` and `Command` unions, `applyEvent` and `handleClientMessage` are untouched, so
every existing consumer and test keeps working.

Stage 3 data is a **second, separately versioned stream**, the *track* stream (`TRACK_VERSION = 1`). It has its own
`epoch` and `seq`, and the same delivery rules as v1:
- **Why a separate stream:** a v1 client's `applyEvent` throws on an unknown event type, and v1 `seq` must stay
  contiguous. Mixing new events into the v1 stream would break both. Separate wire messages (`track-hello`,
  `track-snapshot`, `track-resumed`, `track-events`, `track-command`) are ignored by a v1 `ClientStore` (its
  `receive` has a `default: return`).
- **On an older server,** a v1 server answers `track-hello` with `invalid-message`. The client then knows Stage 3
  data isn't available and says so.
- **What it carries:**
  - `districts`: `{id, name, repo}`, source `office` or `fixture`;
  - `milestones`: `{id, district, title, due, taskIds}`, with progress computed by `milestoneProgress()` from v1
    tasks (`null` when any task is unknown);
  - `messages`: `{id, at, channel: 'chat' | 'team', from, to, text, media}`. `from` and `to` are
    `{kind:'owner'} | {kind:'worker', workerId, name} | {kind:'district', districtId}`. The state keeps the last
    500;
  - `media`: `{id, kind: 'image' | 'video', title, taskId, workerId, messageId, role: 'before' | 'after' |
    'evidence' | 'owner-drop', url, at}`. **`url` is `null` or a same-origin path matching
    `^/api/icathos/media/[A-Za-z0-9_-]{1,64}$`. Remote URLs are refused** by the validator;
  - `shipped`: `{repo, number, title, district, at, atApproximate}`;
  - `pausing`: workers with a pause requested but still mid-turn.
- **Events:** `district.upserted` and `district.removed`, `milestone.upserted` and `milestone.removed`,
  `message.posted`, `media.added` and `media.removed`, `shipped.recorded`, `pause.requested` and `pause.cleared`. One
  pure reducer, `applyTrackEvent`, with the same epoch and `seq` checks and deep-frozen results.
- **Commands:** `talk.send` (worker or district target) gives `{ok: true, seq, delivered: WorkerId[], refused:
  {workerId, code, message}[]}`, or `{ok: false, code, message}`. Pause and resume stay the v1 commands.
- **Helpers (pure):**
  - `chiefsOf(snapshot, district)`;
  - `lastMessageOf(track, workerId)` (the last message and its time);
  - `milestoneProgress()`;
  - `composeRundown(kind: 'morning' | 'evening', snapshot, track, now, timeZone)`, which gives shipped, in progress
    (with progress or "not reported"), blocked (with the blocker text), needs you, and usage left. Missing inputs are
    listed in `unknowns` as plain words, never dropped.
- **Fixtures:** `createFixtureTrackBackend()`, every item labelled `origin.kind: 'fixture'`, written against the same
  `FIXTURE_NOW`, workers and tasks as v1. The fake backend answers `talk.send` with the same delivery rules as the
  office route (paused, mid-turn, `needs-you` and `starting` are refused), so Panels can build the chat bar against
  real refusals.

## 5. Open points (not blocking the contract PR)

- **The live adapter's commands will be asynchronous** (HTTP to the office). `BackendAdapter.command` is synchronous.
  The track handler is asynchronous from the start (`handleTrackMessage` returns a `Promise`). Switching the v1
  `command` to async for the live adapter's pause and resume is a small, compatible addition
  (`handleClientMessageAsync`), done with the live wiring after the OK.
- **Reading time:** "overnight" is the window since the last evening wrap-up, or 18:00 local the day before when
  there's none, in Sky's IANA zone (`America/New_York` by default), the same day rule as `api/usage.ts`.
- **Read aloud:** text only, per the owner's defaults.
