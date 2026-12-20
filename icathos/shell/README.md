# Icathos desktop shell (Electron)

A thin Electron main process that opens one window on the renderer bundle (`icathos/dist/renderer`, built
from `icathos/scene`) and guards it. Every decision is in a pure, tested module:

| File | What it decides |
| --- | --- |
| `security.ts` | The window's `webPreferences`, the CSP, the app origin (`icathos://app`). |
| `protocol.ts` | Which file an `icathos://app/...` URL serves. Never anything outside the bundle, and only known types. |
| `ipc.ts` | The IPC channels: `icathos:command` (four unit commands, validated, from the app's own page only) and `icathos:app-ready` (no payload: the launcher's ready line, written once). |
| `backend.ts` | How the backend is started: on the host's Node, never on Electron's executable. |
| `office.ts` | Live data: which office (loopback only), which read-only routes reach it (the terminal stream with the desktop proof), the two writes (the command route and the terminal input) and what they carry (the desktop proof's file too), what the app gets back, and the sign-in window's rules. |
| `app-protocol.ts` | The `icathos://app` callback: an exactly allowed office request goes to the office, and everything else is a bundle file or a 404. It's pure, with the office fetch injected, so it's tested without Electron. |
| `main.ts` | Wires them to Electron. |
| `preload.cts` | Exposes `window.icathos.command()` and `window.icathos.appReady()`, and nothing else. |

## Security

- **The renderer:**
  - it is sandboxed (`app.enableSandbox()` and `sandbox: true`), with `contextIsolation: true`;
  - `nodeIntegration` is off in the page, workers and subframes;
  - `webSecurity` stays on, and there are no webviews.
- **No leaving the app:**
  - new windows are denied;
  - navigation and redirects away from `icathos://app` are blocked;
  - every permission request and check is denied.
- **A strict CSP** on every response:
  - `'self'` only, with no eval, no remote origins, no plugins and no framing;
  - `nosniff`.
- **Narrow IPC:** the preload exposes one function. The main process checks every message:
  - the sender is the app page;
  - the payload is one of `talk`, `assign`, `pause` or `send-home`, with no extra fields;
  - ids are bounded and text is limited to 4,000 characters.
- **No shell or filesystem access** reaches the page.
- **The IPC's four unit commands answer "not available yet".** The app doesn't use them: Talk, Pause and Resume go to the office's command route through the app's own origin (see "The one write" below).
- **The backend** runs as a separate process on the host's Node (26.13.1 here), never inside Electron:
  - never Electron's own executable;
  - `ELECTRON_*` variables are stripped from its environment.

  The shell loads no host-native module (`node-pty` and the like), so it needs no rebuild tools. It starts no backend until `ICATHOS_BACKEND_ENTRY` names one.

## Live data and the office sign-in (owner 7329984854, option (a))

With `ICATHOS_OFFICE_URL` set, the app reads that Agent Office's read-only observer on its own origin, the same way it does in a browser behind the renderer's dev proxy.

**Which office:** only a loopback one, `http(s)://127.0.0.1` or `http(s)://localhost`, with an optional port and nothing else. Any other value is refused, and the app shows its labelled fixture.

**What passes through (reads):** exactly `GET /api/observer`, `GET /api/whoami`, `GET /api/icathos/sites`, `GET /api/icathos/hiring` and `GET /api/icathos/terminal?worker=<id>`, from `icathos://app` only. (The two writes are below.) It's decided on the **literal URL the callback sees, before any decoding or normalising**, so nothing refused is ever fetched:
- **The path** is exactly one of these: no dot segments, no encoded characters, no trailing slash, no fragment.
- **`/api/whoami`, `/api/icathos/sites` and `/api/icathos/hiring`** take no query at all, not even an empty one.
- **`/api/observer`** takes no query, or exactly one literal `resume=<value>`. No other key, no encoded key, no duplicate, no empty or malformed value. The value may be percent-encoded, and it decodes to the office's `<epoch>:<seq>` form.
- **`/api/icathos/terminal`** takes exactly one literal `worker=<id>`, and never no query: an id of 1 to 64 letters, digits and `._:-`, starting with a letter or digit, with nothing percent-encoded. No other key, no second key.
- **Everything refused** is answered locally (404).
- The app's request passes on only its `Accept` header. The terminal stream alone is also sent with `x-icathos: 1`, the office's own Origin and this run's desktop proof (see "The terminal" below); no other read reads the proof.
- The office's answer reaches the app as it streams (the scheme is registered with `stream: true`), with only `content-type`, `cache-control: no-store` and `nosniff`. Never `Set-Cookie`.

**The sign-in window:** when the shell isn't signed in to that office, it opens a window on the office's own `/login` page.
- It's sandboxed and isolated, with no preload, so the office page can reach nothing of the shell.
- It may navigate only to that page.
- It closes as soon as `/api/whoami` answers 200, and then the app reloads and reads live data.

**The session cookie** stays in the main process's Electron session store.
- The office sets it, and it's HttpOnly, in the sign-in window.
- The main process sends it with its own requests to the office.
- It's never handed to the app page, never put in the IPC, never logged, and never written anywhere else.

`tests/shell/office.test.ts` and `office-literal.test.ts` hold each rule. The literal test drives the actual protocol callback with an injected office fetch, and checks zero fetches for every refusal.

## The one write: Talk, Pause, Resume and the Approvals tray (Sky, fuzyb/ai-operations-hq#26 7340653569 and 7340781547)

The app's Talk, Pause and Resume, and the Approvals tray's buttons, go to the office's command route, `POST /api/icathos/command` (`office.ts` `commandRoute` and `commandBodyProblem`, `app-protocol.ts`). Nothing else is written: no other route or method.

**What passes:** decided on the **literal URL first**, then the app's headers, then the body, all before anything is sent.
- **The URL** is exactly `icathos://app/api/icathos/command`: no query (not even `?`), no fragment, no trailing slash, no other spelling. Anything else isn't this route: it falls through to the bundle, a 404.
- **At that URL**, the shell answers locally, sending nothing, unless all of these hold:
  - the method is `POST` (else 405);
  - `content-type` is `application/json` (with at most `; charset=utf-8`; else 415);
  - `x-icathos` is `1` (else 403);
  - the body is at most 8 KiB (the office's own limit; else 413, read no further) and UTF-8;
  - it is a JSON object whose `type` is one the app sends today (else 400): `talk.send`, `worker.talk`, `worker.pause` and `worker.resume` (the panels), and `approval.merge`, `approval.ask-changes`, `approval.hold` and `approval.release` (the Approvals tray), `app.update` (S4-U2), `site.deploy` and `site.rollback` (the Sites panel, S4-D2 and S4-D3), and `worker.hire` and `worker.send-home` (terminals and hiring PR-B: an agent only, and the worktree always kept): each desktop only, with its typed confirmation, and the office decides. A `site.deploy` may carry the database password for that one deploy (Decision 17 (a)). It travels only in the body's exact text: the shell forwards it as it came, and never logs, keeps or echoes it. Until the rollback wiring lands, the office answers `site.rollback` "not built yet", and the shell passes that answer on as it is.
- **No office set** (`ICATHOS_OFFICE_URL`): the shell answers in the route's own refusal shape, "This desktop app isn't connected to an office (ICATHOS_OFFICE_URL isn't set), so nothing was sent.", and sends nothing.

**What the office gets:** the body's exact text, with only the shell's own headers (`commandRequestHeaders`):
- `content-type: application/json`, `x-icathos: 1` and `accept: application/json`;
- `origin: <the office's own origin>`, for the route's same-origin check (checked live: Electron's main-process `session.fetch` sends it as set);
- this office run's **desktop proof** in `x-icathos-desktop-proof`, when the shell can read it.

Nothing of the app's request is passed on: not its Cookie, Authorization, Origin, or a proof header of its own. The session's sign-in is added by Electron's session, as for the reads.

**The answer** reaches the app with its status and body, and only the allowlisted headers. The office's refusals (busy, paused, the owner gate's 403, the rate limit) reach the panels as they are, and the panels say them in the office's words. An unreachable office is a 502 with no detail.

**The desktop proof** (fuzyb/agent-office#63, `src/server/desktop-proof.ts`):
- **Where:** `<office data folder>/desktop-proof.key`. The data folder is `ICATHOS_OFFICE_DATA_DIR` when set (an absolute path; a relative one sends no proof), else the office's own default, `<AGENT_OFFICE_HOME or ~/agent-office>/.agent-office`.
- **How it's read:** in the main process, fresh for each command (the office writes a new key at every start). It must be a regular file of at most 1 KiB holding one base64url key; anything else is no proof.
- **Without a proof,** the command still goes, and the office refuses its desktop-only commands (a merge), saying so.
- **Where it never goes:** not to the app, the preload, the IPC, a log, a test or any evidence. `tests/shell/command-forward.test.ts` uses a fixed placeholder, and checks that no renderer file names the proof.

`tests/shell/command-forward.test.ts` holds each rule. It drives the actual protocol callback with injected office calls, and checks **zero office requests** for every refused variant (path, method, content type, `x-icathos`, size, encoding, JSON shape, type, no office), and exactly one, with exactly those headers and that body, for each allowed command.

## The terminal and the hiring read (terminals and hiring PR-D; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197)

The office's routes are PR-C (fuzyb/agent-office#98) and PR-B: each answers only the named owner, and the terminal's two and the hire only from the desktop app.

- **The hiring read**, `GET /api/icathos/hiring`: like the Sites read. The exact URL, no query, the app's `Accept` only, no proof.
- **The terminal stream**, `GET /api/icathos/terminal?worker=<id>` (the literal rules are above): an event stream of the office's own screen frames, never the raw terminal bytes. Besides the app's `Accept`, the shell sends `x-icathos: 1`, the office's own Origin and this run's desktop proof, read in the main process for that request (`readRequestHeaders`). Nothing of the app's own request is passed on. When the app stops reading (it closes a terminal), the answer stream it was reading is the office's own, so cancelling it ends the office request too (`terminal-forward.test.ts` shows a real loopback server see it close).
- **The terminal input**, `POST /api/icathos/terminal/input`: the second write. Everything about the command route above holds for it (the literal URL, `POST`, JSON, `x-icathos: 1`, at most 8 KiB of UTF-8, the shell's own headers with the proof, no office: answered locally), and its body has its own exact shape (`terminalInputProblem`): a JSON object with exactly `workerId` (the same id rule) and `data`, 1 to 4096 characters of well-formed text. Control characters are allowed: it's a terminal. A command's body at this URL, or this body at the command URL, is refused (400).

`tests/shell/terminal-forward.test.ts` and `hiring-forward.test.ts` hold each rule, with zero office requests (and no proof read) for every refused variant.

## The renderer's `app.ready`, for the launcher's health gate (S4-U2)

The plan (`icathos/docs/stage4-plan.md` §3.2): "the renderer sends `app.ready` over IPC after its first live snapshot". The launcher stub's health gate (fuzyb/agent-office#76) waits for the shell to say so on its stdout.

- **The renderer** (`scene/app-ready.ts`, called from `scene/main.ts`) calls `window.icathos.appReady()` once:
  - when the feed is the office's (live mode), its status is exactly `live`, and it has a snapshot;
  - never for the fixture feed;
  - never in a browser, where there is no such door.
- **The preload's `appReady()`** takes no argument and invokes `icathos:app-ready` with no payload.
- **The main process** (`ipc.ts` `createAppReady`) writes the line `ICATHOS_APP_READY` on its stdout:
  - once per shell run;
  - for the app's own page only;
  - nothing else ever goes to stdout or stderr from `main.ts` (a test holds it to that one write).
- `tests/shell/app-ready.test.ts` and `tests/scene/app-ready.test.ts` hold each rule.

**The edge case:** a shell that isn't signed in to its office shows the fixture (with the sign-in window), so it sends no `app.ready` until it is signed in and live. That is by design: only the office's own state counts as ready. A gated start with an expired sign-in would therefore roll back after the gate's 90 s.

## Install (owner-run) and use

`electron` 45.5.0 is pinned exactly in `icathos/package.json` (Sky's approval: fuzyb/ai-operations-hq#26,
7319329326). It is the only package in that manifest; everything else comes from the repository's own
`node_modules`. The owner runs the install, which downloads the Electron binary (about 100 MB) from GitHub
releases and writes `icathos/package-lock.json`:

```powershell
cd <agent-office>\icathos
npm install --save-dev --save-exact electron@45.5.0
```

Then, in `icathos/`:

```powershell
npm run build     # the renderer (Vite) and this shell (tsc)
npm start         # electron .
```

Before the install, everything but `main.ts` and `preload.cts` is typechecked and tested:
`npx tsc -p icathos/tests/shell/tsconfig.json` and `node --import tsx --test icathos/tests/shell/*.test.ts`
from the repository root. After it, `npx tsc -p icathos/shell/tsconfig.json` checks those two as well.

## Launcher lifecycle (L2)

The main process reserves stdout for `ICATHOS_BACKEND_PID <pid>` (immediately after spawn)
and the existing `ICATHOS_APP_READY` report. Diagnostics go to stderr. A lost single-instance
lock returns before startup is registered. The desktop proof and forward allowlist stay in the main process.

With `ICATHOS_LAUNCHER_HOME`, backend output is piped into `logs/office.log` under that home,
redacted using a local copy of the launcher rules, capped at 1 MiB with one rotated file.
Overlong lines are discarded; private-key blocks are suppressed across lines. Without a launcher
home the developer backend keeps inherited output. The private parent stdin accepts only
`ICATHOS_FOCUS` and `ICATHOS_QUIT_FOR_UPDATE` as exact LF or CRLF lines, at most 64 bytes;
partial, oversized and decorated lines do nothing. Quit closes windows and stops only the shell's own backend.
The shell reads these lines from fd 0 itself (`openLifecycleInput`): in Electron's main process on Windows,
`process.stdin` is a placeholder with no fd that ends at once, so the lines never reached it.
No IPC or network route reaches these commands.

A regular, non-symlink `banner.json` of at most 2 KiB with `{text, at}` is read with a bounded
descriptor read, shown in a native message box, then renamed to `banner.consumed.json`.
Invalid banners are ignored. A consumed banner is not shown on the next start.

Checks: `node --import tsx --test icathos/tests/shell/lifecycle.test.ts`.

## Closing the window keeps the office running (`background.ts`)

The office is this shell's own child, and on Windows every worker's terminal runs inside it. Closing the window
used to quit the app, which stopped the office, and with it the Chief and every worker, until Icathos was opened
again. Now, while the shell runs an office of its own, closing the window leaves the app running behind a **tray
icon** (the office's own Icathos icon), and the office and its workers keep working. The first close of a run says
so in a notification.

- **Open Icathos** (the tray's menu, a click on the icon, or opening Icathos again) opens a new window on the
  running office. The launcher's `ICATHOS_FOCUS` does the same.
- **Quit Icathos (stops the office and its workers)** in the tray's menu is the way to stop it. `ICATHOS_QUIT_FOR_UPDATE`
  still quits at once, so *Update & restart* works as before.
- Closing the window quits as it always did when there is nothing to keep: the app attached to an office that runs
  elsewhere, its own office is down for good (below), or the tray icon couldn't be shown (no way back or out).

**When the office stops by itself** (`createOfficeWatch`), the window is usually closed, so it can't end silently:

- **A crash** (any exit but 0, after it started): the shell starts the office again after 3 seconds, with a notice by
  the tray icon. Its workers come back with it, but a turn that was under way was cut off. At most 3 restarts in
  10 minutes: a fourth stop in that time is down for good. Closing the window while a restart waits doesn't cancel it.
- **Down for good**: the office couldn't start at all (a spawn `error` with no `exit`), it closed itself (exit 0),
  or it kept crashing. The tray icon goes, since it promised a running office, and a window (a new one if none is
  open) says what happened. Closing that window quits. Open Icathos again to start the office.
- Each restart and each down-for-good writes one fixed `[icathos] …` line to the launcher's `logs/office.log`.

Nothing new is written to stdout or stderr. Checks: `node --import tsx --test icathos/tests/shell/background.test.ts`.
