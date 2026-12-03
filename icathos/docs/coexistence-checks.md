---
task-id: icathos-s4-s1
project: icathos
status: results; tests in tests/icathos-coexistence.test.ts
written: 2026-12-02
source: icathos/docs/stage4-plan.md section 5.3 and the S4-S1 row of section 6
---

# Co-existence checks: Icathos's office beside Mission Control (S4-S1)

**What this is:** the results of S4-S1's checks, which the runbook's go/no-go list needs before Phase A (`switch-over.md`, G-4).
- Each check is pinned by a test in `tests/icathos-coexistence.test.ts`, so a later change that breaks co-existence fails there.
- **No state was copied.** Nothing under `hq-2-rts`, `hq-2-work`, `hq-2-tauri` or any `tools/mission-control` was read, run, stopped or edited for this; the checks read only this repository.
- The tests run in throwaway folders, with a stand-in GitHub and no network.

## Results

| # | Check | Result | What the test shows |
| --- | --- | --- | --- |
| 1 | **Office home and port** | **Pass, with one condition** | `--port 4610` and its own `--home` give an office on 4610, loopback only, with every file under `<home>/.agent-office`. Two homes never share a data folder. **The condition:** the default port is **4600**, the classic office's, which Mission Control's bridge probes. Icathos's launcher must always pass `--port 4610` (runbook G-1). |
| 2 | **Branch prefix and worktree root** | **Pass** | Every worker branch is `office/<slug>` (`BRANCH_PREFIX`), never `hq-agent/` or `galexii-`. Worktrees go under `<project>/.agent-office/worktrees`. Making one leaves an existing `hq-agent/...` branch untouched. The office's clean-up only lists `refs/heads/office/*`. |
| 3 | **The QA scan's scope** | **The plan's assumption is wrong. Safe only while automatic merging stays off.** | The QA board assesses **every** open PR on a floor's repository: no head-branch filter exists, so Mission Control's `hq-agent/...` and `galexii-...` PRs are assessed too. With `AGENT_OFFICE_AUTOMERGE` not `enabled` (the Stage 4 rule), nothing is reviewed unattended: no assignment, no prompt, no hire. **If automatic merging were on, an idle Icathos reviewer *would* be given a Mission Control PR** (the test pins this too). |
| 4 | **Owner-inbox exclusivity** | **Explicit Phase B hand-over required** | Decision 21 adds an off-by-default, CLI-only [reader](../../docs/owner-inbox.md). Sky stops Mission Control's reader first, manually supplies the baseline and Icathos `fuzyb/agent-office` floor id, then enables the office reader. The kill switch wins. Only that floor's single available Chief receives. Tests cover off/default, recipient holds, re-fetch, in-flight/unconfirmed recovery and metadata-only records; the Phase A no-reader assertion needs updating for this feature. No operational hand-over was performed. |
| 5 | **No state copied** | **Pass** | The office's code never names Mission Control's folders or files: `hq-2-*`, `mission-control`, `merges.local.jsonl`, `agent.local.runs`, `runtime.local.jobs` or `hq-agent-worktrees`. |

## What check 3 means, and the options

**The plan said (section 5.3)** "Icathos's QA skips `hq-agent/*` and `galexii-*` heads". **The code doesn't.** Today that's harmless, because:
- **Unattended review never runs while the gate is closed** (`AGENT_OFFICE_AUTOMERGE`). The runbook keeps it closed through Stage 4 (G-3).
- **Icathos's office only sees a repository it has a floor for.** Mission Control's PRs show on Icathos's board only if Sky gives Icathos a floor for `fuzyb/ai-operations-hq` or Galexii's repository.

**The rule until something changes:** don't assign reviews of `hq-agent/...` or `galexii-...` PRs from Icathos's board. Mission Control's autopilot reviews those.

**A real head filter would be a GOVERNANCE change.** It touches `src/server/qa/service.ts`, `src/shared/qa.ts` and possibly `src/server/floor.ts`; all three are GOVERNANCE by `isGovernance`. So it's **Sky's decision**, in its own PR, and needed before any repository's automatic merging is turned on while Mission Control still runs.

**Correction for the runbook:** `switch-over.md` section 4 (fuzyb/agent-office#64, in review) says the QA row was "verified in S4-S1". It should say it holds **only while automatic merging is off**, and add the board rule above.

## How to re-run

```sh
node --import tsx --import=#tests/css --test tests/icathos-coexistence.test.ts
```

Run it again after any update to Icathos's office (runbook section 4: when Phase A starts, after updates, and before Phase B).
