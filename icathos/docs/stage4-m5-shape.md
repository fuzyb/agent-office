# S4-M5 shape proposal: approvals in the feed

**Status: [Proposed], for Sky's OK.** This is the document only; no code changes with it.

S4-M5 (`stage4-plan.md` §1.6 and its §6 row) puts the office's QA "ready" list into the feed:
- the read-only observer (`GET /api/observer`) learns where each open pull request stands in the office's QA;
- the live side of Icathos turns the ready ones into `Approval` events (the API v2 approvals stream from
  fuzyb/agent-office#56).

That **adds to the read-only observer shape Sky approved** (7320139175, as the plan cites it). So, as the plan says,
Sky OKs the new shape before any code is written. This document is that shape: every field added, what stays
private, where each field comes from, the paths each change touches, and the tests planned.

## 1. What the observer sends today (unchanged by this)

`src/server/observer.ts` on `main` sends a whitelisted projection:
- **workers:** id, floor, name, role, provider, status and times, task name, PR number, last reply, checklist;
- **queue tasks:** id, status, worker, title, PR number;
- **floors:** id, name, repository;
- **pull requests:** number, title, state, draft, check rollup, branch, update time;
- **plan limits:** windows and reading time.

fuzyb/agent-office#62 (in review) adds each floor's meeting room and each worker's `paused` flag. **Nothing in
this proposal changes or removes any of those fields.**

## 2. The fields added

**One new list, `qa`, of `ObservedQaPr`:** one per open pull request the floor's QA service has assessed.
- It's in the snapshot as `qa: ObservedQaPr[]`.
- It's in the event log as `{ t: 'qa', floor, prs: ObservedQaPr[] }`, sent only when a floor's list changes.

```ts
interface ObservedQaPr {
  floor: string;            // the floor (an Icathos district)
  number: number;           // the pull request's number
  sha: string;              // the head commit everything below is about (40 hex)
  state: 'awaiting' | 'failed' | 'needs-review' | 'blocked' | 'ready';
  reviewsNeeded: number;    // independent reviews of this commit it needs (1, or 2 for the strict tier)
  reviews: {                // only the reviews that COUNT at this head (at most 8)
    reviewer: string;       // a worker's name, or "A person (recorded in the office)": see Decision 3
    provider: 'claude' | 'codex' | null;
    at: number;             // when it was recorded (ms)
  }[];
  changesAsked: boolean;    // a review of this head asked for changes
  checks: {                 // counts only, never check names or links
    passed: number; failed: number; pending: number; missing: number;
    exact: boolean;         // counted on this exact commit (asked of GitHub by its SHA), not the board's list
  };
  risk: ('ci-workflow' | 'install' | 'dependencies' | 'security' | 'source' | 'tests' | 'docs' | 'other' | 'unknown')[];
  ownerOnly: string[];      // why only the owner may merge it, in plain words (at most 12 × 300 characters)
  updatedAt: string;        // GitHub's update time of the pull request (ISO)
}
```

**The `ownerOnly` reasons** are worked out in the observer, from the pull request's changed-file list that the
office already holds. They use the office's own rules, imported, never copied:
- **GOVERNANCE:** the files that `isGovernance` marks, for example "it changes files only the owner merges:
  src/server/floor.ts".
- **Money:** `financialReasons({ files, title })`.
- **A fork:** "it comes from a fork: merge it on GitHub" (M-6).
- **An unseen file list:** no list, or a list cut off at `FILES_SEEN_MAX`: "its file list is incomplete:
  merge it on GitHub" (M-6).

**The live side** turns each `ready` entry into an `Approval`:

| `Approval` field | From |
| --- | --- |
| `id` | `approvalIdOf(floor's repo, number)` |
| `kind` | `pr` |
| `repo` | the floor's repository (a floor without one gives no approvals) |
| `pr` | `number` |
| `headSha` | `sha` |
| `title` | the observed pull request's `title` (already in the approved shape) |
| `summary` | `null` (no plain-words summary source yet) |
| `verdict` | `{ state: 'approve', reviews }` |
| `checks` | `passing` when `exact` and nothing failed, pending or missing; otherwise not ready |
| `risk` | the categories, in plain words |
| `ownerOnly` | `ownerOnly` |
| `mergeOrder` | `null` (the office keeps no merge order yet) |
| `heldBy` | `null` until holds exist (S4-M4) |
| `media` | `[]` |
| `source` | `office` |
| `updatedAt` | `updatedAt` |

A pull request that leaves `ready`, closes, or moves to a new head gives `approval.remove`. A new head is a new
assessment, and a new card only once it's ready again.

## 3. What stays private (never stored or sent)

From the QA service and its store:
- the **reasons text** (it names workers and checks);
- each review's **summary**, its **reference** (a QA Director review id), its id and its `by` (the recording
  connection's name, self-asserted for a shared-password guest, `stage4-plan.md` §1.4);
- reviews that **don't count** (stale, not independent, unverifiable, comments) and their `why`;
- **who has a review assigned** and since when;
- the **authors** (worker names and ids) and `authorsKnown`;
- the **QA policy** (`merge: auto | human`) and `requiredKnown`.

From GitHub and the merge service:
- the **check names and links**, the pull request's **URL**, **body**, **GitHub author** and **labels**;
- the **changed-file list itself** (only the `ownerOnly` reasons derived from it), and any **diff**;
- `mergeable` / `mergeState`;
- the **merge store** (`merge-approvals.json`, `merge-audit.jsonl`) and the **operator gate**.

Never anywhere: a token, a cookie or a credential. The observer still reads no file and runs nothing.

## 4. Where each field comes from in `src/`

The observer gets it the way it gets the meeting room in fuzyb/agent-office#62:
- **live:** the floor already broadcasts `{ t: 'qa.state', state }` through `ctx.emit` (`src/server/floor.ts:270`).
  The observer's existing tap sees every floor message (`src/server/office/floors.ts:84`,
  `ctx.observer.see(floor.id, msg)`).
- **on connect** (`sync`): `floor.qa.state()` (`src/server/qa/service.ts:117`).
- **the file list** for `ownerOnly`: `floor.github.extras(n)` (`src/server/github.ts:216`).

**No GOVERNANCE file changes.**

| Field | Source |
| --- | --- |
| `number`, `sha`, `state`, `reviewsNeeded`, `updatedAt` | `PrAssessment` (`src/shared/protocol/qa.ts:90`), made by `assess()` (`src/shared/qa.ts:154`), kept and emitted by `QaService.recompute()` (`src/server/qa/service.ts:206`, emit at `:235`) |
| `reviews` | `PrAssessment.evidence` with `status === 'counts'` (`judge()`, `src/shared/qa.ts:97`): `reviewerName` / `reviewerProvider` (`QaEvidence`, `src/shared/protocol/qa.ts:39`) and `at` |
| `changesAsked` | `evidence` with `status === 'not-approval'` and `verdict === 'changes'` (the same test `assess()` uses at `src/shared/qa.ts:180`) |
| `checks` | `PrAssessment.checks` (`CheckSummary`, `src/shared/protocol/qa.ts:21`): the counts, `missing.length`, and `source === 'commit'` |
| `risk` | `PrAssessment.risk` (`riskOf()`, `src/shared/qa.ts:65`) |
| `ownerOnly` | `isGovernance` (`src/shared/merge.ts:73`), `financialReasons` (`src/shared/financial.ts:54`), `FILES_SEEN_MAX` (`src/shared/qa.ts:21`), on `PullExtra.files` and `.fork` (`src/server/gh-checks.ts:7`) |
| the floor's repository (for `id`) | already observed (`ObservedFloor.repo`) |

**Bounds:**
- every string is cut to its limit;
- at most 8 reviews and 12 reasons of 300 characters;
- `sha` must be 40 hex characters, or the entry is dropped;
- an unknown `state` or `risk` value is dropped, never guessed.

**When the S4-M3 merge runs,** it re-checks everything against GitHub, with the SHA-pinned diff, so the feed is
never what a merge trusts.

## 5. The paths each change touches

Checked with the office's own `isGovernance` (`src/shared/merge.ts:73`) on `main` at `080d905`.

**Changed:**

| Path | Change | GOVERNANCE? |
| --- | --- | --- |
| `src/server/observer.ts` | `ObservedQaPr`, `projectQaPr`, the `qa` list in `see`, `sync` and `snapshot`, the `qa` event, and `ObservableFloor` gains `qa.state()` and `github.extras()` (types only, read-only). 348 lines today, about 450 after (the budget is 600). | **no** |
| `icathos/server/observer-wire.ts` (from fuzyb/agent-office#62) | Validates the `qa` list and event; older observers still work | **no** |
| `icathos/server/live-approvals.ts` (new) | `LiveApprovalsAdapter`: the approvals stream (`ApprovalsSnapshot`, `applyApprovalEvent`) from the observer frames; commands answer `not-available` until S4-M4 | **no** |
| `icathos/server/live-adapter.ts` | Reads and skips `qa` events, so its `seq` stays in step (as with meetings in fuzyb/agent-office#62) | **no** |
| `icathos/tests/backend/observer.test.ts` | The guarded floor also allows `qa.state` and `github.extras` | **no** |
| `icathos/tests/backend/observer-approvals.test.ts` (new) | The tests in §6 | **no** |
| `src/server/http/routes/observer.ts` | **No change expected:** the route hands over the floors it already has | **no** |
| `icathos/docs/stage4-m5-shape.md` | This document | **no** |

**Read from, imported, never changed** (all GOVERNANCE):
- `src/server/floor.ts` and `src/server/office/floors.ts`;
- `src/server/qa/service.ts` and `src/server/qa/store.ts`;
- `src/shared/qa.ts` and `src/shared/protocol/qa.ts`;
- `src/shared/merge.ts` and `src/shared/financial.ts`;
- `src/server/gh-checks.ts`, `src/server/github.ts` and `src/server/merge/service.ts`.

## 6. The tests planned

Same style as the observer's existing tests: a guarded floor that throws on any other property, no office, no
process, no network.

1. **Whitelist:** a pull request whose QA record holds a sentinel in every private field yields exactly the
   `ObservedQaPr` keys. That covers reasons, review summaries, references, `by`, ids, assignment, authors, policy,
   check names and links, the URL and the file list. The sentinel is found nowhere in the snapshot or the log.
2. **Read-only:** `sync` touches only `qa.state` and `github.extras` (plus what it reads today). A test fails on
   any other floor, QA, GitHub or merge member, such as `assign`, `attest`, `reassess`, `ops` or `merge`.
3. **Only counting reviews:** stale, not-independent, unverifiable and comment reviews are left out. A person's
   review is named per Decision 3.
4. **`ownerOnly`:**
   - a GOVERNANCE path, a money path, a money title, a fork, no file list and a cut-off list each give their reason;
   - a plain change gives none;
   - the reasons are the office's own (`isGovernance`, `financialReasons` imported, with no copy of the patterns).
5. **Change detection:** an unchanged assessment is no event; a new head, a new state or a new review is one.
6. **Live approvals:**
   - `ready` becomes `approval.upsert` with every field as in §2;
   - leaving `ready`, closing, a new head, the floor going, or a floor without a repository each give
     `approval.remove` or nothing;
   - every record passes `approvalProblem`;
   - the stream's `seq` is contiguous across an observer restart (reconciled, as the track adapter does);
   - commands answer `not-available`.
7. **v1 and track unchanged:** `qa` events are read and skipped by the v1 live adapter, with `seq` in step, and an
   older observer without `qa` still works.
8. **Mutation checks** on each guard, each reverted, and the full Icathos suite and the office's tests (minus
   `dsh`, `repos`, `workers`, `clone` and `install`) on the merged tree.

## 7. Order

- **After fuzyb/agent-office#62 merges:** S4-M5 uses its `observer-wire.ts` and the meeting-room pattern. Until
  then it would have to copy that file, so it isn't started stacked on an unmerged PR.
- **After S4-M2:** done (fuzyb/agent-office#56 merged).
- **Holds** (`heldBy`) and the commands come with S4-M4. Until then the cards are read-only.

## 8. Decisions for Sky

1. **The shape in §2,** as the only addition to the observer for S4-M5. **Recommended: yes.**
2. **Which pull requests leave the office:**
   - **(a)** every open pull request the QA service assessed, with its state;
   - **(b)** only the `ready` ones.

   (a) lets the board say "needs review" or "author fixing" truthfully later, and it carries no field that (b)
   doesn't. **Recommended: (a).**
3. **The name on a person's review:**
   - **(a)** "A person (recorded in the office)";
   - **(b)** the recording connection's name (`by`).

   `by` is self-asserted for a shared-password guest (§1.4 of the plan), so it isn't a fact. **Recommended: (a)**
   until S4-M4's owner identity exists; then the owner account's own name.
4. **`ownerOnly` from the file list,** not the diff. The feed can't run `git diff`. The merge (S4-M3) re-reads the
   SHA-pinned diff and refuses anything the list missed. **Recommended: yes.**
