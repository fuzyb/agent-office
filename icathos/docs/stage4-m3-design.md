# S4-M3 design: the owner's in-app merge

**Status: [Proposed], for Sky's OK on the design and the path list.** This document writes no code.

**Authorization so far:** Sky approved S4-M3 as "design and path list first" (fuzyb/ai-operations-hq#26, comment
7340653569 on the Chief's 7340608824, item 3). Most of S4-M3's paths are GOVERNANCE, so no code starts until Sky
OKs the exact list in §6.

**Sources:**
- `icathos/docs/stage4-plan.md` §1.2–1.5 and §7, on `main`.
- The code on `main` at `fe180b1`. Line numbers below are from that commit.
- fuzyb/agent-office#63 (S4-M4: the owner identity, the command route and the desktop proof). It is merged, as
  `fe180b1`. This design builds on its route and its desktop proof.

**In one line:** card → typed confirmation → the office checks everything again, from GitHub, at the exact head →
squash with `--match-head-commit` → verify the merged tree → every step in the floor's permanent record.

---

## 1. What exists, and what S4-M3 adds

| Piece | Where | Used how |
| --- | --- | --- |
| The automatic merge, `MergeService.attempt()` | `src/server/merge/service.ts:342-493` | **Its checks are the model.** The owner's merge repeats them in the same order, but in a separate class. `attempt()` itself only runs with the operator gate open and a per-repo policy (`active()`, `:86-93`), and the owner's merge must need neither (plan §1.3 step 5). |
| GitHub calls: `MergeOps.pull`, `canMerge`, `diff`, `merge` | `src/server/gh-merge.ts:32-64` | Reused as they are. `merge()` is `gh pr merge <n> --squash --match-head-commit <sha>`, with no `--admin`, `--auto` or `--delete-branch`. S4-M3 adds two read-only calls for the tree check (§3). |
| The base-branch fix (F1) | `gh-merge.ts:57`, merged in fuzyb/agent-office#50 | Already on `main`, so `diff()` accepts `main`. |
| The record, `FloorMergeStore` | `src/server/merge/store.ts:183-255` | **The same file:** append-only `merge-audit.jsonl`, mode 0600. `add()` throws if the line can't be written (`:208-215`). S4-M3 adds kinds and fields (§4). |
| The emergency stop and its `revision` | `MergePolicyStore`, `store.ts:51-117` | The stop **also blocks the owner's merge** (Decision 9). A change to `revision` during the checks voids the attempt, as in `attempt()` (`service.ts:390-393`). |
| QA's view of each PR: `reassess(n)` and `counts` evidence | `src/server/qa/service.ts:249-250`, `src/shared/qa.ts:97-109` | Exact-commit checks against the base's required checks, and reviews bound to one commit that the office itself recorded. Reused as they are. |
| `classify()`, `financialReasons`, `isGovernance` | `src/shared/merge.ts:111-142`, `shared/financial.ts` | These give the **owner-only reasons** (`hard`), worked out from the PR's own diff at the head. |
| The owner route (from fuzyb/agent-office#63) | `src/server/http/routes/icathos.ts` `handleIcathosCommand`, `icathos-owner.ts` `ownerGate`, `fromDesktop`, `confirmRefusal`, `NOT_WIRED` | Owner only, desktop only (loopback, no proxy, this run's desktop proof), and the typed confirmation. Today a merge that passes all of that answers `not-available`. **S4-M3 replaces that one answer with the call in §2.** |
| The classic "🔀 Merge" | `src/server/ws/handlers/github.ts:16-34` → `GitHub.merge()` | **Never used by Icathos, and not changed.** It has no SHA pin, no checks and no record (plan §1.1). |
| The classic merge panel | `src/client/ui/merge.ts:67` | Not changed. It already lists every audit line generically (`kind`, PR, SHA, `by`, the first reason), so it shows the new kinds as they are. |

**New:** `OwnerMergeService` in `src/server/merge/owner.ts`, one per floor, built in `floor.ts` next to
`MergeService`. It shares that floor's `FloorMergeStore`, so there is one record and one in-flight set.

```ts
// src/server/merge/owner.ts (shape only; S4-M3 writes it after Sky's OK)
export interface OwnerMergeRequest {
  pr: number; headSha: string; confirm: string; ownerOnlyConfirm: string | null;
  by: { id: string; name: string };   // the session's owner account, never a typed name
  source: 'icathos-desktop';
}
export type OwnerMergeResult =
  | { ok: true; mergeCommit: string; tree: 'verified' | 'mismatch' | 'unverified'; message: string }
  | { ok: false; code: OwnerMergeCode; message: string };
export class OwnerMergeService {
  constructor(d: OwnerMergeDeps) {}            // store, policy (stop + revision), qa, pulls, extras, ops, checks, toast, push
  merge(r: OwnerMergeRequest): Promise<OwnerMergeResult>;
}
```

It has no socket message, no worker route, no MCP tool and no timer. Its only caller is the owner route.

---

## 2. The exact flow, and every check

The checks run **in this order**. The first one that fails ends the attempt:
- it writes one `owner-refused` line (§4), with a code and plain words;
- it answers the tray with that code and those words;
- **nothing is merged.**

After **every** `await`, the attempt checks `revision` and the stop again. If either changed, even back again
(a stop, then a resume), the attempt is void (`void`).

### 2.1 At the route (fuzyb/agent-office#63, unchanged by S4-M3)

1. `POST /api/icathos/command`, same origin, JSON only, `x-icathos: 1`, at most 8 KB and 20 commands a minute.
2. **The owner:** `session.account.id === ownerAccountId`. These are refused with 403 `not-owner`:
   - a shared-password guest;
   - another account;
   - no owner named;
   - an owner whose account is missing.
3. **Desktop only, with the proof.** All of these must hold, or it's 403 `desktop-only`:
   - a loopback peer;
   - `--trust-proxy` off, and no `Forwarded`, `X-Forwarded-For`, `X-Real-IP` or `CF-Connecting-IP` header;
   - `x-icathos-desktop-proof` equal to this office run's key (constant-time compare; the key rotates at every start).
4. **The exact shape** (`approval.merge {repo, pr, headSha, method:'squash', confirm, ownerOnlyConfirm}`) and **the
   typed confirmation:** `confirm` is exactly the PR number, and `ownerOnlyConfirm`, when sent, is exactly "I'm
   merging an owner-only change".
5. **New in S4-M3: the floor.** The route finds the floor whose repository is `repo` (case-insensitive), going
   through `ctx.floors.values()`. With no such floor it answers `unknown-approval`, "No floor of this office has
   that repository." Then it calls `floor.ownerMerge.merge({ …, by: { id: session.account.id, name:
   session.account.name } })`.

### 2.2 In `OwnerMergeService.merge()`: the office's own checks, every time

The service doesn't trust the route or the card. It checks everything it can again itself.

| # | Check | Refusal code: plain words | Plan |
| --- | --- | --- | --- |
| 1 | The emergency stop is off. Take `rev = policy.revision`. | `stopped`: "Emergency stop is on (by …): nothing merges until an admin resumes it." | M-9 |
| 2 | The floor has a repository, and it is the request's repository. | `unknown-approval` | — |
| 3 | `confirm.trim() === String(pr)`, checked again here. | `confirm-mismatch`: "Type the pull request number (101) to confirm." | M-1 |
| 4 | **Duplicates.** Not already merged (`store.merged` has `pr@sha`). No other merge running on this floor (the shared in-flight set is empty). Then claim `pr@sha`; it's released in `finally`. | `already-merged` / `busy`: "Another merge on this floor is running. Try again when it finishes." | M-7 |
| 5 | **Audit `owner-approve-click`.** It must be written; if it isn't, the attempt stops. | `audit-failed`: "The office's record couldn't be written, so nothing was merged." | M-8 |
| 6 | **Fresh read** (`ops.pull`): the right repository; OPEN; not a draft; `head === headSha`; not a fork; the base is in `OWNER_BASES` (`['main']`, Decision M3-a). | `head-moved`: "Changed since you looked: the head is now 1a2b3c4." Also `not-open`, `fork` and `base`: "merge it on GitHub". | M-2, M-6 |
| 7 | **The diff, pinned to the head** (`ops.diff(base, sha)`), giving `filesOfDiff` and `financialReasons`. The file list must be known and under `FILES_SEEN_MAX` (100). | `diff-unreadable` / `files-unseen`: "Some of its files can't be seen, so merge it on GitHub." | M-6 |
| 8 | **Owner-only, from that diff and not from the card:** GOVERNANCE paths (`isGovernance`) and billing, payments or spending (`financialReasons`), i.e. `classify().hard`. If there are any, `ownerOnlyConfirm` must be exactly the line. | `owner-only-confirm`, with every reason in plain words | M-6 |
| 9 | **The login may merge** (`ops.canMerge`). | `no-permission` | — |
| 10 | **The base has required checks** (`checks.requiredChecks(base, true)` is not null and not empty). | `no-required-checks`: "main has no readable required checks, so GitHub wouldn't enforce them." | M-3, Decision 6 |
| 11 | **GitHub's merge state** is `MERGEABLE` and `CLEAN`. `BEHIND` gets its own code. | `behind`: "Behind main: ask for changes ('merge main'), then look again." Also `not-mergeable`, with GitHub's words. | Decision 7 |
| 12 | **Tree pre-check** (new `ops.compare(base, sha)`): `behind_by === 0` and `ahead_by > 0`. Keep `baseSha`, the base's tip at this moment. | `behind` (as 11), or `refused`: "There's nothing to merge." | M-5 |
| 13 | **QA again** (`qa.reassess(n)`): the same `sha`, state `ready`. That includes every required check passed at exactly this commit (`shaChecks(sha, true)`). | `not-ready`, with QA's first reason | M-3 |
| 14 | **The reviews of this exact commit** (`counts` at `sha`): at least 1. A sensitive change (`isSensitive`) needs a person's review, or `STRICT_REVIEWS` (2) different reviewers. The owner's own recorded verdict doesn't count toward the owner's own merge (Decision M3-c). | `no-review`: "No independent review of this exact commit." / `strict-reviews` | M-4, Decision 5 |
| 15 | **The last look, with no `await` between it and the merge call:** `revision` unchanged; the stop off; the head from step 6 unchanged; the base still in `OWNER_BASES`. | `void`: "Something changed during the checks (the stop, or the head), so this attempt is void." | M-7 |
| 16 | **Audit `owner-merging`**, with the base, `baseSha`, the required check names and the counted reviews. It must be written. | `audit-failed` | M-8 |
| 17 | `ops.merge(n, sha, 'squash')`, i.e. `gh pr merge <n> --squash --match-head-commit <sha>`. GitHub refuses it if the head moved or a branch rule isn't met. | `github-refused`, with GitHub's words (at most 200 characters) | M-2 |
| 18 | **Re-read** (`ops.pull`): it must be `MERGED`, with `mergeCommit`. Then audit `owner-merged`. | `not-merged-after`: "GitHub didn't report it merged." | — |
| 19 | **Tree post-check** (new `ops.treeOf`): the merge commit's tree must equal the head commit's tree. Equal: audit `tree-verified`. Different: audit `tree-mismatch`, plus an office toast. Either tree unreadable: audit `tree-unverified`. | Merged, so the answer is `ok: true` with `tree`. A mismatch says: "Merged, but the merged tree isn't the head you approved: main moved during the merge. Nothing was reverted. Open a revert PR if it's wrong." | M-5 |

**Why the tree check is exact:**
- Before the merge, `behind_by === 0` means the head already contains the base's tip. A squash of it then produces
  exactly the head's tree.
- `--match-head-commit` pins the head, but not the base. If `main` moves in the moment between step 12 and step 17,
  the squash combines the two, and the trees differ.
- Step 19 catches exactly that. **It never reverts by itself** (plan §1.2 M-5). It records, alerts and says so on
  screen.

**After the merge:**
- The card leaves the tray at the next QA recompute, when the PR is no longer open.
- The Record view shows the answer.

**Not in S4-M3:** *Hold*, *Release hold* and *Ask for changes* keep answering `not-available`. They need:
- a hold store;
- the observer's `heldBy`, which is `null` today (`icathos/server/live-approvals.ts:12`);
- delivery to the author worker.

That is a separate proposal with its own paths. Their audit kinds are reserved here (§4), so that the follow-up
doesn't need another change to the GOVERNANCE kind list. `qa.requestCorrection` is **not** used for `behind`: it
does nothing unless automatic merging is on (`qa/service.ts:381-384`).

---

## 3. The two new GitHub reads (`src/server/gh-merge.ts`)

Both are read-only `gh api` calls, with inputs validated like `diff()` (`:57`).

| Method | Call | Returns |
| --- | --- | --- |
| `compare(base, sha)` | `gh api repos/{owner}/{repo}/compare/<base>...<sha> --jq '{status, ahead_by, behind_by, base: .base_commit.sha}'` | `{ status, aheadBy, behindBy, baseSha }`. A missing number or a SHA that isn't hex throws, which refuses. |
| `treeOf(sha)` | `gh api repos/{owner}/{repo}/git/commits/<sha> --jq .tree.sha` | The tree SHA (40 hex), or throws. |

Nothing in `gh-merge.ts` changes otherwise. `merge()` stays exactly as it is.

---

## 4. The audit trail

**The same append-only file:** each floor's `merge-audit.jsonl`, mode 0600, never rewritten. The rules stay as
they are today:
- A line that can't be written **stops the merge before** `gh pr merge` runs (steps 5 and 16).
- After the merge, a line that can't be written is reported in the answer ("Merged, but the office's record couldn't
  be written") and in the console. The merge is not undone.

**New `AuditKind`s** (in `src/shared/protocol/merge.ts`, and in the `KINDS` set in `store.ts:11`):

| Kind | Written when | Fields beyond `at, repo, kind, by, pr, sha` |
| --- | --- | --- |
| `owner-approve-click` | the confirmation was accepted (step 5) | `byId`, `method: 'squash'`, `source: 'icathos-desktop'` |
| `owner-refused` | any check failed (steps 1–18) | `byId`, `code`, `reasons[]` (12 × 300 characters at most, as today) |
| `owner-merging` | just before `gh pr merge` (step 16) | `byId`, `base`, `baseSha`, `requiredChecks[]` (≤ 20 × 100), `reviews[]` (≤ 6 of `{reviewer, provider, kind, at}`) |
| `owner-merged` | GitHub reports MERGED (step 18) | `byId`, `mergeCommit` |
| `tree-verified` / `tree-mismatch` / `tree-unverified` | after the merge (step 19) | `headTree`, `mergeTree` (when read) |
| `owner-changes-asked` | **reserved** for the follow-up | `toWorkerId`, `textLength`. The text itself goes to the worker's conversation, never to the record. |
| `owner-hold` / `owner-hold-released` | **reserved** for the follow-up | `reason` (≤ 300) |

**Rules for the record:**
- **`by`** is the owner account's current name, and **`byId`** is its id. Both come from the session, never from a
  typed name (plan §1.5).
- **`store.ts`** bounds every new field when it writes, as it does `reasons` today (`:209`). It reads only known kinds
  (`:248`).
- **On restart,** an `owner-merged` line puts `pr@sha` into `merged`, just as `merged` does (`:197`). That stops the
  automatic merge from ever trying that commit again, and stops a second owner click.
- **Never in the record:** a token, a cookie, the desktop-proof key, the "Ask for changes" text, or a session id.

**The shared in-flight set:**
- `MergeService`'s private `inFlight` (`service.ts:59`) moves into `FloorMergeStore` as `inFlight`.
- `attempt()` uses it, and refuses while **any** merge on the floor is in flight. That's four lines: the field at `service.ts:59` goes, and its uses at `:379`, `:387` and `:491` read the store's set.
- As a result, an automatic merge and the owner's merge can never run at the same time on one repository (M-7).

**Where it shows:**
- In the classic merge panel, as it is today.
- The Icathos Record view lists this window's own requests today (fuzyb/agent-office#72). Showing the office's record
  there needs the record in the feed, which is a later observer change with its own proposal. It isn't in S4-M3.

---

## 5. What the "same user" limit means

There are two senses, and neither one changes with S4-M3. Both are said on screen and in the docs (plan §1.7).

**1. The same GitHub account, for everyone.**
- Every agent and Sky use one GitHub login (`src/shared/qa.ts:6-7`: "Every agent here shares one GitHub account").
- On GitHub, the author of every PR, every review comment and the merge all look like that one account.
- So GitHub can't tell who wrote, who reviewed or who merged. Its "required approving review" can't express
  independence, and an approval on GitHub proves nothing.
- **What that means for S4-M3:**
  - Independence lives **only** in the office's own records. A review counts only when the office recorded it
    against that commit, from a worker that didn't do the work (`judge()`, `shared/qa.ts:97-109`), or from a person.
  - The merge is recorded as the owner's in the office's record (`by`, `byId`). GitHub just shows the shared
    account.
  - Step 14 doesn't count the owner's own recorded verdict toward the owner's own merge (Decision M3-c). Otherwise
    the person merging would also be the "independent" reviewer.

**2. The same Windows user, on the office's machine.**
- The office, every worker, the desktop app and any other local program run as the same OS user.
- Anything running as that user can:
  - read the desktop-proof key (on Windows it inherits the data folder's ACL: that user, SYSTEM and Administrators);
  - use Sky's `gh` sign-in to run `gh pr merge` directly, with no Icathos involved.
- **So the owner check and the desktop proof keep out:**
  - web pages and other sites;
  - phones and browsers;
  - other devices;
  - proxies and tunnels;
  - shared-password guests and other accounts.
- **They do not keep out** a program running as Sky's user, and that includes a worker that ignores `AGENTS.md`.
  This is the same as Mission Control and as `gh` itself.
- **The backstops:**
  - GitHub's branch protection: required checks, enforced for administrators.
  - `AGENTS.md`, which forbids agents to merge.
  - The record: a merge with no `owner-merging` or `merging` line didn't come from the office.

  Noticing such merges automatically is Decision M3-d.

---

## 6. The exact path list

Every path was checked with the office's own `isGovernance` (`src/shared/merge.ts:73`) on `main` `fe180b1`.

### 6.1 Changed or added by S4-M3

| Path | Change | GOVERNANCE |
| --- | --- | --- |
| `src/server/merge/owner.ts` | **New.** `OwnerMergeService`: the checks in §2.2, `OWNER_BASES`, the codes. | **GOVERNANCE** |
| `src/server/merge/store.ts` | The new kinds in `KINDS`. Bounds on the new fields. `owner-merged` counts toward `merged`. `inFlight` moves here. | **GOVERNANCE** |
| `src/server/merge/service.ts` | Uses `store.inFlight` instead of its own (four lines: `:59`, `:379`, `:387`, `:491`), and refuses while any merge on the floor runs. Nothing else. | **GOVERNANCE** |
| `src/shared/protocol/merge.ts` | `AuditKind` gets the kinds in §4. `AuditEntry` gets the optional fields in §4. The `OwnerMergeResult` and `OwnerMergeCode` types. | **GOVERNANCE** |
| `src/server/gh-merge.ts` | `compare()` and `treeOf()` (§3), read only. | **GOVERNANCE** |
| `src/server/floor.ts` | Builds `ownerMerge = new OwnerMergeService(…)` beside `merge` (`:272`), sharing `merge.store`, `ctx.mergePolicy`, `this.qa` and `this.github`. | **GOVERNANCE** |
| `tests/auto-merge-owner.test.ts` | **New.** The service (§7.1). | **GOVERNANCE** |
| `tests/auto-merge-owner-route.test.ts` | **New.** The route-to-service wiring and who can't reach it (§7.2). | **GOVERNANCE** |
| `docs/auto-merge.md` | One short section: the owner's merge is a person's merge, separate from automatic merging. It doesn't need the operator gate or a policy, the emergency stop blocks it, and it writes the same record. | **GOVERNANCE** |
| `src/server/http/routes/icathos.ts` | `approval.merge` calls `floor.ownerMerge.merge()` instead of answering `not-available`. The floor is found by repository. `IcathosCtx.floors` gets `values()`. | not GOVERNANCE. **Authorization is owner-reserved** (`icathos/BACKEND-FEASIBILITY.md:76`), so it's included in Sky's OK. |
| `src/server/http/routes/icathos-owner.ts` | `NOT_WIRED['approval.merge']` is removed. `OwnerRefusalCode` takes the service's codes. | not GOVERNANCE (owner-reserved, as above) |
| `tests/icathos-owner-route.test.ts` | Its merge cases expect the service's answers instead of `not-available`. | not GOVERNANCE |
| `icathos/api/approvals-protocol.ts` | `ApprovalErrorCode` gets `stopped`, `busy`, `behind` and `refused` (all the other check failures, with the reasons in `message`). The `ok: true` result gets optional `mergeCommit` and `tree`. Additive, still API v2. | not GOVERNANCE |
| `icathos/tests/backend/approvals.test.ts` | The new codes and fields. | not GOVERNANCE |

The two route files came with fuzyb/agent-office#63, now on `main`.

### 6.2 Read or called, and NOT changed

- `src/shared/merge.ts` — GOVERNANCE.
- `src/shared/qa.ts`, `src/server/qa/service.ts` — GOVERNANCE.
- `src/server/gh-checks.ts` — GOVERNANCE.
- `src/server/github.ts` — GOVERNANCE. This includes `GitHub.merge()`, which is never called.
- `src/server/office/floors.ts` — GOVERNANCE.
- `src/server/ws/handlers/merge.ts`, `index.ts`, `common.ts` — GOVERNANCE. There's no new socket message.
- `src/server/hooks/office-workers.ts` — GOVERNANCE. There's no worker route.
- `src/server/merge/gate.ts` — GOVERNANCE.
- `src/client/ui/merge.ts` — GOVERNANCE. It lists the new kinds generically.
- `icathos/shell/*`. Sending the desktop proof from the shell is item 1 of 7340608824 and S4-M6, not S4-M3.
- `icathos/panels/tray/*`. The tray already reads any answer in the office's words. Showing `tree: 'mismatch'` as a
  warning is a small follow-up in the panels lane.

If the code turns out to need any path that isn't in §6.1, the work **stops** and the Chief brings it to Sky.

---

## 7. The tests planned

They run with stubbed `MergeOps`, checks and QA, like `tests/auto-merge.test.ts`. There's no real GitHub and no
real `gh`. The stub records every argument list.

### 7.1 `tests/auto-merge-owner.test.ts` (the service)

1. **The whole flow:**
   - The audit lines come in order: `owner-approve-click`, `owner-merging`, `owner-merged`, `tree-verified`.
   - `merge(n, sha, 'squash')` is called exactly once with the exact SHA.
   - No `gh` argument list ever contains `--admin`, `--auto`, `--delete-branch` or `--force`.
2. **Every refusal in §2.2, one test each.** Each gets one `owner-refused` line with its code, and **no merge call**:
   - the stop is on;
   - the wrong repository;
   - a confirmation typo, including a leading hash sign;
   - already merged;
   - busy;
   - the head moved at the fresh read;
   - a draft, a closed PR, a fork, a base that isn't `main`;
   - an unreadable diff;
   - 100 files (cut off);
   - a GOVERNANCE path without the line, a billing path without the line, and the line one character off;
   - `canMerge` false;
   - required checks `null` or `[]`;
   - `BEHIND`, `DIRTY`, `UNKNOWN`;
   - `behind_by: 1`, and `ahead_by: 0`;
   - QA not ready;
   - a review at the previous SHA;
   - a review by the author's worker;
   - a strict change with one reviewer;
   - only the owner's own recorded verdict (Decision M3-c).
3. **Races:**
   - The stop is pressed during each `await` (pull, diff, `canMerge`, required checks, compare, reassess). The attempt
     is void, with no merge.
   - Stop then resume during the checks: still void.
   - The head moves between the fresh read and the reassess: refused.
4. **One at a time:**
   - Two clicks at once give one merge; the second is `busy`.
   - An owner click while an automatic attempt is in flight is `busy`, and the other way round. This uses the shared
     set in `service.ts`.
   - After the owner's merge, `MergeService.attempt()` skips that commit as already merged.
5. **The record:**
   - An unwritable record at step 5, and again at step 16: no merge call either way.
   - After a restart, a reloaded store has `pr@sha` in `merged`.
   - The new fields are bounded.
   - No line contains a token-shaped value, the proof key or a cookie (a scan of the test's record).
6. **The tree:**
   - Equal trees: `tree-verified`.
   - Different trees: `tree-mismatch`, a toast, `ok: true` with `tree: 'mismatch'`, and **no revert or other write
     call**.
   - Either read throws: `tree-unverified`.
7. **Not gated by the operator:**
   - It merges with `AGENT_OFFICE_AUTOMERGE` unset and no repository policy.
   - The emergency stop still blocks it.
   - It never changes the policy, the gate or the approvals.
8. **GitHub refuses:** `github-refused`, with its words cut to 200 characters. Nothing is recorded as merged.

### 7.2 `tests/auto-merge-owner-route.test.ts` (who reaches it)

1. A merge from the owner, on the desktop, with the proof, reaches the service with `by` from the session's account.
   A `name` in the body is ignored.
2. Each of these **never calls the service** (spy count 0):
   - a guest;
   - another account;
   - no owner named;
   - a missing owner;
   - no proof, a wrong proof, or last run's proof;
   - a proxy header;
   - a non-loopback peer;
   - a bad shape;
   - a confirmation mismatch.
3. A repository on no floor: `unknown-approval`, with no call.
4. **Unreachable elsewhere** (a source scan):
   - Only `src/server/http/routes/icathos.ts` and `src/server/floor.ts` refer to `ownerMerge`.
   - No socket handler, worker hook route or MCP tool does.
   - The hook routes reject a body of type `approval.merge`.

### 7.3 Updated

- `tests/icathos-owner-route.test.ts`: merge answers come from the service. Hold, release and ask-changes stay
  `not-available`.
- `icathos/tests/backend/approvals.test.ts`: the new codes parse, and `mergeCommit` and `tree` are optional on
  `ok: true`.

### 7.4 Run before each head

- The office tests, minus the `dsh`, `repos`, `workers`, `clone` and `install` files on Windows.
- `size.test` (`floor.ts` stays under its budget).
- The full Icathos suite.
- `isGovernance` over the changed paths, matched against §6.1.
- **Two security-lens reviews, and the merge on Sky's OK.**

---

## 8. What stays forbidden

- **Never `--admin`, `--auto`, `--delete-branch`, a force push, or any change to branch protection, settings,
  Actions, secrets or releases.** `MergeOps.merge()` stays the only merge call.
- **Squash only** (Decision 4). There is no method field the service would honour.
- **No override:** a failed check, a missing review, missing required checks, a branch that is behind, or an unseen
  file list is refused. There's no "merge anyway", and nothing is typed to get round it (Decisions 5, 6 and 7).
- **Nobody but the named owner, and only from the desktop app with this run's proof.** This excludes:
  - a browser or phone;
  - a guest or another account;
  - a worker or an agent.
- **No `gh pr merge` by an agent,** and no MCP tool, worker route or socket message that reaches the owner's merge.
- **No automatic revert.** A tree mismatch is recorded, raises an alert and offers "open a revert PR". A person
  decides.
- **The owner's merge never opens the operator gate, never sets a repository policy, and never resumes the emergency
  stop.** Automatic merging stays exactly as `AGENTS.md` and `docs/auto-merge.md` define it.
- **No `GitHub.merge()`** (the classic dialog's call) from Icathos.
- **No token, cookie, proof key, session id or "Ask for changes" text** in the record, a log, the answer or the
  renderer (M-10). The office uses Sky's own `gh` sign-in, as it does today.
- **No PR from a fork, no PR into a branch other than `main`,** and no repository without a floor in this office.
- **The decision and spend cards stay read only.**

---

## 9. Order

1. Done: fuzyb/agent-office#63 merged, so the route and the desktop proof are on `main`.
2. Sky OKs this design and the paths in §6.1.
3. S4-M3 is one PR, from fresh `main`, with only those paths. It gets two security-lens reviews and merges on Sky's
   OK.
4. **Until the shell sends the desktop proof** (item 1 of 7340608824, then S4-M6), nothing can reach the merge. The
   route refuses every merge as `desktop-only`. So S4-M3 can merge and sit unused, safely.

---

## 10. Decisions for Sky

Each has a recommended default, which is **not approved**.

| # | Decision | Options | Recommended |
| --- | --- | --- | --- |
| M3-a | Which base branches the owner may merge into | (a) **`main` only**, in every repository. (b) Each repository's default branch, read from GitHub. | (a) |
| M3-b | When the merged tree doesn't match the head | (a) **Record, alert and offer "open a revert PR"; never automatic** (as plan M-5). (b) Open a revert PR by itself. | (a) |
| M3-c | Does the owner's own recorded review count toward the owner's own merge? | (a) **No:** worker reviews and other people's reviews count, plus a QA Director verdict the owner imported (one with a review `reference`). (b) Yes, as QA counts it today. | (a) |
| M3-d | Merges that didn't come from the office (the "same user" limit) | (a) **Later:** a follow-up that records `merged-outside` when the GitHub sync sees a merge with no office line. (b) Nothing. | (a), as a separate proposal |
