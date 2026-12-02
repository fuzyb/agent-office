<!-- The Claude Chief's handoff for icathos-s3-backend, saved as of 2026-12-02 from F:\Ai-Projects\HQ\scratch\chief\icathos-s3-backend-brief.md. Verbatim. -->

# Handoff: icathos-s3-backend (Stage 3, Talk and track: data, feeds and commands)

You are the Developer. Read roles/developer.md and AGENTS.md first.

## Context
- Icathos Stage 2 is accepted (HQ issue fuzyb/ai-operations-hq#26, comment 7331387038).
- **Stage 3, from the spec** (`F:\Ai-Projects\HQ\scratch\chief\icathos-spec.md`):
  - chat (to the Chief, one unit or a district);
  - the morning rundown and evening wrap-up;
  - worker-to-worker talk (beams plus a team channel);
  - a task board on live data;
  - progress bars (task steps done out of planned; project tasks toward a milestone);
  - inline media;
  - **Pause.**
- **The gate:** Sky runs a full day in it.
- **Repo:** `fuzyb/agent-office`, from fresh `origin/main` (recheck it; it includes the #21 API contract and the #35 read-only observer: `src/server/observer.ts`, `icathos/server/live-adapter.ts`, `GET /api/observer`).
- **You own:** `icathos/api/`, `icathos/server/` and `icathos/tests/backend/`.
- **Scene owns** `scene/` and `shell/`. **Panels owns** `panels/` and `board/`. Contract requests reach you through the Claude Chief.

## Step 1: a design note and contract draft, FIRST (no office-side code yet)
Write `icathos/docs/stage3-backend.md` in a PR, covering:
1. **Read-side data** Stage 3 needs, and where each comes from in agent-office:
   - task titles and progress (steps done out of planned);
   - last message and its time;
   - the team channel and worker-to-worker messages;
   - rundown inputs (shipped, in progress, blocked, needs-you, usage left);
   - districts and milestones;
   - inline media references (screenshots and recordings on tasks).

   Give the exact office source for each. Missing facts stay "unknown".
2. **Commands** (Stage 3 adds the first writes):
   - Talk (send a message to one worker, the Chief or a district);
   - **Pause and resume** a worker;
   - Assign is optional, only if it's trivial.

   For each, give **the exact office-side files and functions it would touch, the auth model** (existing session, same-origin, CSRF protection, per-command allowlist), what it must never do (no merge, no deploy, no settings, no hiring), and the tests.
3. **The exact list of office-side paths** (anything outside `icathos/`) you'd need, **marking which are GOVERNANCE paths** (the list in `src/shared/merge.ts`). **Commands and any governance path need Sky's explicit OK before you write them.** The Claude Chief takes the list to the owner.
4. **The contract additions:** typed events and commands in `icathos/api/`, versioned, backward-compatible with v1, with fixture data. You may build these now, fixture-backed, since they're under `icathos/` and need no office change.

## Rules
- Install nothing; borrow node_modules per the existing recipe (per-entry junctions; unlink them, and never delete recursively).
- **Never touch `mission-control` or `hq-2`.** Never run the `dsh`, `repos`, `workers`, `clone` or `install` test files on Windows.
- **No session values or passwords** in code, tests, messages or evidence.
- Small PRs, no stacking. Post "FINAL HEAD for review: <SHA>. Author queue drained" when a PR is ready, then freeze it. Each PR gets two reviews (a Codex reviewer for cross-provider and security, plus a Claude reviewer).
- Work in the foreground only; commit and push before stopping.
- End each turn with the PR link and head.

## SKY RULE (fuzyb/ai-operations-hq#26 7331425011)
In agent-office PR bodies, comments and commit messages, NEVER write a bare `#N` or `HQ #N`: the fork links it to UPSTREAM AgentSystemLabs/agent-office and pings them. Always write the full form (`fuzyb/ai-operations-hq#26`, `fuzyb/agent-office#36`). Only the squash suffix `(#N)` is OK. Never mention, link to or open anything on AgentSystemLabs/agent-office.

## Stacking (7331457417)
While CI is blocked, you MAY branch Stage 3 work from an APPROVED, frozen head (say which head in the PR body). Never stack on an unapproved head.
