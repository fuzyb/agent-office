---
task-id: icathos-L5 (the owner install script and runbook of the one-click launcher)
project: icathos
status: runbook; Sky runs every step that changes the PC
written: 2026-12-08
source: the one-click launcher design (Sky's path OK on fuzyb/ai-operations-hq#26, comment 7525944197), sections 1A, 2.1, 3, 9 and 11
---

# The Icathos one-click launcher: what works, and how to install it

**What this is:** how Icathos goes from a checkout started by hand to one click on `Icathos.exe`, with no console window and no browser. It covers the first install, updates that change packages, and going back.

**Who does what:**
- **Sky runs every step here, by hand,** in a PowerShell window of Sky's own.
- **Agents never run `install-icathos.ps1`,** not even with `-WhatIf`. Its tests run it only against a throwaway temp folder.

**Placeholders.** This repository is public, so machine paths are placeholders:
- `<HQ>`: Sky's HQ folder;
- `<office home>`: Icathos's office home, `<HQ>\icathos-trial\data-s4` (the folder that holds `.agent-office`);
- `%LOCALAPPDATA%`: Sky's local app data folder (pass `$env:LOCALAPPDATA`).

---

## 1. Before and after the first staged release

"Installed" means one thing: Sky has run `install-icathos.ps1` once, and `%LOCALAPPDATA%\Icathos\current.json` names a release. **Until then, nothing here changes how Icathos runs.** Merging launcher PRs doesn't change it either: merging changes main, not Sky's PC.

| | **Before the first staged release** (today, and after any launcher PR merges, until Sky installs) | **After it** (the launcher plus the release store) |
| --- | --- | --- |
| Where the code runs from | `<HQ>\icathos-trial\app`, a checkout Sky updates **by hand** | `%LOCALAPPDATA%\Icathos\releases\<sha>`, picked by `current.json` |
| How the office starts | By hand, in a terminal, on 4610 with home `data-s4` | Hidden, by the launcher, same port and home |
| How the app starts | By hand (`npm start` in `icathos\`, with `ICATHOS_OFFICE_URL` set) | One click on `Icathos.exe`; after Phase C, the taskbar shortcut (section 5) |
| Console or browser windows | Sky's own terminal windows | None |
| A second click, or an office already running | Not applicable (no launcher) | Focus if open; attach to the same office; refuse anything else on 4610 |
| PID handshake | The shell writes the line, but nothing reads it (harmless) | The launcher reads it and uses it for rollback clean-up |
| **Update & restart in the app** | **Unavailable.** The button stays disabled. **Nothing ever updates `icathos-trial\app` automatically.** Updating it stays a manual `git pull` plus build | **Works (L6–L8), from the first staged release.** The top bar's Update & restart shows What's new and installs main's latest commit once its checks have passed: built and tested beside the running release, then a restart when no worker is mid-turn (or now), rolled back if the new version fails to start. The short SHA is typed to confirm; owner only, in the app. Updates that change packages or Electron still go through `install-icathos.ps1 -Update` (section 4) |
| Rollback | Manual (`git checkout` plus rebuild in the checkout) | Automatic when an updated release fails to start; `install-icathos.ps1 -Rollback` by hand |
| Office home `data-s4` | Used as is | Used as is: named in `launcher.json`, never moved or copied |
| Package or Electron changes | Sky's `npm ci` in the checkout | `install-icathos.ps1 -Update` (owner-run) |

---

## 2. What the install script does

`icathos/launcher/owner/install-icathos.ps1` has four modes: the first install, `-Update`, `-Rollback` and `-RefreshLauncher`. Every path is a **required parameter**, there are no defaults to real folders, and `-WhatIf` runs only the read-only checks and prints the plan. **It deletes no folder**: the only files it replaces are its own (in `launcher\`, and `current.json`), and `npm ci`, as always, clears `node_modules` inside the new release folder before installing. It never starts, stops or looks at a running program.

**Everything it makes is under `%LOCALAPPDATA%\Icathos`:**

| Path | What it is |
| --- | --- |
| `cache\agent-office.git` | The bare cache clone of fuzyb/agent-office (the office's later updates use the same one) |
| `releases\<sha>\` | One checked-out commit of main, built and tested in place |
| `modules\<key>\` | The shared package store: `node_modules` and `icathos\node_modules`, named by the lockfiles and Electron pins, linked into each release |
| `launcher\` | `main.js` and the rest of the built launcher, `Icathos.exe`, `launcher.json` |
| `current.json` | `{sha, previous, at}`: which release runs, and the one before it |
| `updates.jsonl` | One line per step: who, from, to, step, result. SHAs and step names only |

**`launcher.json` holds paths and a port, nothing else:** `officeHome`, `port`, `node`, and `projectsDir` only if Sky passes `-ProjectsDir`. No password, token or account. The launcher refuses any other key.

**First install** (no `-Update`, no `-Rollback`), in this order:
1. **Read-only checks.** Every path is a full path that exists. The office home holds `.agent-office`. The port is 1024 to 65535 and not 4600. `-Sha` is a full 40-character commit SHA. Nothing is installed yet.
2. **Fetch main** into the cache clone. **It stops unless main's tip is exactly `-Sha`,** so the first release is the exact commit Sky looked at.
3. **Check the release out:** `git worktree add --detach releases\<sha>`. A folder already there is reused only if it's a clean checkout of `-Sha`; otherwise it's kept, and the script stops.
4. **Packages.** If the store has no folder for this release's lockfiles yet, the **owner-run `npm ci`** runs in the release (root, then `icathos`), and the packages move into `modules\<key>\`. The release is then linked to the store with the release's own `linkModules`. The store's name is checked against the release's own `packageKey` first.
   - **Electron's program.** `npm ci` doesn't fetch it: Electron 45's npm package has no install script, and fetches its program (`dist\electron.exe`, named by `path.txt`) only on first use, which a staged release never gives it. So, right after `npm ci` in `icathos`, the script runs **the electron package's own `install.js`** with `-Node` (owner-run, like `npm ci`; it downloads about 100 MB from Electron's own releases). Both files must be there before anything is stored, or the script stops, recorded.
   - **A store made before this step** (it has the package set but not the program) gets the same download, in the store, before the release is linked. `-Update` does this too.
5. **Build and test** with the release's own `defaultSteps` (`icathos/launcher/release.ts`). A failure is recorded and stops the install.
6. **The launcher.** The release's built `icathos\dist\launcher\*.js` is copied to `launcher\`. `Icathos.exe` is compiled there from the release's `icathos\launcher\owner\IcathosLauncher.cs` with Windows' own C# compiler (`csc.exe /target:winexe`: a windowless program). It carries the Icathos crystal-obelisk icon (`/win32icon:` with the release's own `src\client\public\assets\icathos-v1\icathos.ico`), so the desktop and taskbar shortcuts, which set no icon of their own, show it. If that file is missing, `Icathos.exe` is built without an icon and the script prints a `WARNING`, rather than stopping over something cosmetic. Then `launcher.json` is written.
7. **Last, `current.json`** `{sha, previous: null}`. Until it is written, nothing counts as installed, so a failed run can simply be run again once the cause is fixed.

**`-Update`** (Icathos closed): steps 2 to 5 for the new `-Sha`, then `current.json` switches to it, with the old release as `previous`. **The next click is gated:** the launcher starts the new release, checks it, and goes back to the previous one by itself if it doesn't start. The launcher folder isn't changed.

**`-Rollback`** (Icathos closed): `current.json` goes back to `previous`. The release left behind is recorded as rolled back, so it isn't offered again until main moves. Nothing is deleted.

**`-RefreshLauncher`** (Icathos closed): the launcher folder from the release `current.json` names, the same way step 6 fills it:
- `Icathos.exe` is compiled from that release's stub source **first**, so a compiler failure changes nothing;
- then the release's built `icathos\dist\launcher\*.js` are copied in, and the new `Icathos.exe` replaces the old one.

It **never writes** `launcher.json` (the `data-s4` binding stays), `current.json` (the rollback stays), a release or the store. It's how a launcher change reaches an installed PC, since the first install is the only other thing that fills the launcher folder.

**"Icathos closed"** is checked twice: the script tries to connect to the office's port on 127.0.0.1 (from `launcher.json`) and stops if anything answers, then asks Sky to type `CLOSED`.

**Closing the window doesn't close Icathos.** Icathos keeps running behind its tray icon so the office and its workers keep working (`icathos/shell/README.md`, "Closing the window keeps the office running"). To close it, use the tray icon's **Quit Icathos (stops the office and its workers)**, when no worker is mid-turn. *Update & restart* in the app doesn't need this: it quits Icathos by itself.

**If the office stops by itself, Icathos starts it again.** A crashed office is restarted after 3 seconds, with a notice by the tray icon, up to 3 times in 10 minutes. Its workers come back with it; a turn that was under way was cut off. If the office can't start, closed itself, or keeps crashing, Icathos stops trying, removes its tray icon and opens a window saying so: close it, then open Icathos again. Each of these leaves one `[icathos]` line in `logs\office.log`.

---

## 3. First install (Sky, once)

1. **Stop the office now running on 4610 from `icathos-trial\app`,** when its workers are idle. (Or leave it: the first click will attach to it. Either way the move to the release folder happens at its next restart.)
2. **Check the office home:** if Sky's current office start sets `AGENT_OFFICE_PROJECTS`, pass the same folder as `-ProjectsDir`.
3. **Pick `-Sha`:** main's latest commit on GitHub, **with its checks passed.** The script stops if main has moved past it.
4. **In Sky's own PowerShell, from a clone of main** (any clean clone; the script uses nothing from the folder it runs from):

   ```powershell
   .\icathos\launcher\owner\install-icathos.ps1 -WhatIf -Sha <main tip> `
     -OfficeHome '<office home>' -Port 4610 `
     -Node 'C:\Program Files\nodejs\node.exe' `
     -Npm 'C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js' `
     -Csc 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' `
     -LocalAppData $env:LOCALAPPDATA
   ```

   It prints the plan and `main's tip is <sha>, as given.` Then run the same line **without `-WhatIf`**. `npm ci` and the build take several minutes.
5. **Smoke test, before touching any shortcut:** double-click `%LOCALAPPDATA%\Icathos\launcher\Icathos.exe` and check section 6.
6. **Only then, Phase C** (section 5).

**If it stops:** the last lines say why, and whether anything was made. `current.json` is written only at the very end, so fix the cause and run the same line again. A release folder or store folder it doesn't recognise is kept for Sky to look at, never replaced.

---

## 4. Later: updates that change packages, and going back

**Update & restart in the app (L6–L8)** handles updates that don't change packages or Electron: Icathos open, top bar → Update & restart → type the short SHA → Update when idle (or Update now). It needs a release installed by this script, opened by the launcher; in a hand-run checkout the button stays disabled and says so. A version that changes packages or Electron stops there before anything switches, and is the owner-run `-Update` below.

**Known limit (attached office):** the office's feed doesn't say whether Icathos attached to it. So an office the launcher started, which a later click attached to (for example, one left running after the app closed unexpectedly), may still offer the update, and the launcher then refuses to switch while attached. If that happens, the Update screen leaves "Restarting" within a few seconds and shows the launcher's refusal as failed ("This office was started outside Icathos. Close it when idle, open Icathos, then update."). The office reads it from the launcher's `updates.jsonl`, as it does any other refused or failed restart, and shows only the launcher's fixed reasons. Stop that office when no worker is mid-turn (closing the app doesn't stop an office it attached to), then open Icathos, which starts the office itself, and update again.

**`-Update`**, with Icathos closed:

```powershell
.\icathos\launcher\owner\install-icathos.ps1 -Update -Sha <main tip> `
  -Node 'C:\Program Files\nodejs\node.exe' `
  -Npm 'C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js' `
  -LocalAppData $env:LOCALAPPDATA
```

- `npm ci` runs only if the new release's lockfiles or Electron pin differ from every package set already in the store.
- A failed build or test stops before the switch: `current.json` is unchanged and Icathos runs the old release.
- A release that was rolled back before is refused until main moves.
- If the store lacks Electron's program, it is fetched there (see section 2, step 4).
- `-Update` doesn't change the launcher folder (`main.js`, `Icathos.exe`). For a launcher change, run `-RefreshLauncher` after it (below).
- **The Icathos icon on a PC installed before it:** `-Update` to a release that has it, then `-RefreshLauncher`; the recompiled `Icathos.exe` carries the icon. If a shortcut still shows the old icon (Windows caches icons), unpin it and pin Icathos again, or sign out and back in.

**`-Rollback`**, with Icathos closed:

```powershell
.\icathos\launcher\owner\install-icathos.ps1 -Rollback -LocalAppData $env:LOCALAPPDATA
```

**`-RefreshLauncher`**, with Icathos closed, after an `-Update` to a release with a launcher change:

```powershell
.\icathos\launcher\owner\install-icathos.ps1 -RefreshLauncher `
  -Csc 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' `
  -LocalAppData $env:LOCALAPPDATA
```

All three accept `-WhatIf` first, and `-IcathosClosed` to skip typing `CLOSED`.

## 4A. Repairing an install made before the Electron step (the owner's sequence)

**Only for a PC that is already installed** (it has `current.json`), with an install made before the script fetched Electron's program. Sky's install of release `59bf767` is one: its one click opened nothing, because `dist\electron.exe` was never downloaded (fuzyb/ai-operations-hq#26, comment 7557133832). On a PC installed after this step, there is nothing to repair.

**The order, with Icathos closed each time:**

1. **Electron's program, into the existing store.** Sky has already done this by hand. With a script that has the Electron step, any later `-Update` makes the same repair by itself. The by-hand form, for reference (owner-run; it downloads Electron):

   ```powershell
   & 'C:\Program Files\nodejs\node.exe' "$env:LOCALAPPDATA\Icathos\modules\<key>\icathos\node_modules\electron\install.js"
   ```

   Afterwards the current release opens. Its launcher is still the one installed first: it works, but doesn't yet say *why* when the program is missing.
2. **`-Update -Sha <main tip>`** (section 4), from a clone of main that has this script, to a main whose checks passed. That release carries the launcher change that says why the app can't start (fuzyb/agent-office#107). `current.json` switches, with the old release kept as `previous` for a rollback.
3. **`-RefreshLauncher`** (section 4). The launcher folder becomes that release's, and `launcher.json` and `current.json` stay as they are.

**What each step needs, honestly:**
- Step 1 needs nothing from this repository.
- Steps 2 and 3 need this script's `-RefreshLauncher` and Electron step merged to main, and Sky running the script from a clone that has them.
- `data-s4` is never read, copied or moved by any of them.

---

## 5. Phase C: pointing the shortcuts at Icathos

After the smoke test passes, Sky runs the unchanged `switch-shortcut.ps1` ([switch-over.md](switch-over.md) section 7) with the real target:

```powershell
$L = Join-Path $env:LOCALAPPDATA 'Icathos\launcher'
.\icathos\launcher\owner\switch-shortcut.ps1 -WhatIf `
  -Desktop ([Environment]::GetFolderPath('Desktop')) `
  -TaskbarDir "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar" `
  -BackupDir '<HQ>\shortcut-backups' `
  -IcathosTarget (Join-Path $L 'Icathos.exe') -IcathosWorkingDirectory $L
# then the same without -WhatIf; type IDLE when asked
```

**Cosmetic limit:** the pinned shortcut and the running window may show as two taskbar buttons.

**Fallback,** only if a policy ever blocks local programs: `icathos\launcher\owner\Icathos.vbs`, with target `C:\Windows\System32\wscript.exe` and `-IcathosArguments '"<path to Icathos.vbs>"'`. VBScript is being phased out of Windows, so the compiled `Icathos.exe` is the default.

---

## 6. Smoke test (Sky, live)

1. **Office stopped:** one click opens Icathos on 4610 with home `data-s4`, with no PowerShell or console flash and no browser. The app's live data is the `data-s4` office.
2. **Click again while open:** the same window comes to the front. Task Manager shows one office Node and one Electron app.
3. **Close Icathos, start the office by hand, click:** Icathos attaches, and closing it leaves that office running.
4. **Another program on 4610:** a message box, and nothing started.
5. **Desktop-only commands still work after a repeat click** (the desktop proof file is unchanged).

If something fails before any window opens, `Icathos.exe` shows a message box with the reason and the log path, `%LOCALAPPDATA%\Icathos\logs\launcher.log`. A launcher from fuzyb/agent-office#107 on (after `-RefreshLauncher`, section 4A) also says when the release has no Electron program, and logs a program that couldn't be started as `spawn failed (CODE, syscall)`. An older launcher logs only `the app closed (exit null)`.

---

## 7. What this doesn't do

- It never reads, copies, moves or deletes the office home or `icathos-trial\app`. Retiring that checkout is Sky's, after the switch.
- It never changes a shortcut (that's `switch-shortcut.ps1`, run by Sky), Mission Control, or anything in `private/`.
- It installs nothing but the owner-run `npm ci` of a release's own lockfiles and Electron's program through that package's own `install.js`, and it calls no paid service.
- It isn't Update & restart in the app (L6–L8, section 4): this script is for what that can't do (packages, Electron, the launcher itself, going back by hand).

## Sources

- The one-click launcher design, sections 1A, 2.1, 3, 6, 8.3, 9 and 11 (Sky's path OK: fuzyb/ai-operations-hq#26, comment 7525944197; Decision 1 (1a): comment 7525366886).
- `icathos/launcher/release.ts` (`launcherHome`, `stageRelease`, `linkModules`, `packageKey`, `defaultSteps`, `writeCurrent`, `appendRecord`) and `icathos/launcher/config.ts` (`launcher.json`).
- `icathos/tests/launcher/install-icathos.test.ts`: the script run against a throwaway folder only.
