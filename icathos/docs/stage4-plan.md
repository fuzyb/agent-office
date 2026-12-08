---
task-id: icathos-s4-plan
project: icathos
author: product-architect (Icathos Stage4 Plan, claude)
status: plan, docs only, not approved
written: 2026-12-01
base: fuzyb/agent-office main a3cd7b8
---

# Icathos Stage 4, Run the company: the plan

**Why this exists:** Sky asked for Stage 4 to be planned in parallel with Stage 3 (fuzyb/ai-operations-hq#26, comment 7331457417).
- **Stage 4 delivers:**
  - the Approvals tray, with in-app **Approve and merge**;
  - the **usage ledger**;
  - **Update & Restart**;
  - **website deploys** for Galexii and others;
  - the **switch-over** from Mission Control.
- **Stage 4's gate:** it passes the quality bar and replaces Mission Control, which is kept as the backup.

This document is a plan. It writes no code and approves nothing.

**How to read the labels:**
- **[Decided]** means Sky or the approved spec settled it, with the place cited.
- **[Proposed]** is this plan's recommendation. It is *not approved* until Sky answers the matching decision in §7.
- **[Unknown]** is a fact nobody has checked yet. The plan names who checks it and when.

**Sources:**
- the Icathos spec, approved 2026-12-01 12:14 ET (the Chief's export of the claude.ai artifact, rev 10);
- this repository at `a3cd7b8`;
- Mission Control's code on fuzyb/ai-operations-hq `main` `5833a99` (`tools/mission-control/`);
- the scripts under `F:\Ai-Projects\HQ\`.

Everything was read only. Nothing under `hq-2-rts`, `hq-2-work` or `hq-2-tauri` was run, stopped or edited. Open PRs fuzyb/agent-office#36 and fuzyb/agent-office#37 are **unapproved**. They are cited only where noted.

---

## 0. The question everything else depends on

**Icathos and Mission Control run on different engines today:**
- **Icathos** shows an Agent Office office through the read-only observer (`GET /api/observer`, `src/server/observer.ts`, merged in fuzyb/agent-office#35).
- **Sky's live workers run in Mission Control.** That is the `fuzyb/ai-operations-hq` runtime in `F:\Ai-Projects\HQ\hq-2-rts`. It starts each turn itself (`claude -p …`, `codex app-server`) from `tools/mission-control/agent.mjs`. It keeps its state in `agent.local.runs/`, and its worktrees are in `F:\Ai-Projects\HQ\hq-agent-worktrees\`.
- **Mission Control doesn't run Agent Office or share its data.** It only probes `127.0.0.1:4600/api/health` (`bridge.mjs`).

So Icathos can only replace Mission Control if the workers Sky uses every day run under Icathos's backend.

**[Proposed] Icathos's backend is an Agent Office office**, which is the engine the spec carries over ("Running Claude and Codex workers, worktrees, status hooks: carry over").
- **New work is hired in Icathos.**
- **Mission Control is never stopped for the switch.** Its own workers finish there ("drain"). It stays installed and runnable as the backup.
- **No state is copied** between them (§5).

**The alternative:** Icathos becomes a front end over Mission Control's HTTP API. That means building against the governance repository's runtime. It also means Icathos doesn't get Agent Office's merge/QA engine, which this plan reuses. **Decision 1.**

Everything below assumes the proposal. Where the alternative would change a section, the section says so.

---

## 1. In-app Approve and merge

### 1.1 What exists today

| Where | What it does | Usable as-is for Icathos? |
| --- | --- | --- |
| `src/server/merge/service.ts` `MergeService.attempt()` (:342-493) | The automatic merge, with 14 safeguards (listed in 1.3). Uses `gh-merge.ts` `merge()` with `--match-head-commit`. Never `--admin` or `--auto`. | **No.** It only runs with the operator gate open (`AGENT_OFFICE_AUTOMERGE=enabled`, `merge/gate.ts:6-8`) and a per-repo policy in `approve` or `auto` mode (`active()` :86-93). Sky's own merge must not need the unattended-merge gate. |
| `src/server/merge/service.ts` `approve(n, sha, by)` (:289) | An admin's approval of an exact head, stored in `merge-approvals.json`. | Same gate and policy restriction. |
| `src/server/ws/handlers/github.ts:16-34` `gh.merge` → `src/server/github.ts:346` `GitHub.merge()` | The classic office's "🔀 Merge" dialog. Runs `gh pr merge` with optional `--auto`. | **Never.** No SHA pin, no checks, no governance or money check, no audit line, and no admin check. Icathos must not call it. |
| Mission Control `tools/mission-control/inbox.mjs` `merge()` (:329-349) | Sky's merge. The confirmation is typed (`#<n>`). It re-reads the PR, refuses on blockers (`mergeBlockers` :87-102), then runs `gh pr merge --<method> --match-head-commit`, and writes `merges.local.jsonl`. | **Reference only.** It's a different repository and runtime. Its *owner-merge* semantics are the model for 1.3. |

**Finding F1 (a probable bug, in a GOVERNANCE file).** `src/server/gh-merge.ts:57` checks the base branch with `/^[w./-]{1,100}$/`. The backslash is missing, so only the characters `w . / -` pass, and `main` fails. `diff()` then throws, and every automatic attempt refuses at `service.ts:415`. The tests stub `diff()` (`tests/auto-merge.test.ts:108`), so they don't catch it. `service.ts:238` uses the correct `[\w./-]`. Fixing it is task **S4-M1**, and it needs Sky's OK because the file is GOVERNANCE.

**Finding F2: "tree verified" exists in neither codebase.** The spec lists it among "the same safety checks as today". The closest thing today is the SHA-pinned diff re-read plus `--match-head-commit`. 1.3 defines a tree check that can be tested.

### 1.2 Requirements

Each has an ID, an acceptance condition and its failure cases. **Every one is [Proposed]** until §7 is answered.

| ID | Requirement | Accepted when | Must fail (and be recorded) when |
| --- | --- | --- | --- |
| M-1 | Only the owner can merge, from the desktop app. | An owner session in the Electron shell merges a ready PR. | A member account, a shared-password guest, a browser or phone session, a worker, or a request without the typed confirmation tries it (Decisions 2 and 3). |
| M-2 | It merges exactly the head Sky saw. | The merge uses `--match-head-commit <sha>`, and the SHA is the one on the card. | The head moved after the card was drawn. The card refreshes and says "changed since you looked". |
| M-3 | Every required check passed on that exact commit. | `assess()` says `ready`, and the checks are exact (`gh-checks.ts` `shaChecks(sha, true)`, `head_sha === sha`). | A check is failing, pending or missing. Checks ran on another commit. The repository has no required checks, or CI did not run (Decision 6). |
| M-4 | An independent review of that exact head exists in the office's own records. | At least one `counts` evidence item at `sha` in `qa.json` (two for sensitive changes, `STRICT_REVIEWS`). | No review, a stale review, a review by the author, or only a GitHub review or comment (Decision 5). |
| M-5 | The tree is verified. | **Before:** `compare/{base}...{sha}` reports `behind_by: 0`, so the squash result equals the head's tree. **After:** the merge commit's tree SHA equals the head commit's tree SHA (`git/commits/{sha}`.tree). | **Before:** the branch is behind, and the card says "send back for 'merge main'" (Decision 7). **After:** the trees differ, which records `tree-mismatch` and raises an alert. It never auto-reverts; it offers "open a revert PR". |
| M-6 | Owner-only changes are shown as such and need a second confirmation. | `classify()` `hard` reasons (GOVERNANCE paths, `financialReasons`) are shown in plain words, and the merge needs the typed PR number plus "I'm merging an owner-only change". | Any reserved reason is hidden. A fork PR or an unseen file list (`FILES_SEEN_MAX`) is not merged in the app ("merge on GitHub"). |
| M-7 | One merge at a time; nothing races. | One in-flight merge per repo. A policy change, emergency stop, approval withdrawal or head move during verification voids the attempt (the `moved()` pattern, `service.ts:390-393`). | Two clicks give two merges. A merge goes ahead after Stop. |
| M-8 | Everything is recorded. | Each click, refusal, merge and verification writes an audit line before and after (1.5). The write must succeed before `gh pr merge` runs (`store.ts:214` already throws). | The audit write fails, so no merge happens. |
| M-9 | The emergency stop covers owner merges. | While stopped, the button is disabled with "Emergency stop is on". | Decision 9. |
| M-10 | No secrets. | The office uses Sky's own `gh` sign-in, as `GitHub` does today. No token is read, stored, logged or sent to the renderer. | Any token or cookie reaches the renderer, a log or the audit. |

### 1.3 The flow

**Card → Approve and merge → the same checks → merge → verify → record.**

1. **The card.** The Approvals tray (fuzyb/agent-office#31, `icathos/panels/tray/`) gets approvals from the feed (1.6).
   - It shows the plain summary, the verdict at this head, the checks, the risk (`riskOf`), owner-only reasons, the merge order, and screenshots when Stage 3's media lands.
   - The buttons are **Approve and merge**, **Ask for changes** and **Hold**.
2. **The click.** A confirmation sheet names the repo, the PR, the short head SHA, the method (Decision 4) and the base. Sky types the PR number. Owner-only changes add the second line (M-6).
3. **The command.** The renderer sends `{type:'approval.merge', repo, pr, headSha, method, confirm}` through `window.icathos.command()`.
   - The shell's IPC validates it (`icathos/shell/ipc.ts`; today it allows four unit commands).
   - It forwards to the office over the shell's own signed-in session. That's the fuzyb/agent-office#37 pattern, unapproved: the cookie stays in the main process.
4. **Who.** The office resolves the session's account. It refuses unless the account is the owner (1.4).
5. **The checks.** The office runs a new `OwnerMergeService.merge()`. It reuses the existing safeguards in order and skips only the unattended-merge gate and policy (`active()` steps 1-2). The emergency stop still applies (M-9).
   1. **Duplicates:** not already merged, not in flight (`FloorMergeStore.merged`, `attempts`).
   2. **Revision pin:** take the stop/policy `revision`. Re-check `moved()` after every await.
   3. **Fresh read:** `ops.pull(n)` (`gh-merge.ts:32`). It must be OPEN, not a draft, `head === sha`, not a fork, and the base must be allowed.
   4. **SHA-pinned diff:** `ops.diff(base, sha)`, then `filesOfDiff`, `financialReasons`, `classify()`. That gives the reserved reasons for M-6.
   5. **Login permission:** `ops.canMerge()`.
   6. **Branch protection:** `checks.requiredChecks(base, true)`. An empty or unreadable result is handled per Decision 6.
   7. **GitHub's merge state:** `MERGEABLE` and `CLEAN`. If `BEHIND` or `DIRTY`, refuse and offer **Send back to author**, which uses the existing `requestCorrection`.
   8. **Tree pre-check (M-5):** `behind_by === 0`.
   9. **QA reassess:** `qa.reassess(n)`. It must be `ready`, with exact-commit checks (M-3).
   10. **Review evidence at `sha` (M-4):** two reviews for the strict tier.
   11. **Last look with no await:** `moved()`, the stop is off, the head is unchanged, and the base is still allowed.
   12. **Audit `owner-merging`,** then `ops.merge(n, sha, method)` with `--match-head-commit`.
   13. **Re-read:** the PR must be `MERGED`. Record `mergeCommit`.
   14. **Tree post-check (M-5):** compare the merge commit's tree with the head's tree, and record `tree-verified` or `tree-mismatch`.
6. **Back on screen.** The result returns as `CommandResult` (`ok` with `seq`, or a `code` and plain words). The card moves to Done on the board.
7. **Ask for changes.** Sky types what to change. It is recorded and delivered to the author worker as its next message through the office's existing worker messaging. Talk is Stage 3's command, so this depends on it. The card goes to *Author fixing*.
8. **Hold.** It is recorded with an optional reason. The card stays in the tray under *Held by Sky*, and the board shows it blocked "held by Sky". Releasing the hold is also recorded.

**Under the alternative in Decision 1,** step 5 would instead call Mission Control's `/api` merge, a governance-repo change. The checks would be Mission Control's (`mergeBlockers`), which have no exact-commit checks, review evidence or tree verify.

### 1.4 Who may click

**Today:**
- `meOf()` (`src/server/office/people.ts:12-15`) treats an account with role `admin`, **and any guest on the shared password**, as admin.
- The audit `by` for a guest is the self-asserted `?name=` (`ws/connection.ts:36`).
- Account roles are only `admin` and `member` (`src/shared/protocol/accounts.ts:3`).

**[Proposed]:**
- **The owner** is one named account, picked once by Sky in the office's account settings and stored as `ownerAccountId` in the building config. It is never inferred.
  - Merge, deploy and update commands require `c.accountId === ownerAccountId`.
  - A shared-password guest is refused for these commands even though it counts as admin elsewhere.
  - With no owner set, the buttons say "No owner account is set" and stay disabled.
- **The desktop app only.**
  - These commands are accepted only through the Electron shell's IPC from `icathos://app`.
  - Phone and browser sessions see the same cards, but read-only, with **Hold** and **Ask for changes** allowed (Decision 3).
  - The office can tell the two apart because the shell's office fetch identifies itself with a fixed request header that the office checks together with the session. It guards against web pages, not against local programs (same as Mission Control's `Origin` check). That limit is stated in 1.7.
- **A typed confirmation** for each merge, deploy and update.
- **Workers can't reach it.** Worker hooks use `/hooks/*` with per-worker tokens. They have no web session, and the shell's IPC is not reachable from a worker. A test asserts that the hook routes reject `approval.*`, `site.*` and `app.*` commands.

### 1.5 The audit trail

**[Proposed]** Reuse the floor's append-only `merge-audit.jsonl` (`store.ts:192`, mode 0600) and its `AuditEntry` (`src/shared/protocol/merge.ts:76-87`), with new kinds:

| Kind | Written when | Fields beyond `at, repo, pr, sha, by` |
| --- | --- | --- |
| `owner-approve-click` | the confirmation was accepted | `method`, `source: 'icathos-desktop'` |
| `owner-refused` | any check failed | `reasons[]` (≤12 × 300 characters, as today) |
| `owner-merging` | just before `gh pr merge` | `base`, `requiredChecks[]`, `reviews[]` (reviewer id, provider, verdict, at) |
| `owner-merged` | GitHub reports MERGED | `mergeCommit` |
| `tree-verified` / `tree-mismatch` | after the merge | `headTree`, `mergeTree` |
| `owner-changes-asked` | Ask for changes | `toWorkerId`, `textLength` (the text is in the worker's conversation, not the audit) |
| `owner-hold` / `owner-hold-released` | Hold | `reason?` |

- **`by`** is the owner account's id and its current name, never a self-asserted name.
- **Icathos shows the audit** read-only under the tray, as *Record*.
- **Mission Control's `merges.local.jsonl` stays where it is.** It is not imported or copied (§5).

### 1.6 Approvals in the feed (contract)

- `icathos/api` has no approvals model (`api/protocol.ts:3-6`). The tray uses its own view model (`panels/tray/cards.ts` `ApprovalCard`).
- **[Proposed]** API v2 (Backend desk) adds an `Approval` read model. It is backward compatible, with fixture data first.
  - **Shape:** `{id, kind: 'pr'|'decision'|'spend', repo, pr, headSha, title, summary|null, verdict|null, checks, risk[], ownerOnly[], mergeOrder|null, heldBy|null, media[]}`.
  - **Events:** `approval.upsert` and `approval.remove`.
  - **Commands:** `approval.merge`, `approval.ask-changes`, `approval.hold`, `approval.release`.
- **The source is the office's QA service.** A PR enters the tray when the QA state is `ready` and a review counts at the head.
- The `decision` and `spend` kinds are read-only in Stage 4. They show Chief-recorded questions and link out.

### 1.7 Known limits (said on screen and in the docs)

- **Any program on this PC that can use Sky's `gh` sign-in can merge.** That is true with or without Icathos (Mission Control documents the same limit). GitHub branch protection is the backstop.
- **The desktop-only header** keeps out web pages and phones. It doesn't keep out local programs.

---

## 2. The usage ledger

### 2.1 Where each number comes from (verified in code)

| Number | Claude | Codex |
| --- | --- | --- |
| Tokens per worker session | Transcript tail-read: `src/server/usage.ts` `UsageTracker` (:86-160, `scanTracker` :145). Each assistant line's `message.usage` gives input, output, cache write and cache read, plus `model`. Subagent transcripts are included (:132-142). | Rollout file: `src/server/codex-usage.ts` `CodexUsageReader` (:29-74). The last `token_count`'s `total_token_usage` gives input, cached input, output and reasoning. |
| Cost | **Estimated** from a hard-coded price table (`usage.ts:41-53`; unknown models are priced as Opus). It snaps to Claude Code's own `cost-state` figure when one appears (:185-198). | **Unknown.** Stored as `cost: 0, costKnown: false`. |
| Day total | `Ledger` (`usage.ts:253-379`) writes `<home>/.agent-office/usage.json`: USD and tokens per machine-local day, 90 days. | **Not in the ledger** (`manager.ts:887-891` returns before `ledger.add`). |
| 5-hour and weekly plan % with reset times | `PlanLimitsReader` (`src/server/limits.ts`): `claude -p` plus the control request `get_usage`, no model work. **Per account.** Polls every 2 min while someone watches. In memory only. | `CodexLimitsReader` (`src/server/codex-limits.ts`): `codex app-server` → `account/rateLimits/read`. **Per account.** In memory only. **On Windows an npm `codex.cmd` shim can't start** (`:217-223`, `shell: false`), so it stays unknown there. Mission Control solves this by running `node …/@openai/codex/bin/codex.js`. |
| Today's share of the weekly limit | `icathos/api/usage.ts` `computeTodayShare` (:133-202): increases in the weekly % since local midnight. Sampled, ±1 point, may be `partial`, never a false 0%. | Same, once readings exist. |

**Honest unknowns (they show on screen as "—" with the reason, never as 0):**
- **Per-task usage doesn't exist.** Usage is per CLI session, and one session can span several tasks.
- **Plan % can't be split per worker or per task.** It is one number per account, sampled, and other apps on the same account (Mission Control, a phone, claude.ai) move it too.
- **Codex cost is unknown.** Claude cost is an API-equivalent *estimate*, not what Sky pays on a subscription.
- **The transcript and rollout formats are not stable APIs** (`usage.ts:16-17`, `codex-usage.ts:25-27`).
- **Plan readings stop while nobody is watching,** and don't survive a restart.
- **The ledger's day** uses the machine's zone. Icathos uses an IANA zone (default `America/New_York`).

### 2.2 [Proposed] Per-turn records tied to tasks

- **Turn boundaries** come from the hooks the office already handles:
  - Claude: `UserPromptSubmit` → `Stop` (`src/server/providers/claude.ts:143, :176`);
  - Codex: its lifecycle hooks (`providers/codex.ts`).
- **Usage:**
  - At turn start, the office notes the session's token totals and, for each account, the latest plan reading.
  - At turn end, it rescans and notes them again.
  - The difference is the turn's usage.
- **Each turn record:**

  ```
  {turnId, workerId, workerName, provider, account, taskId|null, district|null, startedAt, endedAt,
   tokens: {input, cachedInput, cacheWrite, output, reasoning}|null, model|null,
   costUsdEstimate|null, costKnown, planAt: {start, end}|null, outcome: 'done'|'stopped'|'limit'|'crashed'}
  ```

- **`taskId`** is the task the worker was linked to when the turn started (the API's one-link invariant). A turn with no task is recorded with `taskId: null` and listed under **"Turns without a task"**, the waste signal the spec asks for.
- **Storage:** `<office home>/.agent-office/usage-turns.jsonl`, append-only, 90 days, rotated by month.
  - Plan readings are appended to `usage-limits.jsonl`, so the "today" baseline and the weekly view survive restarts. Today they are in memory only, for two days.
  - Neither file holds prompts, messages or credentials.
- **Plan-% attribution per task** is not shown by default. The alternative is a *labelled estimate* (each turn's token share of the window's change). Decision 12.

### 2.3 Display

- **The top bar** is unchanged from Stage 2 (`panels/usage-view.ts`): session, weekly and "today: N% of weekly" per provider, with the 80% warning.
- **The Ledger panel** (a new `icathos/panels/ledger/`) opened from a usage bar. It has three tabs:
  - **Today** (since local midnight): tokens by provider, then by task. The task rows show the owner unit, turns, tokens and estimated cost. There are also *Turns without a task*, and the plan % change today.
  - **Session** (the current 5-hour window, from the reported `resetsAt` minus 5 hours, or "unknown window" without a reset time): the same rows inside the window, plus the window's %.
  - **Weekly** (from the weekly reset minus 7 days): rows by district, then by task, plus the weekly %.
- **Every number shows its source and age.** Codex cost shows "not reported". Claude cost shows "est." (Decision 11).

### 2.4 Requirements

| ID | Accepted when | Fails when |
| --- | --- | --- |
| L-1 | Every finished turn has exactly one record. | A turn is missing or doubled across a restart. Test: kill and resume mid-turn. |
| L-2 | A turn with no linked task shows under *Turns without a task*. | It's spread onto a task, or hidden. |
| L-3 | Unknown values render "—" with a reason. | Any unknown renders as 0 or $0. |
| L-4 | The Today and Weekly views survive an office restart. | A restart resets "today" to unknown, when readings existed before it. |
| L-5 | Codex limits read on Windows with the npm install. | They stay unknown while Mission Control reads them on the same PC. |
| L-6 | No prompt text, message text or credential is in the ledger files. | A test greps the files for fixture prompt text and token patterns. |

---

## 3. Update & Restart

> **Status (2026-12-08):** Decision 1 is (1a) (fuzyb/ai-operations-hq#26, comment 7525366886). Icathos runs from staged releases under `%LOCALAPPDATA%\Icathos\releases`, and **never updates a checkout in place.** What is built, and which side of the first install it needs, is in [one-click-launcher.md](one-click-launcher.md). The plan text below is kept as history.

### 3.1 What exists

- **Agent Office's `Upgrader`** (`src/server/upgrade.ts`) needs `AGENT_OFFICE_SELF_UPDATE=1`, a git checkout, `sh`/`tar` and systemd to restart it (`office/services.ts:170-177`). **It doesn't work on Windows.**
- **Version:** the git short SHA, sent only in the WebSocket `welcome`. **Health:** `GET /api/health`, public, `{ok:true}` (`http/routes/pages.ts:12`).
- **The Icathos shell:**
  - starts the backend only if `ICATHOS_BACKEND_ENTRY` is set;
  - starts it once, never restarts it, and kills it on quit (`shell/main.ts`, `shell/backend.ts`).
- **On Windows, terminals run inside the office process** (`src/server/ptys.ts:182`, `connect()` returns false on `win32`).
  - **An office restart ends every running turn.**
  - On start, `wakeAll()` relaunches workers with `--resume <session>`. Mid-turn workers get `CARRY_ON_PROMPT` (`workers/manager.ts:333-371`). Uncommitted files stay in their worktrees.
- **Mission Control's Update & Restart** (`tools/mission-control/hq-update.mjs`, `supervisor.mjs`) is the model for the UI:
  - a fast-forward-only update of its own checkout;
  - **Restart now** names the mid-turn workers; **Restart when idle** waits until none is mid-turn;
  - a launcher restarts the service, and every step is recorded.
  - **It has no automatic rollback.**

### 3.2 [Proposed] Design

**What runs:**
- **A small launcher stub,** `icathos/launcher/`. It is the program the shortcut starts, and it is never self-updated. It changes only by an owner-run reinstall, as Mission Control's launcher isn't reloaded by its own restart.
- **Release folders,** `%LOCALAPPDATA%\Icathos\releases\<sha>\`. Each is a detached checkout of `fuzyb/agent-office` at one commit, built (`dist/`, `icathos/dist/`).
- **`current.json`,** `{sha, previous, at}`. The stub reads it to pick the release, and replaces it atomically (write then rename).
- **The release's Electron shell** starts the release's office backend (`node bin/agent-office.js`, on the host's Node, `ELECTRON_*` stripped) with Sky's fixed office home and port.

**"Latest approved version"** is the tip of `origin/main` on `fuzyb/agent-office`, which only reviewed, merged work reaches (Decision 14: also require that main's checks passed on that commit).

**Update steps** (each recorded in `<Icathos home>/updates.jsonl` with who, from SHA, to SHA, step and result):
1. **Check.** `git fetch` in a dedicated cache clone, with `--no-optional-locks`, `credential.interactive=never` and `GIT_TERMINAL_PROMPT=0`, as Mission Control does. The *What's new* list shows the commit titles from the current SHA to the main tip. Checking changes nothing.
2. **Stage.** `git worktree add --detach releases/<sha> <sha>`.
   - **Packages:**
     - if the root `package-lock.json` and `icathos/package-lock.json` hashes match the current release, `node_modules` are linked from the shared store (per-entry junctions, never recursive deletes);
     - if either lockfile changed, the update stops with "This update changes packages; installing them is yours to run" (Decision 15).
     - **Electron's version pin changing** always stops the update this way.
3. **Build and self-test in the staging folder** while the current version keeps running: `npm run build`, then the icathos typecheck and unit tests. A failure means no switch, the reason is shown, and the staging folder is kept for diagnosis.
4. **Wait for the moment:** **Restart when idle** (the default, Decision 16) or **Restart now**, which lists the mid-turn workers by name and asks.
5. **Switch.**
   - The shell stops its backend with the office's keep-workers signal. On Windows this still ends running turns (3.1), which is why idle is the default.
   - The stub writes `current.json` with `previous`, then starts the new shell.
6. **Health gate,** all within 90 s:
   - `GET /api/health` answers 200;
   - a new `GET /api/version` answers the expected SHA, which proves the new code is what's running;
   - the renderer sends `app.ready` over IPC after its first live snapshot.
7. **Rollback, automatic.**
   - **If any gate fails, or the new shell exits within 2 minutes:**
     - the stub stops it;
     - restores `current.json` to `previous`;
     - starts the previous release;
     - records `update-rolled-back` with the failing gate;
     - the app opens on a banner: "The update to `<sha>` didn't start (`<reason>`). You're back on `<previous>`."
   - **A release that rolled back isn't offered again** until main moves.
8. **Clean-up.** The last three releases are kept. Older ones are removed only by the stub, only inside `releases\`, and never the current or previous one.

**Keeping secrets out:**
- The updater never reads the office home, `accounts.json`, Electron's session store, `~/.claude`, `~/.codex` or any `.env`.
- Builds and tests run with a clean environment: no `AGENT_OFFICE_*` password or claim variables, no `GH_*` or `GITHUB_*` tokens, no `CLOUDFLARE_*`.
- Logs record only SHAs, step names, exit codes and the first error line, and are redacted with Mission Control's token-like pattern.
- Fetching uses Sky's existing git credential helper without prompting. The updater stores nothing.

**Data compatibility:**
- The updater does not snapshot or migrate office data.
- **[Proposed] review rule:** a PR that changes a persisted format (`workers.json`, `queue.json`, `qa.json`, `merge-audit.jsonl`, `usage*.json*`) must stay readable by the previous release, or carry a `data-migration` note. An update across such a note shows "rollback is manual for this update" and needs an extra confirmation.

### 3.3 Requirements

| ID | Accepted when | Fails when |
| --- | --- | --- |
| U-1 | Update offers only `origin/main` commits. | Any branch, PR head or local commit can be installed. |
| U-2 | A failed build or test means no switch. | The running version changes after a failed stage. |
| U-3 | A failed start rolls back by itself. Tested with a release whose backend exits at once, one that never answers `/api/version`, and one whose renderer never sends `app.ready`. | Sky is left with no running app, or has to use a terminal. |
| U-4 | Restart when idle never ends a turn. | A worker's turn is cut by an idle restart. |
| U-5 | No secret reaches a log, the update record or the screen. | A test runs an update with dummy secret-shaped variables set and greps every output. |
| U-6 | Lockfile and Electron changes stop the update with the reason. | The app runs an install. |

---

## 4. Website deploys (the Sites panel)

### 4.1 What Galexii's "Update Galexii" does today

Source: `F:\Ai-Projects\HQ\Update Galexii.ps1`, read only. `Update Galexii.cmd` runs it, and `Update Galexii (web only).cmd` adds `-SkipApi`. The steps:

| Step | What it does | Lines |
| --- | --- | --- |
| Pre-checks | The repo `F:\Ai-Projects\fuzyb\ao-hq-001-lead-capture` exists, and git, curl and npm are on PATH. It refuses if deploy-related variables are already set in the window (database URL, API login password, `EXPO_PUBLIC_*`, `CLOUDFLARE_API_TOKEN`). | 96-100 |
| 1 | Stops leftover Expo `node.exe` processes holding files in the Galexii folder, skipping anything from `hq-2-rts`. | 103-117 |
| 2 | Refuses on uncommitted changes, then `git switch main` and `git pull --ff-only`. | 120-127 |
| 3 | Finds new SQL migrations above `lastMigration`. | 130-143 |
| 4 | Runs `npm ci` only if `package-lock.json` changed since `lastWebCommit`, or wrangler is missing. | 146-156 |
| 5 | `wrangler whoami` in `apps\web-host`. If not signed in, `wrangler login` (browser OAuth). It refuses if the signed-in Cloudflare account isn't the office account. | 159-170 |
| 6 | Decides whether the API deploys: API or package changes since `lastApiCommit`, `-ForceApi`, or pending migrations. It prints the commits going live and **waits for Enter**. | 173-193 |
| 7 | **Migrations:** the Supabase admin password is typed at a masked prompt and held only in a temporary variable. Runs `npm run db:migrate -w @ao-hq/api -- --url-from-env`, then clears the variable. | 196-229 |
| 8 | **API:** `wrangler deployments status --env production` (printed as "the rollback point"), then `wrangler deploy --env production`, then waits up to 120 s for `/health` to return 200. | 231-241 |
| 9 | **Web:** `npm run build:production -w @ao-hq/web-host`. Checks the built JS points at the production API. Then `wrangler deploy` in `apps\web-host`, and waits for `app.galexii.com` (300 s) and its workers.dev address (120 s). | 243-259 |
| State | `F:\Ai-Projects\HQ\galexii-deploy.local.json`: `lastApiCommit`, `lastWebCommit`, `lastMigration`, `lockHash`, `updatedAt`. No secrets. | 84-92 |

**Gaps:**
- **Rollback is manual.** Only the API's rollback point is printed, and the web deploy records none. The full table is in Galexii's `docs/runbooks/DEPLOY_APP_GALEXII.md`.
- **The post-deploy checks are HTTP 200 only.**
- **There is no log file.**
- **`galexii.com` / `www` (`galexii-site`) and `galexii-creators` are never deployed by it.** They are only dry-run inside `build:production`.
- **Galexii's `docs/runbooks/AI_GO_LIVE_AND_TESTERS.md`** notes that the API deploy runs without `--keep-vars`, which drops the dashboard-set plain vars `AI_TOOLS` and `AI_LIVE_ALLOWLIST`. That is already an open question with Sky. This plan doesn't decide it, and only carries it as Decision 18.

**Simply Bliss** (named in the spec) **wasn't found** on this PC's `F:\Ai-Projects` or in either repository. **[Unknown]**, Decision 20.

### 4.2 [Proposed] Design

**A site recipe.**
- Each site is a reviewed, typed recipe in a new `icathos/sites/recipes/<site>.ts`. A recipe is data plus fixed commands, never a shell string.
- It has: repo path, branch (`main`), state file, steps, the Cloudflare account it must be signed in to, Worker names, live URLs and their checks, and rollback commands.
- **Galexii's recipe** is the table above, step for step. The Enter prompt becomes the Deploy confirmation sheet.

**The Sites panel** (a new `icathos/panels/sites/`) shows one card per site:
- **Live version:**
  - the last deployed commit for the API and the web app, from the state file;
  - the Worker version id, from `wrangler deployments status`, read-only on Sky's existing wrangler sign-in;
  - the health dots: `/health` and `app.galexii.com`. Mission Control's t23 probes (fuzyb/ai-operations-hq#61) are the reference.
- **Waiting:** the commits on `main` since the last web or API deploy, by title. It also flags pending migrations and package changes.
- **Buttons:** **Deploy**, **Deploy web only**, and **Roll back** (shown once a recorded rollback point exists).

**The deploy runner** (a new `icathos/sites/runner.ts`, run by the office backend as a child process):
1. **Owner check** as in 1.4, then the typed confirmation: the site name and the commit going live.
2. **Pre-checks** as above. It **refuses instead of killing processes:** if Expo processes hold the folder, it names them and stops. Killing processes is on the owner-only floor.
3. **Record the rollback point before any deploy:** the current Worker version ids for the API (`--env production`) and the web app. They are kept in `<Icathos home>/sites/<site>.jsonl`.
4. **Run the steps** with a clean environment: no `HQ_*`, `AGENT_OFFICE_*` or `GH_*` variables. Output streams to the card's log, redacted, and is kept in the same file.
5. **Migrations** need a second confirmation ("this changes the production database and can't be rolled back by this button"). The database password is collected per Decision 17. It goes to the child's environment for that one step, then is dropped. It is never logged, stored or sent to the renderer: the renderer sends it once over IPC, and the shell forwards it without keeping it.
6. **The live check** goes beyond HTTP 200:
   - the API's `/health` is `{ok:true}` and `/v1/health/db` is `{db:"up"}`;
   - the web app's HTML references the built bundle hash;
   - the bundle points at the production API, as step 9 checks today.
   - **A failed live check offers Roll back at once.** It doesn't roll back silently (Decision 19).
7. **Roll back:** `wrangler rollback <recorded version id>` for each part deployed, the API with `--env production`, then the same live checks.
   - **Migrations are never rolled back.** The card says the database stays on the new schema.
8. **Every step is recorded:** who, site, commit, step, exit code, Worker version ids and check results.

**Secrets stay off the screen:**
- **Cloudflare** stays on Sky's own `wrangler login` session, used as Update Galexii uses it today. Icathos never reads, copies or displays it, and adds no Cloudflare token.
- **The production account check** (step 5) stays in the recipe.
- **The database password:** Decision 17. The default is a masked field per deploy, the same exposure as today's prompt.

### 4.3 Requirements

| ID | Accepted when | Fails when |
| --- | --- | --- |
| D-1 | A deploy only ships `origin/main` of the site's repo, fast-forward, from a clean folder. | Uncommitted changes or another branch would ship. |
| D-2 | A rollback point is recorded before anything deploys. | Deploy starts without one. A test simulates `deployments status` failing, and the deploy must refuse. |
| D-3 | Post-deploy checks run and their result is on the card. | A failed check shows as success. |
| D-4 | Roll back restores the recorded versions and re-checks. | It needs a terminal or GitHub. |
| D-5 | No secret is on screen, in logs or in records. | A test deploys a stub site with a dummy password and greps all outputs. |
| D-6 | Wrong Cloudflare account means refuse. | It deploys to another account. |
| D-7 | Only one deploy per site at a time. Deploys never kill processes. | Two runs overlap, or the runner kills a process. |

---

## 5. The switch-over

### 5.1 What is live today (read only)

- **Sky's shortcuts:**
  - Desktop: `C:\Users\skyga\OneDrive\Desktop\AI Operations HQ.lnk`.
  - Taskbar: `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\AI Operations HQ.lnk`.
  - Both run `node native-launch.mjs` in `F:\Ai-Projects\HQ\hq-2-rts\tools\mission-control`, which picks a free loopback port and opens the Tauri window from `hq-2-tauri`.
  - Older shortcuts are backed up in `F:\Ai-Projects\HQ\shortcut-backups\`.
- **Mission Control's live state** is the git-ignored `*.local.json*` files in that folder, plus `agent.local.runs/` and `runtime.local.jobs/`.
- **Mission Control's worktrees** are in `F:\Ai-Projects\HQ\hq-agent-worktrees\`, on branches `hq-agent/...` (Galexii ones are `galexii-...`).
- **Closing Mission Control's window stops its service and ends its running turns.**

### 5.2 [Proposed] Co-existence, then the switch

**No state is copied.**
- Mission Control's records (`merges.local.jsonl`, approvals, queue, owner records, `agent.local.runs/`) stay where they are and stay Mission Control's.
- Icathos's office starts with its own home, its own worktrees (Agent Office keeps them under the floor's data folder, `src/server/workers/worktree.ts`) and its own audit.
- Any later import of Mission Control's history needs its own reviewed plan.

**Phase A: side by side, no switch.**
- Icathos runs on its own office home and port.
- Sky hires a trial worker or two there for real Icathos tasks. Mission Control keeps every current worker.

**Phase B: the switch moment** (Sky's click; nothing is stopped):
1. New hires go to Icathos.
2. Mission Control's existing workers finish their turns and PRs in Mission Control.
3. Sky closes Mission Control only when its *Workforce* shows nothing mid-turn.

**Phase C: the shortcut.**
- Sky runs a reviewed owner script (task S4-S2). It first backs up both `AI Operations HQ.lnk` files into `shortcut-backups\` with a date stamp, then:
  - points them at the Icathos launcher stub, renamed "Icathos";
  - creates "Mission Control (backup)" with the old target.
- Agents never edit Sky's shortcuts. It's a system change.

**Rollback at any point:**
- Restore the backed-up shortcut, or just open "Mission Control (backup)".
- Stop hiring in Icathos and let its workers finish.
- Mission Control was never stopped or changed, so going back is immediate.

### 5.3 What could interrupt running workers, and the rule for each

| Risk | Rule |
| --- | --- |
| Closing or restarting Mission Control ends its running turns. | Never close it while anything is mid-turn. The switch drains instead of stopping. |
| An Icathos office restart on Windows ends Icathos's running turns (3.1). | Update defaults to *Restart when idle*. *Restart now* lists the workers by name first. |
| Two apps deliver `@chief` notes from fuzyb/ai-operations-hq#26 to two sets of Chiefs. | Exactly one app reads the owner inbox. It stays Mission Control's until Phase B, and moves with an explicit switch (Decision 21). |
| Both apps' reviewer automation hires reviewers for the same PR. | Each app reviews only PRs its own workers delivered: Mission Control's autopilot already does, and Icathos's QA skips `hq-agent/*` and `galexii-*` heads. **[Unknown]** whether Agent Office's QA scans all open PRs. To be verified in S4-S1. |
| Both apps hire against the same Claude and Codex plans. | During Phase A, Icathos hires at most 2 workers. Mission Control's busy limits are Sky's to lower (Decision 22). The ledger shows both apps' effect on plan % only as account totals. |
| Branch or worktree name collisions. | Icathos's office uses its own branch prefix and worktree root. S4-S1 checks it never creates `hq-agent/` branches. |
| Ports. | Mission Control: a random loopback port today, 4620/4622 for the other launchers, and it refuses 4600. Icathos's office uses a fixed port, not 4600, so Mission Control's bridge probe doesn't mistake it for the classic office. Decision 23. |
| Two apps polling plan limits. | Harmless: no model work, just two extra CLI spawns every few minutes. |
| The Update Galexii script kills Expo processes in the Galexii folder. | Icathos's runner refuses instead (D-7). Worktrees outside that folder are unaffected either way. |
| Mission Control's autopilot auto-merge (`HQ_AUTOMERGE`) and Agent Office's gate. | Agent Office's `AGENT_OFFICE_AUTOMERGE` stays closed through Stage 4. Only Sky's in-app merges happen in Icathos. |

### 5.4 The gate

Stage 4 passes when Sky signs off each row of the spec's quality-bar table by trying it in Icathos, with Mission Control still available as the backup. The sign-off is recorded on fuzyb/ai-operations-hq#26.

---

## 6. Task breakdown

**Small PRs, no stacking (stack only on an approved, frozen head, per 7331457417).**
- Every PR gets **two reviews:** a Codex reviewer for cross-provider and security, and a Claude reviewer. The **security lens is required** for every merge, deploy, update, IPC and auth task.
- Every PR posts "FINAL HEAD for review: `<sha>`. Author queue drained."
- **"Sky's OK"** means Sky's explicit OK *before the code is written*. That covers GOVERNANCE paths (`src/shared/merge.ts:34-53`), authorization, and anything that runs deploys or installs.

### Desks

| Desk | Paths |
| --- | --- |
| Backend | `icathos/api`, `icathos/server`, `icathos/tests/backend` |
| Panels | `icathos/panels`, `icathos/board` |
| Scene | `icathos/scene`, `icathos/shell` |
| Office (a new desk, Developer) | Agent Office's own `src/` and `tests/` |
| Product Architect | docs |

| # | Task | Desk | Paths (GOVERNANCE in **bold**) | Needs | Depends on |
| --- | --- | --- | --- | --- | --- |
| S4-0 | This plan | Product Architect | `icathos/docs/stage4-plan.md` | 2 reviews | — |
| S4-M1 | Fix the base-branch regex (F1), with a test that uses a real `main` base and an unstubbed `diff()` input check | Office | **`src/server/gh-merge.ts`**, **`tests/auto-merge*.test.ts`** | **Sky's OK**, 2 security reviews | — |
| S4-M2 | API v2: the `Approval` model, events, the four `approval.*` commands, fixtures | Backend | `icathos/api/*`, `icathos/server/fixtures.ts`, `icathos/tests/backend/*` | 2 reviews | — |
| S4-M3 | `OwnerMergeService` (1.3 step 5), tree verify, new audit kinds, tests named under the governed `tests/auto-merge-owner*.test.ts` | Office | **`src/server/merge/owner.ts`** (new), **`src/server/merge/store.ts`**, **`src/shared/protocol/merge.ts`**, **`src/server/floor.ts`** (wiring), **`tests/auto-merge-owner*.test.ts`** | **Sky's OK**, 2 security reviews | S4-M1 |
| S4-M4 | Owner identity (`ownerAccountId`), and the desktop-only command route for `approval.*`, `site.*` and `app.*` with the owner check and typed confirmation | Office | `src/server/office/people.ts`, `src/server/auth.ts`, `src/shared/protocol/accounts.ts`, `src/server/http/routes/icathos.ts` (new), `src/server/http/routes/index.ts`. These aren't in GOVERNANCE, but **authorization is owner-reserved** (`icathos/BACKEND-FEASIBILITY.md:76`). | **Sky's OK**, 2 security reviews | — |
| S4-M5 | Approvals in the feed: the office's QA ready list → `Approval` events (the observer and the live adapter) | Office + Backend | `src/server/observer.ts`, `src/server/http/routes/observer.ts`, `icathos/server/live-adapter.ts`. Changes the read-only observer shape Sky approved (7320139175). | **Sky's OK** on the shape, 2 reviews | S4-M2 |
| S4-M6 | Shell IPC: allow the `approval.*` commands, validated, and forward them on the shell's session | Scene | `icathos/shell/ipc.ts`, `preload.cts`, `main.ts`, tests | 2 security reviews | S4-M2, S4-M4, fuzyb/agent-office#37 merged |
| S4-M7 | The tray goes live: buttons enabled, the confirmation sheet, refusals shown, the Record view | Panels | `icathos/panels/tray/*` | 2 reviews, screenshots against the mockup | S4-M5, S4-M6 |
| S4-L1 | Per-turn records, persisted plan readings | Office | `src/server/usage.ts`, `src/server/usage-turns.ts` (new), `src/server/workers/manager.ts`, `src/server/providers/claude.ts`, `src/server/providers/codex.ts`, `src/server/limits.ts` | Sky's OK (office-side), 2 reviews | — |
| S4-L2 | Codex limits on Windows: resolve the npm install to `node …/codex.js`, as Mission Control does, with no shell | Office | `src/server/codex-limits.ts` | 2 security reviews (it spawns a process) | — |
| S4-L3 | Ledger API (v2 usage additions) and the Ledger panel with Today, Session and Weekly | Backend, then Panels | `icathos/api/usage.ts`, `icathos/server/*`, `icathos/panels/ledger/` (new) | 2 reviews | S4-L1 |
| S4-U1 | Release manager (a pure module): check, stage, build and test, `current.json`, rollback decision. Tests use throwaway repos. | Scene | `icathos/launcher/` (new), `icathos/tests/launcher/` | 2 security reviews | — |
| S4-U2 | The launcher stub and health gate: `GET /api/version`, the renderer's `app.ready`, automatic rollback | Scene + Office | `icathos/launcher/*`, `icathos/shell/main.ts`, `src/server/http/routes/pages.ts` (adds `/api/version`) | Sky's OK (office route), 2 security reviews | S4-U1 |
| S4-U3 | The Update window: what's new, idle or now with named workers, the result banner | Panels | `icathos/panels/update/` (new) | 2 reviews | S4-U2 |
| S4-D1 | Sites, read-only: the recipe type, Galexii's recipe, live version, waiting commits, health | Backend + Panels | `icathos/sites/recipes/*` (new), `icathos/panels/sites/` (new) | 2 reviews | — |
| S4-D2 | The deploy runner: rollback point, steps, live checks, records, the password path (Decision 17) | Backend | `icathos/sites/runner.ts` (new), its tests with a stub `wrangler` | **Sky's OK** (it runs production deploys), 2 security reviews | S4-D1, S4-M4 |
| S4-D3 | Roll back, plus the Deploy, Deploy web only and Roll back buttons | Backend + Panels | `icathos/sites/*`, `icathos/panels/sites/*` | **Sky's OK**, 2 security reviews | S4-D2 |
| S4-S1 | Co-existence checks: office home and port, branch prefix, the QA-scan scope, owner-inbox exclusivity. Results, with no state copied. | Office | docs + tests only, unless a check fails | 2 reviews | S4-M5 |
| S4-S2 | The switch runbook and the owner-run shortcut script (backup first, "Mission Control (backup)" shortcut) | Product Architect + Scene | `icathos/docs/switch-over.md`, `icathos/launcher/owner/switch-shortcut.ps1` | **Sky runs it**, 2 security reviews | S4-U2 |
| S4-G | The quality-bar run, with screenshots and recordings against the mockup | Chief | evidence only | Sky's sign-off | everything above |

The `src/` paths are as of `a3cd7b8`. Each task re-checks them against fresh `main` before its first commit.

**S4-U2: don't install the launcher stub until the shell's part has landed.** The shell's part is Scene's, in `icathos/shell/main.ts`:
- **`ICATHOS_APP_READY`:** the shell writes this line on its stdout once the renderer sends `app.ready`. Without it, every gated start rolls back with `no-app-ready` after 90 s, and no update can ever pass.
- **`ICATHOS_BACKEND_PID <pid>`:** the shell writes this once it has started its office backend. Without it:
  - the stub can't stop a failed release's backend after a crash, so it only waits for the port and refuses to start the previous release on a busy one;
  - **a crash reads as a hand-off** (Reviewer C, fuzyb/agent-office#76). The stub hands a launch off, judging nothing, when its shell exits before reporting a backend while an office answers as this very release, since that's Electron's single-instance quit. Without the pid line, a shell that starts its backend and then crashes looks exactly like that: not rolled back, its orphaned office left running. The stub records every hand-off (`health-gate-handed-off`), so it is never silent, but it can't tell the two apart until the shell writes this line.
- **`banner.json`:** the shell shows it once and then removes it.

---

## 7. Decisions for Sky

Each decision has a **recommended default that is not approved**. The answers are left blank for Sky.

| # | Decision | Options and engineering consequence | Recommended (not approved) | Sky's answer |
| --- | --- | --- | --- | --- |
| 1 | Where do workers run after the switch? | (a) **Icathos's own Agent Office office.** Reuses its merge/QA engine and needs a drain switch. (b) Icathos drives Mission Control's runtime. Changes to the governance repo, and none of 1.3's exact-commit checks. | (a) | |
| 2 | Who is "the owner"? | (a) **One named account picked in settings; shared-password guests refused** for merge, deploy and update. (b) Any admin, as today, including guests. | (a) | |
| 3 | Can merge, deploy and update be clicked from the phone or a browser? | (a) **No in Stage 4.** Desktop only; phone gets Hold and Ask for changes. (b) Yes, with the same typed confirmation. | (a) | |
| 4 | Merge method | (a) **Squash** everywhere (what both apps use today). (b) Per repo. | (a) | |
| 5 | Is an office-recorded independent review at the exact head required? | (a) **Required** (two for sensitive changes), with no override. (b) Sky can override with a reason. | (a) | |
| 6 | When CI can't run (Actions blocked) or a repo has no required checks | (a) **Refuse**, saying why. (b) Allow with recorded local check evidence. | (a) | |
| 7 | A branch is behind its base | (a) **Refuse and send back for "merge main"**, so the tree check is exact. (b) Allow, verified by a local `git merge-tree`. | (a) | |
| 8 | Owner-only PRs (governance, billing) in the app | (a) **Merge in the app with the second confirmation.** (b) GitHub only. | (a) | |
| 9 | Does the emergency stop also block Sky's own merges and deploys? | (a) **Yes.** (b) No, only automation. | (a) | |
| 10 | Which repos appear in the tray? | `fuzyb/agent-office`, `fuzyb/ao-hq-001-lead-capture`, `fuzyb/ai-operations-hq`, others | **The first three** | |
| 11 | Show Claude's USD cost estimate? | (a) **Tokens and plan %, with USD hidden behind "est."** (b) Show USD prominently. (c) Never. | (a) | |
| 12 | Per-task share of the plan % | (a) Show as a labelled estimate. (b) **Don't show** (plan % stays per account; tokens are per task). | (b) | |
| 13 | The "today" time zone | **`America/New_York`** or another IANA zone | `America/New_York` | |
| 14 | Which version does Update install? | (a) **`fuzyb/agent-office` main tip, only if its checks passed on that commit.** (b) The main tip regardless. | (a) | |
| 15 | Updates that change packages or Electron | (a) **Refuse in the app; Sky runs the install.** (b) The app runs `npm ci` after a confirmation. | (a) | |
| 16 | The default restart moment | (a) **When idle.** (b) Now. | (a) | |
| 17 | The secret store for the database password on deploys with migrations | (a) **A masked field per deploy, held in memory for one step** (today's exposure). (b) A Windows DPAPI-encrypted file for Sky's user. (c) Windows Credential Manager (needs a helper, which may mean an install). | (a) | |
| 18 | Galexii's API deploy and `--keep-vars` (already open with Sky) | (a) Keep the current behaviour. (b) Add `--keep-vars`. | Sky's existing decision; not this plan's | |
| 19 | A failed live check after a deploy | (a) **Offer Roll back at once; never automatic.** (b) Roll back automatically. | (a) | |
| 20 | Simply Bliss: where its repo lives and how it deploys | — | Needs Sky's pointer | |
| 21 | Which app reads `@chief` notes during co-existence | (a) **Mission Control until Phase B, then Icathos**, with an explicit switch. (b) Both (double delivery). | (a) | |
| 22 | Hiring during Phase A | (a) **Icathos hires at most 2; Mission Control's limits stay as Sky set them.** (b) Sky lowers Mission Control's busy limits. | (a) | |
| 23 | Icathos's office port | **4610** or another fixed port that isn't 4600 | 4610 | |
| 24 | Approve fixing F1 (`gh-merge.ts:57`, GOVERNANCE) | Yes / no | Yes | |
| 25 | Shortcut names after the switch | (a) **"Icathos" plus "Mission Control (backup)".** (b) Keep "AI Operations HQ" and point it at Icathos. | (a) | |

---

## 8. What was verified, and how

- **Agent Office facts** were read at `a3cd7b8`, and the key ones were spot-checked by hand:
  - `gh-merge.ts:57`;
  - `ptys.ts:182`;
  - `pages.ts:12`;
  - `people.ts:12-15`;
  - `manager.ts:885-891`;
  - `codex-limits.ts:217-223`;
  - the GOVERNANCE list.
- **Mission Control facts** were read from `tools/mission-control/` at fuzyb/ai-operations-hq `5833a99`, the commit `hq-2-rts` reports. Its live folder's state files were listed by name only, never by value.
- **Update Galexii** was read from `F:\Ai-Projects\HQ\Update Galexii.ps1`. The step lines were spot-checked.
- **Not checked:**
  - whether Agent Office's QA scans PRs it didn't deliver (S4-S1);
  - where wrangler keeps its sign-in (deliberately not read);
  - Simply Bliss.
