# Icathos Sites panel (Stage 4: S4-D1 read, S4-D3 Deploy and Roll back)

One card per website. Each card shows:
- **the live version:** the commit each part last deployed, the Worker, and the database's migrations;
- **what is waiting on main:** commits per part, migrations, and package changes;
- **the live checks;**
- **Deploy, Deploy web only and Roll back** (S4-D3).

A collapsed list shows **how a deploy runs**, step by step, with how Icathos's runner differs from the site's
script. The layout follows the Approvals screen: a header with Back to map, a list, and a card. It is plain
TypeScript and DOM, with no framework and no new package.

**Owner:** the Panels lane (`icathos/panels/sites/`, tests in `icathos/tests/panels/sites*`). The read model and
the runner are the Backend desk's `icathos/sites/`.

## The buttons: the office decides, only its answer counts

- **They send the owner route's commands** (`POST /api/icathos/command`, `client.ts`), through the channel the host
  passes in:
  - `site.deploy {siteId, scope, commit, confirm}`;
  - plus `migrations: {confirm, password}` when migrations wait (decision K's shape, fuzyb/agent-office#81);
  - `site.rollback {siteId, confirm}`.

  The office checks it's the owner, from the desktop app with this office run's proof, and both typed lines.
  **Nothing reads as done unless it answers `ok: true`;** every other answer is shown in its words.
- **What the office answers today:**
  - as on `main`: a deploy without migrations is "not built yet", and a body with `migrations` gets HTTP 400 until
    K merges;
  - Roll back: "not built yet" until its wiring lands (a small follow-up after K);
  - in the desktop app: the shell passes `site.*` on only once its follow-up allows it (Scene's part). Until then
    the shell's refusal is what shows.
- **The confirmation sheet:**
  - **Deploy** names the site, what goes (everything, or the web app only), the commit going live (this PC's
    `main`), what waits, and the migrations. The owner types `<site> <short commit>`, the route's rule.
  - **With migrations waiting** (never on Deploy web only), it also asks for `migrate <site> database` and the
    database password.
  - **Escape** closes the sheet and returns focus to its button.
- **The password** (Decision 17 (a)):
  - It goes in a masked field (`type=password`, no autofill, at most 200 characters).
  - It is read once, into that one request body, and the field is cleared as the sheet sends.
  - It is never kept in the panel's state, the DOM, a record or a log. There's no storage and no `console` here;
    a test checks the source.
  - The screenshot run types a made-up password and checks it is on no page afterwards.
- **Roll back shows only when a rollback point is recorded** (`SiteStatus.rollback`, from the site's run record,
  `rollbackOfferOf` in `icathos/sites/status.ts`).
  - Its sheet lists what would come back (each part's recorded Worker version, and the commits), and says the
    migration the database stays at.
  - The owner types the site's id.
  - **Roll back is only ever offered:** nothing rolls back by itself, and a failed live check after a deploy
    offers it.
- **Off, with the reason, when:**
  - the panel was given no channel;
  - an answer is awaited;
  - `main` is unknown on this PC (nothing can be named to confirm);
  - Deploy web only has no web part.

## Read-only, as before

- **Unknown is said plainly, with the reason.** That covers the Worker version (it needs wrangler), a commit
  this PC's copy doesn't have, an unreadable state file, and a check with no answer. Unknown is never shown as
  "up to date" or "up".
- **No secrets.**
  - Addresses are shown as host and path.
  - Commit titles and check details were already redacted by `icathos/sites`.
  - The screenshot run greps the page for token, key, password, connection-string and 32-hex shapes.
- **Text reaches the DOM through `textContent` only.** Every available control is reachable with Tab, with a
  visible focus ring.

## The input

```ts
const panel = mountSites(host, { onBack, channel: siteChannel(fetch.bind(window)) });
panel.update(null);              // nothing read yet: "Sites · not read yet"
panel.update([siteStatus]);      // SiteStatus[] from icathos/sites (read.ts), with `rollback` from the run record
```

The office doesn't serve site statuses yet. Wiring `readSite` and the run record to an office route is a later task.

## The preview (FIXTURE, labelled on screen)

The readings are FIXTURE (`icathos/sites/fixture.ts`), and **the office's answers are simulated** by a fixture
`fetch`, in the route's words. A foot line says so. Nothing reaches an office.

| Query | What it shows |
| --- | --- |
| `?fixture=waiting` | work and a migration waiting |
| `?fixture=down` | just deployed, a check down: Roll back offered |
| `?fixture=unread` | everything unknown: Deploy off, with why |
| no query | nothing read yet |
| `?office=browser` (default) | the office refuses Deploy and Roll back as desktop only |
| `?office=main` | as on `main`: a deploy is "not built yet", a body with migrations is HTTP 400 |
| `?office=wired` | once Deploy is wired: a deploy is done (simulated); Roll back is "not built yet" |
| `?channel=none` | no channel: every button off, with why |
| `?steps=open` | the steps list opened |

## Commands (from the repository root)

```sh
npx tsc -p icathos/panels/sites/tsconfig.json                     # typecheck (panel and its tests)
node --import tsx --test icathos/tests/panels/sites.test.ts       # unit tests
npx vite build --config icathos/panels/sites/vite.config.ts       # preview build to icathos/dist/sites-preview
npx vite --config icathos/panels/sites/vite.config.ts             # preview on 127.0.0.1:4810 (ICATHOS_SITES_PORT)
node --import tsx icathos/tests/panels/sites-shots.ts <out> 4811  # screenshots, DOM checks, recording
```

Every screenshot and recorded stretch goes through the recorder guard (`../../tests/panels/capture-guard.ts`). It
refuses unless the page is this run's loopback preview, in a headless browser, with the panel's marker
(`[data-icathos-sites]`). Each run starts with a self-test that the guard refuses everything else.
