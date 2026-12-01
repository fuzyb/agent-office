# Icathos API (v1)

**Owner: the Backend desk** (`icathos/api/`, `icathos/server/`, `icathos/tests/backend/`). The Scene desk
consumes this API and never redefines its types. To change a shape, ask the Backend desk, so both sides move in
one PR. Breaking changes bump `API_VERSION`.

## The model in one paragraph

The server holds one authoritative `Snapshot` (workers, tasks, usage), and every change to it is an
`EventEnvelope` with an `epoch` (one server lifetime) and a `seq` that goes up by exactly 1. Clients apply events
through the same `applyEvent` the server uses, so the map and the board can't disagree. When a client
(re)connects, it sends `hello` with its last `{epoch, seq}`. The server answers with the missed events, or with
a fresh snapshot if it no longer has them or has restarted. A fact nobody reported is `null`, never a default.

## Scene integration (browser, with fixtures, today)

```ts
import { ClientStore } from '../api/client.js';
import { describeWindow } from '../api/usage.js';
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
  - **Today** is `usage.today.usedPctOfWeekly`, labelled as "today: N% of weekly". When `partial` is true, show it
    as "≥ N%". When it is `null`, show `unknownReason`.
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
        "baselineObservedAt": "2026-12-01T04:55:00.000Z", "partial": false, "resetCrossed": false, "unknownReason": null
      },
      "staleAfterMs": 600000
    },
    {
      "provider": "codex",
      "session": { "usedPct": null, "resetsAt": null, "observedAt": null, "source": { "kind": "none", "label": "Not reported" } },
      "weekly":  { "usedPct": null, "resetsAt": null, "observedAt": null, "source": { "kind": "none", "label": "Not reported" } },
      "today": {
        "usedPctOfWeekly": null, "dayStart": "2026-12-01T05:00:00.000Z", "timeZone": "America/New_York",
        "baselineObservedAt": null, "partial": false, "resetCrossed": false, "unknownReason": "No weekly reading has been reported."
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
