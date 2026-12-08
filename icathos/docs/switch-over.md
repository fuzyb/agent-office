---
task-id: icathos-s4-s2 (part 1: the runbook; the shortcut script is part 2)
project: icathos
status: runbook, docs only; Sky runs every step that changes the PC
written: 2026-12-02
source: icathos/docs/stage4-plan.md section 5 and the S4-S2 row of section 6
---

# Switching from Mission Control to Icathos: the runbook

> **Status (2026-12-08): where Icathos runs from.** Before the first staged release, Phase A runs Icathos from a checkout Sky started by hand (`<HQ>\icathos-trial\app`), updated by hand. After it, Icathos runs from the launcher: `%LOCALAPPDATA%\Icathos\launcher\Icathos.exe`, which Sky installs once with `install-icathos.ps1`. What works on each side, and the install steps, are in [one-click-launcher.md](one-click-launcher.md).

**What this is:** the order in which Sky moves daily work from Mission Control to Icathos, with Mission Control kept, unchanged, as **"Mission Control (backup)"**.

**Who does what:**
- **Sky runs every step that touches this PC:** starting, closing, hiring, and backing up or changing shortcuts.
- **Agents never edit Sky's shortcuts.** They never run, stop or edit anything in Mission Control's folders (`hq-2-rts`, `hq-2-work`, `hq-2-tauri`, or any `tools/mission-control`). They only read.
- **This document runs nothing.** The shortcut script is S4-S2 part 2. It will be reviewed separately, and only Sky runs it.

**Decisions it follows:** Sky approved the plan's defaults in fuzyb/ai-operations-hq#26 (comment 7331901325):
- **1 (a):** workers move to Icathos's own office;
- **21 (a):** Mission Control reads the owner inbox until Phase B;
- **22 (a):** Icathos hires at most 2 workers in Phase A;
- **23:** Icathos's office uses port 4610;
- **25 (a):** the shortcuts become "Icathos" and "Mission Control (backup)".

**Placeholders.** This repository is public, so machine paths are written as placeholders:
- `<HQ>`: Sky's HQ folder;
- `<Desktop>`: Sky's desktop folder;
- `<Taskbar>`: `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar`.

---

## 0. What is live today (read only, checked 2026-12-02)

| Thing | What it is | Changed by the switch? |
| --- | --- | --- |
| `<Desktop>\AI Operations HQ.lnk` and `<Taskbar>\AI Operations HQ.lnk` | Both start Mission Control: a hidden PowerShell runs `node native-launch.mjs` in `<HQ>\hq-2-rts\tools\mission-control`. That opens the Tauri window from `hq-2-tauri` on a free loopback port. | **Yes, in Phase C only, after a backup.** |
| `<Desktop>\AI Office.lnk` | A separate, classic Agent Office start script in Sky's user folder. Not Mission Control and not Icathos. | **No.** Leave it as it is. |
| `<HQ>\shortcut-backups\` | Earlier shortcut backups. Today it holds `AI Operations HQ.lnk`, `Desktop__AI Operations HQ.lnk` and `TaskBar__AI Operations HQ.lnk`. | **Added to only:** new backups get a date stamp, and nothing in it is overwritten. |
| Mission Control's live state | The git-ignored `*.local.json*` files, `agent.local.runs\` and `runtime.local.jobs\` in its folder. | **Never.** Nothing is copied, moved or imported. |
| Mission Control's worktrees | `<HQ>\hq-agent-worktrees\`, branches `hq-agent/...` (Galexii ones are `galexii-...`). | **Never.** |
| Closing Mission Control's window | When the window exits, `native-launch.mjs` stops the HQ service, and that **ends any turn still running.** | Never close it mid-turn (section 6). |

---

## 1. The rules that never bend

1. **Back up first.**
   - Every shortcut is copied into `<HQ>\shortcut-backups\` with a date stamp before anything changes it.
   - The copy is checked before the next step: it opens Mission Control.
2. **Nothing is stopped for the switch.**
   - Mission Control's workers finish their turns and PRs in Mission Control ("drain").
   - Sky closes Mission Control only when its *Workforce* shows nothing mid-turn.
3. **No state is copied.**
   - Mission Control's records stay where they are and stay Mission Control's: `merges.local.jsonl`, approvals, queue, owner records and `agent.local.runs\`.
   - Icathos starts with its own home, worktrees and audit.
   - Importing Mission Control's history would need its own reviewed plan.
4. **Mission Control stays installed and runnable,** as "Mission Control (backup)". It's never uninstalled or edited.
5. **Exactly one app reads the owner inbox** (the `@chief` notes on fuzyb/ai-operations-hq#26). It is Mission Control's until Phase B, and moves with one explicit switch (Decision 21).
6. **Going back is always one click:** open "Mission Control (backup)" (section 7).

---

## 2. Before Phase A: the go/no-go list

Each must be true before Icathos takes real work. Each is something Sky can see.

| # | Check | How to see it | If it fails |
| --- | --- | --- | --- |
| G-1 | Icathos's office runs on its **own home and port 4610**, not 4600 and not Mission Control's. | Icathos's window shows its office. The address bar or the launcher's log says 4610. | Don't start Phase A. Mission Control's bridge probes `127.0.0.1:4600`, and a clash would confuse it. |
| G-2 | **The owner is named** on Icathos's office: `agent-office accounts owner <name>`, run on this PC (S4-M4). | `agent-office accounts owner` prints Sky's account. | Merge, deploy and update stay refused. Talk, Hold and Ask for changes work as before. |
| G-3 | **Icathos's unattended merging stays closed** (`AGENT_OFFICE_AUTOMERGE` not `enabled`). | The office's merge panel says the gate is closed. | Stop. Only Sky's in-app merges happen in Icathos during Stage 4. |
| G-4 | The **S4-S1 co-existence checks** have passed (section 4): branch prefix, worktree root, the QA scan's scope, and owner-inbox exclusivity. | S4-S1's recorded results. | Don't start Phase A until each one is fixed or Sky accepts it in writing. |
| G-5 | **Mission Control shows nothing mid-turn** when Icathos's office is first started. | Mission Control's *Workforce*. | Wait. A start doesn't stop Mission Control, but a first start is when a mistake is most likely. |

---

## 3. Phase A: side by side, no switch

1. **Start Icathos's office** on its own home and port 4610: by hand from the checkout before the first staged release, or with one click on `Icathos.exe` after it ([one-click-launcher.md](one-click-launcher.md)). Mission Control keeps running.
2. **Hire a trial worker or two in Icathos** for real Icathos tasks: **at most 2** (Decision 22). Every current worker stays in Mission Control.
3. **Run the co-existence checks** (section 4) once with both apps busy.
4. **Use both for a while.** Hiring, talking, pausing and reviewing happen in Icathos for the trial workers, and everything else in Mission Control.
5. **Phase A is done** when Sky has signed off the Stage 4 quality bar in Icathos, with Mission Control still available (plan section 5.4). The sign-off is recorded on fuzyb/ai-operations-hq#26.

**Rolling Phase A back:** stop hiring in Icathos and let its workers finish. Nothing in Mission Control changed, so there's nothing to undo there.

---

## 4. Co-existence checks

Run them when Phase A starts, again after any update to either app, and once more right before Phase B.

| Risk | Check | Pass |
| --- | --- | --- |
| Both apps' review automation hires reviewers for the same PR. | List one PR that each app delivered, and see who reviews it. | Each app reviews only PRs its own workers delivered. Mission Control's autopilot already does. Icathos's QA board has **no** head filter: it assesses every open PR on a floor's repository, `hq-agent/...` and `galexii-...` included. This holds **only while automatic merging is off** (`AGENT_OFFICE_AUTOMERGE` not `enabled`, G-3), when nothing is reviewed unattended (S4-S1, `coexistence-checks.md` row 3). **Board rule:** don't assign reviews of `hq-agent/...` or `galexii-...` PRs from Icathos's board; Mission Control's autopilot reviews those. |
| Branch or worktree names collide. | Hire in Icathos, then look at the branch and folder it got. | Icathos uses its own branch prefix and worktree root (under its office's data folder). It never creates an `hq-agent/` branch, and never writes in `<HQ>\hq-agent-worktrees\`. |
| Two apps deliver the same `@chief` note. | Post one test note, and count the Chiefs who answer. | Exactly one app delivers it (Mission Control until Phase B). |
| Ports clash. | Look at both windows' addresses. | Icathos is on 4610. Mission Control is on its random loopback port, and never 4600. |
| Both apps hire against the same Claude and Codex plans. | Icathos's usage ledger, against Mission Control's busy limits. | Icathos has at most 2 workers in Phase A. Mission Control's limits are Sky's to change. The ledger shows the plan % as account totals only. |
| Unattended merges. | Mission Control's `HQ_AUTOMERGE`, and Icathos's merge gate. | Icathos's gate stays closed. Mission Control's autopilot is unchanged and merges only what it merged before. |
| Two apps poll plan limits. | Nothing to do. | Harmless: two extra CLI spawns every few minutes, and no model work. |

---

## 5. Phase B: the switch moment (Sky's click; nothing is stopped)

1. **New hires go to Icathos.** From now on Sky hires only in Icathos. Icathos's Phase A limit of 2 ends here.
2. **Move the owner inbox** (Decision 21; [reader runbook](../../docs/owner-inbox.md)). Sky stops Mission Control's reader **first**: set `HQ_OWNER_INBOX=off` and restart it when idle. In its inbox window, copy the last delivered comment id and note pending entries. Then run `agent-office inbox --dir <home> on --after <commentId> --floor <Icathos agent-office floor id>`. Sky supplies the id of the `fuzyb/agent-office` floor. Check `inbox --dir <home> status` for the expected baseline, one Chief and a good read; then Sky posts one test note and confirms it reaches only that Chief, once. Reconcile pending, dropped, gap or unconfirmed entries before declaring hand-over complete. The new reader is off by default; `AGENT_OFFICE_OWNER_INBOX=off` always wins. No agent reads the old reader's state or performs this switch.
3. **Drain Mission Control.**
   - Its existing workers finish their turns and PRs there. Sky keeps its window open while they do.
   - Answer their PRs and questions in Mission Control as usual.
4. **Close Mission Control only when its *Workforce* shows nothing mid-turn.**
   - If anything is mid-turn, wait.
   - Closing the window ends the service, and with it any running turn (section 0).

**Rolling Phase B back:**
- Run `agent-office inbox --dir <home> off`, then `status`. Sky reconciles pending/unconfirmed notes and sets Mission Control's cursor to the agreed last delivered id before turning its reader on. See the [rollback procedure](../../docs/owner-inbox.md#rollback). Hire there again.
- Icathos's workers finish in Icathos.
- Nothing was stopped or copied, so both apps are as they were.

---

## 6. What could interrupt running workers, and the rule for each

| What | Whose turns it ends | Rule |
| --- | --- | --- |
| Closing or restarting Mission Control's window | Every running Mission Control turn | Never while anything is mid-turn. The switch drains instead (section 5). |
| An Icathos office restart (Update & Restart, or closing its window) | Every running Icathos turn, on Windows | Update & Restart works after the first staged release only, and is **planned (L6–L8)**: it will default to *Restart when idle* (Decision 16), and *Restart now* will name the mid-turn workers first. Until then, an update is `install-icathos.ps1 -Update`, with Icathos closed and idle. |
| Update Galexii (the script) | It stops leftover Expo preview servers in the Galexii folder | Icathos's deploy runner refuses instead (D-7). Worktrees outside that folder are untouched either way. |
| Changing a shortcut while its app is open | Nobody's: a shortcut only starts things | Still, change shortcuts only with both apps idle, so a wrong click can't open a second copy mid-turn. |
| Running the shortcut script | Nobody's: it backs up, then edits shortcut files | Sky runs it (S4-S2 part 2), only after Phase B's drain. |
| A second Mission Control started by a backup shortcut while the first runs | Possibly both | Open "Mission Control (backup)" only when Mission Control isn't already running. |

---

## 7. Phase C: the shortcuts (backup first)

**This waits for two things:**
- **the first staged release:** Sky has run `install-icathos.ps1`, and the smoke test in [one-click-launcher.md](one-click-launcher.md) (sections 3 and 6) passed. The "Icathos" shortcut then points at **`%LOCALAPPDATA%\Icathos\launcher\Icathos.exe`**, with that folder as its working folder;
- the reviewed owner script (S4-S2 part 2).

**The order is fixed:**
1. **Both apps are idle** (section 6).
2. **Back up both shortcuts** into `<HQ>\shortcut-backups\`, with today's date in the name:
   - `Desktop__AI Operations HQ__<yyyy-mm-dd>.lnk`;
   - `TaskBar__AI Operations HQ__<yyyy-mm-dd>.lnk`.

   Existing backups are never overwritten.
3. **Check the backups.** Open each copy's properties, and see that its target and folder are Mission Control's (section 0).
4. **Make "Mission Control (backup)"** on the desktop, with exactly the old target, arguments and folder. Then open it once while Mission Control isn't running, and see Mission Control start. Close it again only when it's idle.
5. **Repoint the two "AI Operations HQ" shortcuts at `Icathos.exe`, and rename them "Icathos"** (Decision 25). The taskbar pin may need to be re-pinned by hand: Windows sometimes keeps the old icon.
6. **Open "Icathos"** and see Icathos's office on port 4610.
7. **Leave "AI Office" as it is.**

**If any step fails, stop and restore the backup from step 2.** Nothing else has changed yet.

**The script for steps 2 to 5: `icathos/launcher/owner/switch-shortcut.ps1`** (S4-S2 part 2).
- **Sky runs it, by hand,** in a PowerShell window of Sky's own. Agents never run it, not even with `-WhatIf` against the real shortcuts.
- **First with `-WhatIf`,** which prints the plan and changes nothing. Then again without it. The exact command is in the script's help (`Get-Help .\switch-shortcut.ps1 -Full`).
- **Every path is a required parameter,** so the script never defaults to the real shortcuts:
  - the desktop and taskbar folders;
  - the backup folder;
  - the Icathos launcher and its folder: `-IcathosTarget` is `%LOCALAPPDATA%\Icathos\launcher\Icathos.exe`, and `-IcathosWorkingDirectory` is its folder. The exact command is in [one-click-launcher.md](one-click-launcher.md) section 5.
- **What it does:**
  - **Checks first:** both shortcuts start Mission Control; "Mission Control (backup)" and "Icathos" don't exist yet.
  - **Asks you to type IDLE** (step 1).
  - **Backs up both shortcuts** with today's date, never overwriting (a second backup that day gets `-2`), and checks each copy byte for byte and by its target.
  - **Then makes the changes:** creates "Mission Control (backup)", creates "Icathos" on the desktop, and removes the old desktop shortcut.
  - **Undoes everything if any change fails,** newest change first: restores both shortcuts from the backups and checks them, removes what it created, and stops.
    - **Each undo step runs even if one before it failed.**
    - Anything it couldn't restore and check is printed as "COULD NOT VERIFY the restore: copy `<backup>` back to `<shortcut>` by hand". Anything it couldn't remove is printed as "COULD NOT REMOVE … delete it by hand".
    - The last line then says "NOT FULLY UNDONE". The backups are always kept and named.
- **One difference from step 5:** the taskbar's "AI Operations HQ" shortcut is repointed at Icathos **in place, keeping its file name**, because renaming a pinned shortcut's file can break the pin. Unpin it and pin "Icathos" again by hand if the old name or icon shows.
  - **Open "Mission Control (backup)" right after the run,** while Mission Control isn't running, and see it start. The script checks that shortcut's target, arguments and folder but can't open it, so step 4's check now comes after step 5. If it doesn't start, use the backups (section 8).
- **It never starts, stops or touches a running program,** and never reads or writes anything of Mission Control's except the two shortcut files.

---

## 8. Rollback, at any point

| Where you are | To go back |
| --- | --- |
| Phase A | Stop hiring in Icathos and let its workers finish. Keep using Mission Control. |
| Phase B | Move the owner inbox back to Mission Control and hire there. Icathos's workers finish in Icathos. |
| Phase C | Open "Mission Control (backup)". Or copy the dated backups from `<HQ>\shortcut-backups\` back to `<Desktop>` and `<Taskbar>` with their old names. Then stop hiring in Icathos and let its workers finish. |

Mission Control was never stopped by the switch or changed, so going back is immediate. Its records are exactly as it left them.

---

## 9. What this runbook doesn't do

- It doesn't copy or import Mission Control's history.
- It doesn't uninstall, update or edit Mission Control.
- It doesn't change Mission Control's busy limits; those are Sky's (Decision 22).
- It doesn't touch "AI Office", Galexii's shortcuts, or anything in `private/` or the office homes.
- It doesn't automate Phase C. That's the reviewed, Sky-run script (S4-S2 part 2).

## Sources (all read only)

- `icathos/docs/stage4-plan.md`, sections 5, 6 and 7.
- **The shortcuts:** their targets, arguments and folders were read through Windows' shortcut API without changing them, and the backup folder was listed by name, on 2026-12-02.
- **Mission Control's `native-launch.mjs`** in the HQ repository (`tools/mission-control/`): when the window exits, the service stops.
- **Nothing under `hq-2-rts`, `hq-2-work` or `hq-2-tauri` was run, stopped or edited.**
