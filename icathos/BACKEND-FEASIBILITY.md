# Icathos backend: reuse feasibility and the boundary

Stage 2 groundwork from the Backend desk, written against `fuzyb/agent-office` at `ce48ef5`. It covers what
Icathos can reuse from Agent Office's server, what it can't, and which files a live adapter would have to
touch. That last list needs the owner's approval before anyone edits those files. This note only reads the
office code: nothing in `src/` was changed, and nothing here runs the office.

## What this PR adds

| Path | What it is |
| --- | --- |
| `icathos/api/model.ts` | The read model: workers, tasks, progress, blockers, provider usage, and the snapshot. |
| `icathos/api/events.ts` | Ordered events (`epoch` and `seq`), the single reducer `applyEvent` that the server and every client both use, and `linkProblems`. Links change only through `link.set`, which reconciles both sides in one event. |
| `icathos/api/own.ts` | `own()`: detached, deep-frozen copies of API data. This is the ownership boundary for inputs, snapshots, events and client state. |
| `icathos/api/protocol.ts` | Unit-card commands, the wire messages (`hello` with an `id` and resume, the answers `snapshot`/`resumed` echoing that `id`, pushed `events`, `command-result`), and validators for untrusted input. |
| `icathos/api/client.ts` | `ClientStore`: frozen snapshot plus contiguous events. It drops duplicates, resyncs on a gap or a new epoch, and stays `resyncing` until the answer to its own hello has been applied *and* covers the highest position it has seen. Follow-up hellos are bounded. |
| `icathos/api/usage.ts` | Display-only usage semantics: freshness, staleness, reset, local day, and today's share of the weekly limit. |
| `icathos/server/adapter.ts` | The `BackendAdapter` interface, and `handleClientMessage`, the whole server-side protocol. |
| `icathos/server/fake-adapter.ts` | A deterministic in-memory adapter. It doesn't start processes, read files, use the network or call models. |
| `icathos/server/fixtures.ts` | **Fixture** workers, tasks and usage, labelled `origin.kind: 'fixture'`. |
| `icathos/server/office-status.ts` | The first live seam, proven with types only: Agent Office `WorkerInfo` mapped to an Icathos `Worker`. |
| `icathos/tests/backend/*.test.ts` | Contract tests covering lifecycle, ownership and immutability, link reconciliation, ordering and resync (delayed, duplicate, dropped, superseded and empty replies), missing, stale and unmeasured usage, weekly resets, the local day, the import boundary, and the office status mapping. |

`icathos/api` imports only itself, so the browser renderer, Electron and Node can all load it. `icathos/server`
imports only `icathos/api`, plus type-only imports from `src/shared`. `tests/backend/boundary.test.ts` holds
both rules.

## Inventory of the office's services

Classes:
- **Pure:** no Ctx, and no I/O at import or when called.
- **Injectable:** takes narrow interfaces rather than Ctx, but runs git, `gh`, the CLIs or file I/O when used.
- **Coupled:** needs the office context or loads the runtime.

| Area | Code | Class | Notes |
| --- | --- | --- | --- |
| Worker status type | `src/shared/protocol/workers.ts:6-13` (`WorkerStatus`), `WorkerInfo` `:29-114` | Pure | `starting/idle/working/needs_input/done/exited/offline`. **No `paused`.** Mapped by `icathos/server/office-status.ts`. |
| Lifecycle from hooks | `src/server/workers/lifecycle.ts:84` `reduceLifecycle`; `src/server/codex.ts` `normalizeCodexHook` | Injectable (safe import; effectful collaborators) | Hook event to status (`UserPromptSubmit` gives working, `PermissionRequest` gives needs_input, `Stop` gives done, and so on). Importing it is safe, but calling `reduceLifecycle` invokes the injected `WorkerHandle`'s `persist`, `prompt` and lifecycle callbacks, so it is a reducer with potentially effectful collaborators, not a pure function. `normalizeCodexHook` is pure. |
| Worker runtime | `src/server/workers/manager.ts` (`WorkerManager`, `setStatus` `:914-935`), `ptys.ts`, `ptyhost.ts` | Coupled | Importing the manager loads `@lydell/node-pty`, and its constructor writes files and starts timers. **Not reusable standalone.** Consume its `WorkerEvents` (`workers/types.ts:106`) instead. |
| Hook endpoint | `src/server/hooks/server.ts` `startHookServer(ctx)` | Coupled | Loopback `POST /hooks/<provider>?worker=&event=` with a per-worker bearer token. Icathos should not run a second hook endpoint; the office's stays the only one. |
| Worktrees | `src/server/worktrees.ts:40` `Worktrees` | Injectable | Runs git on every call. Its pure helpers are `workspaceOf`, `describeWork` and `gitError`. Not needed for Stage 2's read model. |
| Session usage (tokens) | `src/server/usage.ts:86-160` `UsageTracker`, `codex-usage.ts:29` | Injectable | Tail-reads transcripts. The cost is an estimate. |
| Daily ledger | `src/server/usage.ts:262-379` `Ledger` | Injectable | A **USD** day ledger, keyed by the office machine's local day, with an optional budget and hire pause. This is not a share of a plan limit; see the limits below. |
| Claude plan limits | `src/server/limits.ts:21` `PlanLimitsReader` | Injectable | Spawns `claude -p` and asks `get_usage` for the 5-hour window and the week (plus per-model weeks), with `resetsAt` and `at`. Polls every 2 min, only while someone is connected. |
| Codex plan limits | n/a | n/a | **The office has none.** Mission Control reads `account/rateLimits/read` (`tools/mission-control/usage.mjs`, HQ `5833a99`, *unapproved reference*). |
| Tasks | `src/shared/protocol/queue.ts:9-45` `QueueTask`, `src/server/queue.ts:60` `TaskQueue` | Injectable | Links task to worker (`workerId`), not worker to task. **No steps or progress fields.** The `TaskNamer` in `tasks.ts` spawns `claude`. |
| Review/merge | `src/server/merge/`, `src/server/qa/`, `gh-merge.ts`, `gh-checks.ts`; pure `src/shared/merge.ts`, `src/shared/qa.ts` | Injectable, and **governance** | Out of scope for Stage 2 (owner-gated, Stage 4). The pure classifiers (`classify`, `isGovernance`, `assess`, `riskOf`) could be reused read-only later. |
| Office context | `src/server/office/context.ts:182` `Ctx` (nine intersected interfaces) | Coupled | Hooks, WS handlers and dispatch take `ctx`. The manager, queue and merge/QA services take narrow injected interfaces. |
| Push to clients | `src/server/floor.ts:188-205` (`ctx.emit(floor, {t:'worker.update'})`), `src/server/office/floors.ts:84` (`emit: ctx.toFloor`), `office/messaging.ts` | Coupled, partly **governance** | No sequence numbers, versions or resume. A reconnect gets a new `welcome` (`ws/connection.ts:65-87`). Icathos adds `epoch`/`seq`/resume in its own layer. |
| Auth | `src/server/auth.ts` | Authorization (**owner-reserved**) | Shared password, `ao_session` cookie. |

## The minimum extraction

Copy nothing large. A live adapter needs exactly three things from the office:

1. **Worker updates.** A subscription to the `WorkerInfo` updates and removals the office already produces.
   `workerFromOffice` turns each one into an Icathos `worker.state`, `worker.hired` or `worker.left` event,
   plus `link.set` for the queue's task links.
2. **Plan-limit readings.** For Claude, `PlanLimitsReader`'s windows. For Codex, a new reader, ported and
   reviewed from Mission Control's `account/rateLimits/read` call. Each reading becomes a
   `reportUsage(provider, …)`. The server keeps two days of weekly readings for the day's baseline.
3. **Task links and progress.** The queue gives the task-to-worker link. Progress (steps done out of planned)
   **does not exist anywhere today**. It needs a new source. The simplest is the worker reporting it, for
   example through the office's existing worker MCP tools. Until then, `progress` is `null` and the board shows
   "no progress reported", never 0%.

The `epoch`, `seq`, log, resume and reducer already exist in `icathos/` and need nothing from the office.

## Reserved paths: approval needed before editing

None of these were touched. Each is a step the live adapter would need, with the reason it is reserved.

| Need | Path | Why reserved |
| --- | --- | --- |
| Tap worker updates where the floor emits them | `src/server/floor.ts` (`:188-205`) **or** `src/server/office/floors.ts` (`:84`) | Both are in `GOVERNANCE` (`src/shared/merge.ts:34-53`). The alternative tap, `ctx.toFloor` in `src/server/office/messaging.ts`, is not on the list, but it sees every floor broadcast and needs the same review. |
| Serve the Icathos protocol to the renderer or browser | A new route under `src/server/http/routes/`, or a WS message family, plus its session check through `src/server/auth.ts` | Authorization is owner-reserved (HQ `AGENTS.md`, *Unattended merging*). Whoever can connect sees every worker. |
| Live unit-card commands (pause, resume, send home, talk, assign) | `src/server/workers/manager.ts`, `src/server/dispatch/`, `src/server/hooks/office-workers.ts`, and WS handlers | `dispatch/` and `hooks/office-workers.ts` are `GOVERNANCE`. **Pause doesn't exist for workers**, so this would be new worker behaviour, not a mapping. Until then a live adapter answers `not-available`. |
| Codex plan limits | A new `src/server/codex-limits.ts` (or similar) that spawns the Codex app server | It spawns a CLI on the owner's sign-in. It reads no credentials, but it is a new process. |
| Hosting `icathos/server` in the office process | `src/server/server.ts` or `src/server/services.ts` (one registration line) | `server.ts` is protected by the repository's code-layout rule (register, don't grow it). |

The fake adapter and these contracts need none of them.

## Limitations of the sources (they will show on screen)

- **Session and weekly percentages are the provider's own whole numbers.** A delta is good to about ±1 point.
  Claude's come from `get_usage` through a spawned `claude -p`, which only runs while a client is connected. A
  Codex reading has no source in the office.
- **Missing stays unknown.** A window never reported has `usedPct: null` with source `none`. A reading older than
  `staleAfterMs` is `stale`: still shown, but greyed and with its age. A reading whose `resetsAt` has passed is
  `reset`, and its number is hidden, because it describes the previous window.
- **"Today's share of the weekly limit" is not the weekly level.** It is the sum of the increases in the weekly
  percentage since local midnight (`api/usage.ts`, `computeTodayShare`):
  - **Baseline.** It starts from the last reading at most one hour before midnight. Usage between that reading
    and midnight is then counted as today's, a small overcount. Without such a reading it starts from the first
    reading after midnight and is marked `partial`, a lower bound. With only one reading today it is unknown.
  - **Coverage.** A value needs at least one reading after the baseline, so after midnight. With **no reading
    since midnight it is unknown, never 0%**, even when a pre-midnight baseline exists. A value covers
    `baselineObservedAt → throughObservedAt` only. `describeToday` marks it `stale` when the last reading is older
    than `staleAfterMs`, and `unknown` once a new local day has begun. These are sampled estimates, not exact
    readings.
  - **Reset during the day.** Both sides are counted: before the reset `prev → last`, after it `0 → cur`. With
    no `resetsAt`, a drop in the percentage is read as the reset. Usage between the last reading before the reset
    and the reset itself is lost.
  - **Timezone.** "Today" starts at local midnight in a named IANA zone (default `America/New_York`, the owner's
    clock). A DST day is 23 or 25 hours long. The office's own USD ledger uses the *machine's* zone, which may
    differ.
  - **Sampling.** Readings are samples, so usage between two readings is credited to the later one.
- **Display only.** No code here gates hiring, spending or budgets on these numbers. The office's existing USD
  budget and hire pause (`Ledger`) are separate and untouched. Thresholds (such as the spec's 80% warning) are a
  rendering choice for the Scene.
- **Worker states.** `exited` and `offline` become `unknown`, with an `environment` blocker that names why. They
  are never shown as busy. The office record has no "since" for `idle` or `starting`, and no last message, so
  those stay `null` or the time of mapping.
- **Fixtures prove the contract, not Stage 2.** Everything from `createFixtureBackend` says
  `origin.kind: 'fixture'`. The Stage 2 claim of "true live states" needs the live adapter above.

## How to run the checks

The checks use existing dependencies only (`tsx` and `typescript`); nothing is installed:

```
node node_modules/typescript/bin/tsc -p icathos/server/tsconfig.json
node --import tsx --test icathos/tests/backend/*.test.ts
```

`npm test` only globs `tests/*.test.ts`, so these tests don't run in it yet. Adding them to the `test` script is
a `package.json` change, which belongs to the Scene desk (the sole manifest editor).
