# Icathos desktop shell (Electron)

A thin Electron main process that opens one window on the renderer bundle (`icathos/dist/renderer`, built
from `icathos/scene`) and guards it. Every decision is in a pure, tested module:

| File | What it decides |
| --- | --- |
| `security.ts` | The window's `webPreferences`, the CSP, the app origin (`icathos://app`). |
| `protocol.ts` | Which file an `icathos://app/...` URL serves. Never anything outside the bundle, and only known types. |
| `ipc.ts` | The one IPC channel (`icathos:command`): four unit commands, validated, from the app's own page only. |
| `backend.ts` | How the backend is started: on the host's Node, never on Electron's executable. |
| `office.ts` | Live data: which office (loopback only), which two read-only routes reach it, what the app gets back, and the sign-in window's rules. |
| `app-protocol.ts` | The `icathos://app` callback: an exactly allowed office request goes to the office, and everything else is a bundle file or a 404. It's pure, with the office fetch injected, so it's tested without Electron. |
| `main.ts` | Wires them to Electron. |
| `preload.cts` | Exposes `window.icathos.command()` and nothing else. |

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
- **Commands answer "not available yet"** until the Backend desk's command contract (`icathos/api`) lands. The unit card shows those buttons disabled, with that reason.
- **The backend** runs as a separate process on the host's Node (26.13.1 here), never inside Electron:
  - never Electron's own executable;
  - `ELECTRON_*` variables are stripped from its environment.

  The shell loads no host-native module (`node-pty` and the like), so it needs no rebuild tools. It starts no backend until `ICATHOS_BACKEND_ENTRY` names one.

## Live data and the office sign-in (owner 7329984854, option (a))

With `ICATHOS_OFFICE_URL` set, the app reads that Agent Office's read-only observer on its own origin, the same way it does in a browser behind the renderer's dev proxy.

**Which office:** only a loopback one, `http(s)://127.0.0.1` or `http(s)://localhost`, with an optional port and nothing else. Any other value is refused, and the app shows its labelled fixture.

**What passes through:** exactly `GET /api/observer` and `GET /api/whoami`, from `icathos://app` only. It's decided on the **literal URL the callback sees, before any decoding or normalising**, so nothing refused is ever fetched:
- **The path** is exactly one of the two: no dot segments, no encoded characters, no trailing slash, no fragment.
- **`/api/whoami`** takes no query at all, not even an empty one.
- **`/api/observer`** takes no query, or exactly one literal `resume=<value>`. No other key, no encoded key, no duplicate, no empty or malformed value. The value may be percent-encoded, and it decodes to the office's `<epoch>:<seq>` form.
- **Everything refused** is answered locally (404).
- The app's request passes on only its `Accept` header.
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
