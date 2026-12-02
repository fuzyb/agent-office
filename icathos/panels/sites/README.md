# Icathos Sites panel (Stage 4, S4-D1: read-only)

One card per website. Each card shows:
- **the live version:** the commit each part last deployed, the Worker, and the database's migrations;
- **what is waiting on main:** commits per part, migrations, and package changes;
- **the live checks.**

A collapsed list shows **how a deploy runs**, step by step, with how Icathos's runner will differ from the
site's script. The layout follows the Approvals screen: a header with Back to map, a list, and a card. It is plain
TypeScript and DOM, with no framework and no new package.

**Owner:** the Panels desk (`icathos/panels/sites/`, tests in `icathos/tests/panels/sites*`). The read model it
shows is the Backend desk's `icathos/sites/` (see its README).

## Read-only: nothing here deploys

- **Deploy and Deploy web only are natively disabled, with the reason shown.** The panel only reads. Deploys
  come with the runner (S4-D2) after Sky's OK.
- **Roll back isn't shown,** because no rollback point is recorded yet.
- **There is no command, network or process code here.** A test checks this.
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
const panel = mountSites(host, { onBack });
panel.update(null);              // nothing read yet: "Sites · not read yet"
panel.update([siteStatus]);      // SiteStatus[] from icathos/sites/read.ts
```

The office doesn't serve site statuses yet. Wiring `readSite` to an office route is a later task.

## The preview

The preview shows **FIXTURE readings only** (`icathos/sites/fixture.ts`), labelled on screen:

| Query | What it shows |
| --- | --- |
| `?fixture=waiting` | work waiting |
| `?fixture=down` | a check down |
| `?fixture=unread` | everything unknown |
| no query | nothing read yet |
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
