# Icathos Sites (Stage 4, S4-D1: read-only)

**Owner: the Backend desk.** The design is `../docs/stage4-plan.md`, section 4. This folder holds the site
recipes and the read-only status the Sites panel (`../panels/sites/`) shows.

## Nothing here deploys

**S4-D1 is read-only.** Nothing in this folder deploys, rolls back, writes, fetches from git, signs in or runs
wrangler. The deploy runner is S4-D2, which needs Sky's OK.

| File | What it is |
| --- | --- |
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
