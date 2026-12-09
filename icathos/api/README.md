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

## Stage 4: approvals (API v2, fixture-backed)

The design is §1.6 of `../docs/stage4-plan.md` (S4-M2), with Sky's approved defaults (fuzyb/ai-operations-hq#26
7331901325). **API v2 is v1 plus this approvals stream.** v1 (`API_VERSION` 1) and the track stream are unchanged.

- **The files:**
  - `approvals.ts` has the `Approval` read model, the `approval.upsert` and `approval.remove` events, the reducer
    `applyApprovalEvent`, `approvalProblem`, and `trayView`;
  - `approvals-protocol.ts` has the four commands, `parseApprovalCommand`, `checkApprovalCommand`, and the
    stream's own messages (`approvals-hello` with `apiVersion: 2`, and so on);
  - the fixtures are in `../server/fixtures.ts`: `createFixtureApprovals()` and `answerFixtureApprovalCommand()`.
- **Kinds:** `pr` is a pull request whose QA is ready with a review that counts at its exact head. `decision` and
  `spend` are read only in Stage 4: no merge, ask, hold or release (`read-only`). `inFeed: false` means "not in
  the feed yet"; never read it as "none".
- **Records are true or refused.** `approvalProblem` checks every field: the kind and id; a PR's repository,
  number and full head; the reason lists; a verdict's state and each review (`reviewer`, `provider`, an ISO `at`);
  the checks state; the merge order; a hold's `by` and ISO `at`; the media ids; the source; and an ISO `updatedAt`.
- **The commands are contract and validation only. Nothing in `icathos/` executes them;** the office does, in
  S4-M4. They are:
  - `approval.merge {repo, pr, headSha, method: 'squash', confirm, ownerOnlyConfirm}`;
  - `approval.ask-changes {approvalId, text}`;
  - `approval.hold {approvalId, reason}`;
  - `approval.release {approvalId}`.
- **`checkApprovalCommand` applies the office's rules in order:**
  - the card exists;
  - only a PR card is acted on (`not-mergeable` for a merge or ask, `read-only` for a hold or release);
  - the head hasn't moved (`head-moved` means "changed since you looked");
  - it isn't on hold;
  - it has an approving verdict and passing checks (`not-ready`, which the office would refuse too);
  - `confirm` is the PR number as typed;
  - an owner-only card needs `ownerOnlyConfirm` to be exactly `OWNER_ONLY_CONFIRM`;
  - a card is held once and released once.
- **The fixtures** refuse a broken command with its rule, and answer a valid one `not-available`. Show both.

## Stage 4: the usage ledger (ledger v1, fixture-backed)

The design is §2 of `../docs/stage4-plan.md` (S4-L3). **v1 is unchanged.** The ledger is part of API v2, as its own
versioned message pair (like the approvals stream),
`ledger-get {id, ledgerVersion: 1, period}` → `ledger-view {id, view}` (or `ledger-error`), which a v1 client never sees.

- **The files:** `usage.ts` has `LedgerTurn`, `computeLedgerView`, `ledgerWindow` and the messages;
  `../server/ledger.ts` turns the office's per-turn records into `LedgerTurn`s and answers `ledger-get`;
  `../server/ledger-fixtures.ts` has FIXTURE records and `createFixtureLedgerSource()`.
- **The periods,** per provider (Claude, then Codex):
  - `today`: since local midnight in the owner's zone;
  - `session`: the current 5-hour window, from its reported reset time minus 5 hours;
  - `weekly`: the current weekly window, from its reset time minus 7 days.

  Without a reset time, or once it has passed, the window is unknown, and `rows` is `null` with the reason.
- **The rows:** totals, then by task. "Turns without a task" (L-2) is shown apart, and so are turns whose task the
  office couldn't tell. Each district has its own rows too, for the Weekly tab. A turn counts in the period it ended in.
- **Unknown stays unknown (L-3):**
  - unmeasured tokens and missing costs are left out of a sum and counted (`tokensUnknownTurns`,
    `costUnknownTurns`), so the sum is shown as a lower bound;
  - turns none of which was measured give `null`, never 0;
  - Codex cost is `null` ("not reported");
  - `partial` means the records start after the window does;
  - no records in the feed gives `rows: null` ("not in the feed yet").
- **The plan figure** beside the rows is `describeToday` (today) or `describeWindow` (session, weekly) of the v1
  readings. It's never split per task.
- **One window per provider:** the windows come from that provider's single v1 reading. A second account on the
  same provider whose window resets at another time has its turns placed in the first account's window, until
  readings are per account.
- **`limit` outcomes:** `TurnOutcome` has `limit` (the plan's), but the office doesn't write it yet. Don't promise
  "limit" rows until it does.
- **The office's record shape** is mirrored, types only, in `../server/ledger-records.ts` (TEMPORARY, until
  fuzyb/agent-office#61 merges).

## Terminals and hiring (PR-A contract)

Owner approval: fuzyb/ai-operations-hq#26 7525944197; fixture refusal path:
fuzyb/ai-operations-hq#26 7527227505. Contracts only; office routes and UI follow separately.

- worker.hire has exact keys {type, floorId, brief, provider?, model?, effort?, role?, name?, worktree?}.
  floorId is 1–64 ASCII id characters (letters, digits, dot, underscore, colon, hyphen; starts alphanumeric;
  no double dots). brief is 1–4000 UTF-16 units before cleaning, normalised with the office's cleanText
  rules (CRLF to LF, controls except tab/LF stripped, trimmed, nonempty afterward).
  Provider/effort use the office enumerations; model ≤200, role ≤200, name ≤200 UTF-16 units,
  nonblank and without controls. The office further validates names, roles and floor/provider availability.
  Optional fields may be omitted; supplied nulls are refused. worktree is boolean; omitted means office default.
  No kind is accepted: hiring always creates an agent. No caller-selected desk or cleanup.
- worker.send-home stays exactly {type, workerId}; cleanup is keep in the office.
  An extra cleanup field is refused.
- The fixture adapter answers hire with not-available, without emitting an event or changing its snapshot.

terminal.ts exports TerminalFrame, TerminalState, TerminalClosed, Run, and their parseTerminalFrame,
parseTerminalState, parseTerminalClosed validators (detached value or null).
parseTerminalEvent(eventName, jsonData) returns {type:'frame',frame}, {type:'state',state},
{type:'closed',closed}, or null for unknown/malformed events. SSE comments are handled by the transport.

- frame data is the office snapshotScreen shape: {cols, rows, lines: {[row]: Run[]}, full, cursor:[x,y]}.
  Rows 1–200, columns 1–400; canonical row keys in range; a full frame includes every row.
  Diffs contain just changed rows. Cursor y is within the viewport; x may equal cols for a pending wrap.
  A Run is [text, foreground, background, flags]: colors are -1 (default), 0–255 (palette),
  or 0x1000000 | rgb; flags are bold=1, inverse=2, dim=4.
  At most cols runs per row, with at most cols×32 UTF-16 units of row text to allow combining/astral
  characters without treating string length as cell width. Control/escape bytes are refused.
  Empty row arrays are valid. Cells must be drawn with textContent, never HTML or PTY replay.
- state data is exactly {status, kind, paused, name, modes:{applicationCursor, bracketedPaste}}.
  Status is the office's starting|idle|working|needs_input|done|exited|offline, kind is agent|shell,
  paused and both modes are booleans. Name is nonblank, ≤512 UTF-16 units, without controls.
- closed data is exactly {code}: gone|not-owner|desktop-only|expired|replaced|offline.
  The UI reconnects on expired. No terminal scrollback or resizing is part of this contract.
- Known event JSON is capped at 16 Mi UTF-16 units before parsing; dimensions and nested arrays have
  independent caps. All terminal objects require exact keys. The transport must enforce its streaming
  buffer cap before calling the parser.

Live terminal access requires the named owner and desktop proof for agents and shells, rechecked by
the office. Input is separate from Command: exact {workerId,data}, 1–4096 UTF-16 units without
lone surrogates, body ≤8 KiB. Control characters are allowed in input. The office requires an open stream
and refuses paused idle/done agents; paused working/needs_input agents may receive input.

HireResult is the live HTTP answer: {ok:true,worker:{id,name}} or {ok:false,code,message}.
parseHireResult checks exact keys and bounded strings and returns a detached value or null.
It is separate from the fixture stream CommandResult: hiring has no stream sequence, and the
fixture adapter always refuses it. The map waits for the feed to report the returned worker.
