# Icathos API (v1)

**Owner: the Backend desk** (`icathos/api/`, `icathos/server/`, `icathos/tests/backend/`). The Scene and
Panels desks consume this API and the fixture helpers, and never redefine or extend their types. To change a
shape, ask the Backend desk through the Chief, so every side moves in one reviewed PR. Breaking changes bump
`API_VERSION`.

## The model

- **One authoritative `Snapshot`** (workers, tasks, usage). Every change to it is an `EventEnvelope` with an
  `epoch` (one server lifetime) and a `seq` that goes up by exactly 1.
- **One reducer.** Clients apply events through the same `applyEvent` the server uses, so the map and the board
  can't disagree.
- **Resync.** When a client (re)connects, or finds a gap, it sends `hello` with a fresh `id` and its last
  `{epoch, seq}`.
  - The server answers with `resumed` (the missed events, possibly none) or `snapshot`, either way echoing `id`.
  - While a hello is outstanding, `ClientStore` remembers the highest pushed position it has seen but not
    reached. It goes `live` only when the answer to *that* hello has been applied **and** the state covers that
    position.
  - The position is forgotten once the state reaches it, and when a new hello is sent. A stale position can't
    block a later reconnect, including one to a restarted office.
  - Ordinary pushes, duplicates and answers to older hellos never end a resync.
  - An answer computed before a later gap leads to one follow-up hello instead of a false `live`.
  - An older snapshot never replaces newer applied state.
  - Requests are bounded: one hello at a time, and at most `maxFollowUps` follow-ups in a row (default 3). After
    that the store waits, still `resyncing`, for a new gapped push or `connect()`.
- **Immutable state.** Every snapshot, event and `store.state` is a detached, deep-frozen object. Mutating one
  throws a `TypeError`. Copy it if you need a mutable working copy.
- **One link invariant.** `worker.taskId === task.id` exactly when `task.ownerWorkerId === worker.id`. Links change
  only through the `link.set` event, which also unlinks whatever it displaces, in the same event. Leaving and task
  removal clear the other side too. Past ownership is not modelled in v1. `linkProblems(snapshot)` lists any
  violation.
- **Missing facts.** A fact nobody reported is `null`, never a default.

## Scene integration (browser, with fixtures, today)

```ts
import { ClientStore } from '../api/client.js';
import { describeToday, describeWindow } from '../api/usage.js';
import { handleClientMessage } from '../server/adapter.js';
import { createFixtureBackend } from '../server/fixtures.js'; // FIXTURE data, labelled as such

const backend = createFixtureBackend(() => Date.now());
const store = new ClientStore({
  send: (msg) => handleClientMessage(backend, msg).forEach((m) => store.receive(m)),
  onChange: (state, status) => render(state, status), // status: connecting | live | resyncing
});
backend.subscribe((env) => store.receive({ type: 'events', events: [env] }));
store.connect();
```

- **Unit ring and station glow** come from `worker.state`:
  - `working`: cyan;
  - `needs-you`: gold;
  - `done`: green;
  - `paused`: grey;
  - `idle` and `starting`: calm;
  - `unknown`: neutral, never busy. Show `worker.blocker.text` when it is set.
- **Unit card** reads `name`, `role`, `provider`, `lastMessage` (the bubble) and the linked task (`taskId` → `tasks`).
- **Progress** is `task.progress.done / task.progress.planned`. When `task.progress` is `null`, show "no progress
  reported", not 0%.
- **Usage bars:**
  - call `describeWindow(window, Date.now(), usage.staleAfterMs)` for each bar;
  - `fresh` shows the number;
  - `stale` shows it greyed, with its age;
  - `reset` and `unknown` show "—" with the reason.
  - **Today** is the share of the weekly limit used today, not the weekly total.
    - Call `describeToday(usage.today, Date.now(), usage.staleAfterMs)` and label the result "today: N% of weekly".
    - `fresh` shows the number. `stale` shows it greyed, with its age, because usage after `throughObservedAt` is
      missing. `unknown` shows "—" with `reason`.
    - When `lowerBound` is true, show "≥ N%".
    - With no reading since midnight, the result is unknown, never 0%. A 0% you do see was measured.
  - These numbers are display only.
- **Fixtures:** when `snapshot.origin.kind === 'fixture'`, show the origin label on screen (for example in a
  corner badge). Fixture screenshots are not Stage 2 evidence.
- **Commands** go through `{ type: 'command', id, command }`. Every result is either `ok` or an error with a
  `code` and plain words. Show refusals such as `busy` and `not-available`; never drop them silently.

Over a socket or Electron IPC, the server side is the same `handleClientMessage(adapter, raw)` plus
`adapter.subscribe`. The renderer only ever sends `ClientMessage`s, and `parseClientMessage` validates them.

## Example payloads (FIXTURE data)

The snapshot is trimmed to two workers and two tasks:

```json
{
  "apiVersion": 1,
  "epoch": "fixture-epoch-1",
  "seq": 2,
  "generatedAt": "2026-12-01T17:30:00.000Z",
  "origin": { "kind": "fixture", "label": "FIXTURE: sample data, not live workers" },
  "workers": [
    {
      "id": "fx-builder", "name": "Builder 2", "role": "builder", "provider": "claude",
      "district": "icathos", "taskId": "fx-t2",
      "state": "working", "stateSince": "2026-12-01T17:00:00.000Z", "stateSource": "fixture",
      "blocker": null, "lastMessage": "Ruins pass done, lighting next", "hiredAt": "2026-12-01T16:30:00.000Z"
    },
    {
      "id": "fx-codex-chief", "name": "Codex Chief", "role": "chief", "provider": "codex",
      "district": "icathos", "taskId": "fx-t3",
      "state": "needs-you", "stateSince": "2026-12-01T17:00:00.000Z", "stateSource": "fixture",
      "blocker": { "kind": "needs-owner", "text": "Needs your OK on a package", "since": "2026-12-01T17:18:00.000Z", "waitingOn": null },
      "lastMessage": "Need your OK on a package", "hiredAt": "2026-12-01T16:30:00.000Z"
    }
  ],
  "tasks": [
    {
      "id": "fx-t2", "title": "World scene: citadel tiles and ruins", "district": "icathos",
      "column": "in-progress", "ownerWorkerId": "fx-builder",
      "progress": { "done": 3, "planned": 5, "label": "Lighting" },
      "pr": null, "checks": "pending", "blockers": [], "updatedAt": "2026-12-01T17:25:00.000Z"
    },
    {
      "id": "fx-t6", "title": "Galexii glass cards, option B", "district": "galexii",
      "column": "todo", "ownerWorkerId": null, "progress": null,
      "pr": null, "checks": "unknown", "blockers": [], "updatedAt": "2026-12-01T17:25:00.000Z"
    }
  ],
  "usage": [
    {
      "provider": "claude",
      "session": { "usedPct": 34, "resetsAt": "2026-12-01T20:10:00.000Z", "observedAt": "2026-12-01T17:29:00.000Z", "source": { "kind": "fixture", "label": "FIXTURE reading" } },
      "weekly":  { "usedPct": 16, "resetsAt": "2026-12-04T15:00:00.000Z", "observedAt": "2026-12-01T17:29:00.000Z", "source": { "kind": "fixture", "label": "FIXTURE reading" } },
      "today": {
        "usedPctOfWeekly": 5, "dayStart": "2026-12-01T05:00:00.000Z", "timeZone": "America/New_York",
        "baselineObservedAt": "2026-12-01T04:55:00.000Z", "throughObservedAt": "2026-12-01T17:29:00.000Z",
        "partial": false, "resetCrossed": false, "unknownReason": null
      },
      "staleAfterMs": 600000
    },
    {
      "provider": "codex",
      "session": { "usedPct": null, "resetsAt": null, "observedAt": null, "source": { "kind": "none", "label": "Not reported" } },
      "weekly":  { "usedPct": null, "resetsAt": null, "observedAt": null, "source": { "kind": "none", "label": "Not reported" } },
      "today": {
        "usedPctOfWeekly": null, "dayStart": "2026-12-01T05:00:00.000Z", "timeZone": "America/New_York",
        "baselineObservedAt": null, "throughObservedAt": null,
        "partial": false, "resetCrossed": false, "unknownReason": "No weekly reading has been reported."
      },
      "staleAfterMs": 600000
    }
  ]
}
```

The event that follows it:

```json
{ "type": "events", "events": [
  { "epoch": "fixture-epoch-1", "seq": 3, "at": "2026-12-01T17:30:00.000Z",
    "event": { "type": "worker.state", "workerId": "fx-builder", "state": "done", "source": "hook", "blocker": null } }
] }
```

Limitations, reserved paths and the live-adapter plan are in `../BACKEND-FEASIBILITY.md`.

## Stage 3: the track stream (track v2, fixture-backed)

The design is in `../docs/stage3-backend.md`. **v1 is unchanged:** `API_VERSION` stays `1`.

Stage 3 data travels on a second stream with its own version, `epoch` and `seq`, so v1 clients never see it:
- `track.ts`: districts, milestones, messages (`chat` with the owner, `team` between units), media references,
  shipped items, pause requests, and `feeds`;
- `track-protocol.ts`: `track-hello`, `track-snapshot`, `track-resumed`, `track-events`, and the one new command,
  `talk.send`;
- `track-client.ts`: `TrackStore`, with the same sync guarantees as `ClientStore`;
- `rundown.ts`: `composeRundown`.

```ts
import { TrackStore } from '../api/track-client.js';
import { handleTrackMessage } from '../server/track-adapter.js';
import { createFixtureTrackBackend } from '../server/track-fixtures.js'; // FIXTURE data

const track = createFixtureTrackBackend(() => backend.snapshot()); // the v1 fixture backend above
const tstore = new TrackStore({
  send: (msg) => void handleTrackMessage(track, msg).then((out) => out.forEach((m) => tstore.receive(m))),
  onChange: (state, status) => renderTrack(state, status),
});
track.subscribeTrack((env) => tstore.receive({ type: 'track-events', events: [env] }));
tstore.connect();
```

- **Feeds.** `feeds.<kind> === false` means "not in the feed yet": say so, and never read an empty list as "none".
  Against an office without the track stream, `track-hello` gets the v1 `{ type: 'error', code: 'invalid-message' }`.
  In that case, Stage 3 data is not available.
- **Talk.** Send `{ type: 'track-command', id, command: { type: 'talk.send', target, text } }`, where `target` is
  `{ kind: 'worker', workerId }` or `{ kind: 'district', districtId }`.
  - The Chief is a unit: pick it with `chiefsOf(snapshot, district)`.
  - The answer is `track-command-result`, with `delivered` and `refused` (each refusal has a code and plain words).
  - Only `idle` and `done` units take a message (`talkRefusal`). A message is posted only when something was
    delivered.
  - Show every refusal. Never show an unsent message as sent.
- **Pause and Resume** stay the v1 commands. `pausing` lists units that were paused mid-turn and will pause when their
  turn ends. Show "pausing after this turn", not `paused`.
- **Threads and the team channel:**
  - `threadWith(track, target)` is the owner's thread with a unit or district;
  - the team channel is `messages` with `channel === 'team'`;
  - `lastMessageOf(track, workerId)` gives the last message and its time.
- **Progress:**
  - a task's progress is v1 `task.progress`;
  - a project's progress is `milestoneProgress(milestone, snapshot)`. `missing` counts tasks not in the feed.
- **Media:** `url` is `null` (not served yet) or a same-origin `/api/icathos/media/<id>` path. Nothing else is
  accepted. Show the title, kind and role when there's no URL.
- **Rundown:**
  - call `composeRundown({ kind: 'morning' | 'evening', snapshot, track, nowMs, timeZone })`;
  - the morning window starts at 18:00 the day before, in the owner's zone, and the evening one at local midnight;
  - show `unknowns` as written.
- **Stand-ups (track v2):** a gathering of named units at a district's war table.
  - **Real sources only.** In the office, the one source is the meeting room: a meeting a person called, with
    declared seats and a status. It isn't wired to Icathos yet, so a live office's `feeds.standups` is not
    `true`. Nothing makes a stand-up from a clock or a schedule.
  - **Call `standUpsNow(track, district)`.**
    - `not-in-feed`: draw no gathering, and never guess one.
    - `known`: draw the `running` stand-ups. Each one's `seats` lists who sits at the table, head first, with their
      `part`.
  - **`standUpOf(track, workerId)`** is the running stand-up a unit sits at, or `null`.
  - **Records are true or refused.** A record is refused if it is running but has an end time, finished without
    one, has no seats, ends before it starts, or has a round outside its count.
  - **Versioning:** `feeds.standups` is optional, so feeds written for track v1 still type-check and read as "not
    in the feed". **`TRACK_VERSION` is now 2**, because a track-v1 reducer would throw on the new events. Compare
    against the constant, not a literal.

## Stage 4: the approvals stream (API v2, part 1: contract and fixtures only)

The design is `../docs/stage4-plan.md`, section 1.6. **v1 and the track are unchanged:** `API_VERSION` stays `1`
and `TRACK_VERSION` stays `2`. Approvals are a third stream with its own `APPROVALS_VERSION`, `epoch` and `seq`.

- `approvals.ts`: the `Approval` read model, the events `approval.upsert` and `approval.remove`, the reducer
  `applyApprovalEvent`, `approvalProblem`, and the tray helpers `mergeBlockers` and `trayOrder`;
- `approvals-protocol.ts`: `approvals-hello`, `approvals-snapshot`, `approvals-resumed`, `approvals-events`,
  `approval-command` and `approval-command-result`, the four commands, `parseApprovalCommand` and `approvalRefusal`;
- `../server/approvals-adapter.ts`: `handleApprovalsMessage` and the FAKE `FakeApprovalsBackend`;
- `../server/fixtures.ts`: `FIXTURE_APPROVALS` and `createFixtureApprovalsBackend()` (FIXTURE data, on `example/fixture`).

**Nothing executes.** No adapter in this build merges, holds, releases or sends anything. Every valid command is
refused by `approvalRefusal` or answered `not-available`. Running them needs the owner check and the desktop-only
route (S4-M4) and the owner's merge service (S4-M3).

- **Kinds.** `pr` carries `repo`, `pr` and the full 40-character `headSha`. `decision` and `spend` carry none of
  them, have no verdict or merge order, and are read-only in Stage 4: show them and link out (`link` is only ever a
  GitHub pull request or issue page).
- **True records only.** `applyApprovalEvent` throws on a record `approvalProblem` refuses:
  - a review or checks of another commit than the head;
  - a verdict its reviews don't support (`approve` needs `needed` approvals and no `changes`);
  - `passing` checks with a failure;
  - more than 12 owner-only reasons, or one over 300 characters.
- **Not in the feed.** `inFeed: false` means approvals aren't reported. Say so, and never read the empty list as
  "nothing waiting". Against an office without this stream, `approvals-hello` gets the v1 `invalid-message`
  error.
- **The commands** go as `{ type: 'approval-command', id, command }`:
  - `approval.merge`: `{ approvalId, repo, pr, headSha, method: 'squash', confirm, ownerOnlyConfirm }`.
    - `confirm` is what the owner typed: the PR number, with or without `#`.
    - When `ownerOnly` is not empty, `ownerOnlyConfirm` must be exactly `OWNER_ONLY_CONFIRM`.
  - `approval.ask-changes`: `{ approvalId, repo, pr, headSha, text }`, for the author worker.
  - `approval.hold`: `{ approvalId, reason }`.
  - `approval.release`: `{ approvalId }`.
- **Refusals.** Each one has a `code`, plain words and `reasons`:
  - `changed`: the repo, PR or head differs from the card. Say "changed since you looked".
  - `confirm-mismatch`, `held`, `not-mergeable` (every blocker listed), `invalid-transition`, `unknown-approval`,
    `not-owner`, `not-available`.
  - Show every refusal. The tray can call `approvalRefusal` and `mergeBlockers` to disable a button for the
    same reason the server would refuse, but the office runs every check again, against GitHub, on the click.
