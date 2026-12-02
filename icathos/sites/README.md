# Icathos Sites (Stage 4: S4-D1 read-only status, S4-D2 the deploy runner)

**Owner: the Backend desk.** The design is `../docs/stage4-plan.md`, section 4. This folder holds the site
recipes, the read-only status the Sites panel (`../panels/sites/`) shows, and the deploy runner.

## The deploy runner (S4-D2): only on the owner's click

`runner.ts` `deploy(recipe, local, request, deps)` runs one site's recipe **once, because the owner clicked
Deploy** (or Deploy web only). Merging it needs Sky's OK.
- **No click, no deploy.** It needs the owner's typed confirmation ("<site> <short commit>", the owner route's
  rule). The owner check, desktop-only and the desktop proof are the route's (S4-M4). Nothing schedules, retries
  or starts a deploy by itself.
- **The order of a run:**
  1. the folder isn't held by an Expo preview server (named, never stopped);
  2. main, fast-forward, from a clean folder, exactly the confirmed commit;
  3. what goes live (the state file, git), and migrations need their second confirmation and the password *now*;
  4. `npm ci` only when the package lock changed;
  5. wrangler is signed in to the office's Cloudflare account;
  6. **the rollback point of every part it will deploy, recorded before anything changes** (no point, no deploy);
  7. the recipe's steps in its order: migrations, the API deploy (with `--keep-vars`), its live checks, the web
     build and its two build checks (below), the web deploy, its live checks;
  8. the record.
- **Re-checked at the effect, not just at the click.** A run can last many minutes (an install up to 15, a build up
  to 10), so right before each changing step (the install, the rollback points, the migrations, each build, each
  deploy) it asks again:
  - the owner route's own rule (`request.recheck()`, wired to fuzyb/agent-office#63's `ownerGate` and `fromDesktop`);
  - that the folder is still exactly the confirmed commit, with nothing uncommitted;
  - that a record line can be written.

  Then it asks the owner rule once more, with nothing awaited before the step starts. After each deploy it checks the
  commit again, because the upload reads the folder too. Any failure stops the run before the next change, saying
  what this run already changed and offering Roll back for what went live.
- **A change that already happened is never hidden.** If the record can't be written after a program ran, what went
  live (or the migration) is still kept in the result and the state file, the card says the record is incomplete,
  and the run stops before the next change.
- **A failed live check offers Roll back, and never rolls back by itself** (Decision 19). Roll back is S4-D3.
- **The database password** (Decision 17 (a)) is a `DeployPassword`: typed per deploy, put into the migration
  step's environment for that one step, then dropped. It never prints, and it is never written to disk, a log, the
  record, an event or the result. The migration's output is filtered to the script's own lines and scrubbed of it.
- **A clean environment** for every program: an allow-list (PATH, the profile folders wrangler's sign-in lives
  in, temp), never a token, a secret or the office's variables.
- **The run record** is `<Icathos home>/sites/<site>.jsonl` (one JSON line per step: who, the commit, each
  command's exit code and its last scrubbed lines, the rollback points, the new versions, the checks). The lock is
  `<site>.lock` beside it.
- `runner-node.ts` holds the real effects: no shell; npm as Node's own `npm-cli.js` and wrangler as the site's own
  `wrangler.js` (Windows won't start a `.cmd` without a shell); `holders` only lists processes.
- **The tests use a stub git, npm and wrangler and a stub network only** (`../tests/sites/runner.test.ts`).
  `runner-node.test.ts` exercises the lock and files in a throwaway folder and runs only `git --version`.

**Not wired yet:** nothing calls `deploy()`. The owner route still answers `not-available` for `site.deploy`.
Wiring it needs `src/` changes (the route, and a password field in `site.deploy`), which come with their own OK.
When it's wired:
- `recheck` is built from `ownerGate` and `fromDesktop`, exactly as the route itself asks them;
- the route builds the `DeployPassword` straight from the request body and keeps no other copy;
- the request body is never logged or kept. The route's one log line names who asked and the result code, never a
  value.

**The build's two checks** (decision K: they land before the first real deploy). They come from a part's `build`
field in the recipe. Galexii's is the web part's: `apps/web-host/public/_expo`, Expo's web export.
1. **Before the part deploys: the built JavaScript points at the production API** (step 12, as `Update Galexii.ps1`
   lines 251-253 check it).
   - Some `*.js` file under the build folder must contain the origin of the recipe's own API check. The address
     isn't repeated in the recipe.
   - `scanBuilt` reads only plain files under that folder. It never follows a link, and stops at 5,000 files or
     100 MB. File contents never leave it.
   - Not found, or it can't tell: the run stops `failed`, and nothing of that part is deployed. Roll back is offered
     only for a part this run already deployed.
   - The build must also hold **exactly one** entry bundle, `entry-<16 to 64 hex>.js`; none or several stop the run
     the same way.
2. **After the part deploys: its pages load this run's bundle** (step 15). This is the `html-references-bundle` check
   kind.
   - The page must answer 200, and its HTML must load the exact quoted path, `entryUrl` + the entry file. Up to 64 KB
     of the page is read.
   - A page still served from a cache is asked again every 5 s within the check's wait (300 s). Then it's
     `check-failed`, offering Roll back, and nothing rolls back by itself (Decision 19).
   - The read-only status panel has no run. It judges these checks as a 200 and says the bundle is checked only during
     a deploy, so it never claims the bundle matches.

## What reads the status (S4-D1)

| File | What it is |
| --- | --- |
| `runner.ts` | The deploy runner (above). |
| `runner-node.ts` | The runner's real effects (above). |
| `recipes/recipe.ts` | The recipe type: data plus fixed commands (`{ exe, args, cwd }`), never a shell string. `recipeProblems` refuses unknown programs, arguments that aren't plain text, folders outside the site, URLs with a query or credentials, and secret-shaped or machine-local values. |
| `recipes/galexii.ts` | Galexii's recipe, mapped step for step from `Update Galexii.ps1` (read only), with each step's lines and how Icathos's runner differs. |
| `status.ts` | `SiteStatus`, the panel's input; the state-file parser, `judgeCheck`, `redact` and `whereOf`. Pure. |
| `read.ts` | `readSite(recipe, local, deps)`: reads the status on this PC and from the live URLs. Every effect is injected; `nodeDeps()` is the real one. |
| `fixture.ts` | FIXTURE statuses for the panel's preview. The readings are made up. |

## Sky's decisions in Galexii's recipe

From fuzyb/ai-operations-hq#26, comment 7331901325:
- **18, option (b):** the API deploy is `wrangler deploy --env production --keep-vars`, so the dashboard-set plain
  vars survive (step 10).
- **17:** the database password is typed per deploy and held for one step (step 8).
- **19:** a failed live check offers Roll back and never rolls back by itself (steps 11 and 15).
- **20:** Simply Bliss is out of scope, so it has no recipe.

## Public facts only

This repository is public. A recipe holds only what is public anyway: the repository's name, the Worker names
and the live URLs the web app itself calls.

**Kept out of recipes**, and read from the owner's machine at run time as `local` keys:
- the site's folder;
- the deploy state file;
- the Cloudflare account id;
- the database's address.

`parseSiteLocal` takes the folder and the state file as absolute paths. The account and database values are for
S4-D2. A test checks that Galexii's recipe holds no 32-hex id, Windows path, connection string or token.

## What the reader does (read.ts)

- **The deploy state file** is read and never written (at most 64 KB). Only the recipe's keys are read, each in
  its own shape: a commit is 7 to 40 lowercase hex, and a migration has the recipe's digit count. Anything else
  counts as absent and is never passed to git.
- **The site's folder** gets read-only git only: `rev-parse`, `log`, `ls-tree` and `diff --name-only`.
  - Each call is an argument list with no shell, `core.fsmonitor` and hooks off, `--no-ext-diff --no-textconv`,
    no prompt, a timeout, and an environment with no tokens.
  - **Nothing is fetched.** "Waiting" counts against this PC's copy of `origin/main`. The panel says when it was
    last fetched, and that commits pushed since then don't show.
- **The live checks** are the recipe's URLs only. They are GETs with no credentials or cookies; redirects are not
  followed, at most 4 KB of a body is read, and the body is judged, then dropped.
- **Worker versions are always unknown here**, because reading them needs wrangler. The panel says why.
- **Unknown is unknown.** Whatever can't be read says so, with the reason. It is never 0, "up to date" or "up".
- **Commit titles and check details pass through `redact`.** It hides tokens, keys, passwords and URL credentials.

## Commands (from the repository root)

```sh
npx tsc -p icathos/sites/tsconfig.json                          # typecheck (sites and its tests)
node --import tsx --test icathos/tests/sites/*.test.ts          # recipe and reader tests (throwaway git repos, a local server)
```
