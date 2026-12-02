<#
.SYNOPSIS
  Icathos switch-over, Phase C (icathos/docs/switch-over.md section 7): back up the "AI Operations HQ"
  shortcuts, make "Mission Control (backup)", and point the main shortcut at Icathos.

.DESCRIPTION
  OWNER-RUN ONLY. Sky runs this by hand, once, after Phase B, with both apps idle. Agents never run it,
  not even with -WhatIf against the real shortcuts.

  What it does, in this fixed order:
    1. Read-only checks. Both "AI Operations HQ" shortcuts exist and start Mission Control
       (native-launch.mjs in a tools\mission-control folder); "Mission Control (backup)" and "Icathos" don't
       exist yet; the Icathos target and folder exist; the backup folder exists. Any failure: nothing changes.
    2. You type IDLE to confirm that Mission Control and Icathos show nothing mid-turn (or pass -IdleConfirmed).
    3. Backups FIRST, into -BackupDir: Desktop__<name>__<yyyy-mm-dd>.lnk and TaskBar__<name>__<yyyy-mm-dd>.lnk.
       An existing backup is never overwritten: a second one that day gets -2, -3 and so on. Each copy is
       checked byte for byte and by its target before anything else changes.
    4. "Mission Control (backup)" on the desktop, with exactly the old target, arguments, folder and icon.
    5. "Icathos" on the desktop, pointing at -IcathosTarget. Then the old desktop shortcut is removed.
    6. The taskbar's "AI Operations HQ" shortcut is repointed at Icathos IN PLACE, keeping its file name, so
       Windows keeps the pin (renaming the file can break it). Re-pin it by hand if the icon or name looks old.
  If any step after the backups fails, everything this run changed is undone, newest first: both shortcuts are
  restored from the backups and checked, and what it created is removed. Each undo step runs on its own, so
  one that fails doesn't stop the others; anything not restored and checked is named with its backup, to copy
  back by hand. Then it stops.

  It never starts, stops or touches a running program, and never reads or writes anything of Mission Control's
  except the two shortcut files it was pointed at. It reads shortcuts through WScript.Shell, which opens nothing.

.PARAMETER WhatIf
  Print the plan and change nothing (no backup, no shortcut).

.EXAMPLE
  # Sky, in a PowerShell window of their own, after Phase B:
  .\switch-shortcut.ps1 -WhatIf `
    -Desktop ([Environment]::GetFolderPath('Desktop')) `
    -TaskbarDir "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar" `
    -BackupDir '<HQ>\shortcut-backups' `
    -IcathosTarget '<the Icathos launcher>' -IcathosWorkingDirectory '<its folder>'
  # Then the same line without -WhatIf.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  # Every path is required: there are no defaults, so it can never point at the real shortcuts by accident.
  [Parameter(Mandatory = $true)] [string]$Desktop,
  [Parameter(Mandatory = $true)] [string]$TaskbarDir,
  [Parameter(Mandatory = $true)] [string]$BackupDir,
  [Parameter(Mandatory = $true)] [string]$IcathosTarget,
  [Parameter(Mandatory = $true)] [string]$IcathosWorkingDirectory,
  [string]$IcathosArguments = '',
  [string]$OldName = 'AI Operations HQ',
  [string]$NewName = 'Icathos',
  [string]$BackupName = 'Mission Control (backup)',
  [switch]$IdleConfirmed,
  # For the tests only: the date in the backup names.
  [ValidatePattern('^\d{4}-\d{2}-\d{2}$')] [string]$Today = (Get-Date).ToString('yyyy-MM-dd')
)

Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject WScript.Shell

function Say([string]$Text) { Write-Output "  $Text" }
function Stop-Switch([string]$Why) {
  Write-Output "STOPPED: $Why"
  Write-Output 'Nothing was changed.'
  exit 1
}

function Read-Link([string]$Path) {
  $l = $shell.CreateShortcut($Path)
  [pscustomobject]@{
    Target = [string]$l.TargetPath; Arguments = [string]$l.Arguments; Folder = [string]$l.WorkingDirectory
    Icon = [string]$l.IconLocation; Style = [int]$l.WindowStyle; Description = [string]$l.Description
  }
}

function Write-Link([string]$Path, $From) {
  $l = $shell.CreateShortcut($Path)
  $l.TargetPath = $From.Target
  $l.Arguments = $From.Arguments
  $l.WorkingDirectory = $From.Folder
  if ($From.Icon) { $l.IconLocation = $From.Icon }
  if ($From.Style) { $l.WindowStyle = $From.Style }
  $l.Description = $From.Description
  $l.Save()
}

function Same-File([string]$A, [string]$B) {
  (Get-FileHash -LiteralPath $A -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $B -Algorithm SHA256).Hash
}

# A full path: a drive and a backslash, or a \\server share. A shortcut never gets a relative one.
function Is-FullPath([string]$P) { ($P -match '^[A-Za-z]:[\\/]') -or ($P -match '^\\\\[^\\]') }

function Same-Link($A, $B) { $A.Target -eq $B.Target -and $A.Arguments -eq $B.Arguments -and $A.Folder -eq $B.Folder }

function Is-MissionControl($L) {
  ($L.Folder -match '[\\/]tools[\\/]mission-control[\\/]?$') -and ($L.Arguments -match 'native-launch\.mjs')
}

# A backup file name for today that doesn't exist yet: never overwrite one.
function Free-BackupPath([string]$Prefix) {
  $base = Join-Path $BackupDir "${Prefix}__${OldName}__${Today}"
  $p = "$base.lnk"
  $n = 2
  while (Test-Path -LiteralPath $p) { $p = "$base-$n.lnk"; $n++ }
  $p
}

# ---- 1. Read-only checks ------------------------------------------------------------------------------------
# The names are plain file names: no folder, no "..", nothing Windows doesn't allow in a file name.
$badChars = [IO.Path]::GetInvalidFileNameChars()
foreach ($n in @($OldName, $NewName, $BackupName)) {
  if ($n.Trim() -eq '' -or $n.IndexOfAny($badChars) -ge 0 -or $n.Contains('..')) {
    Stop-Switch "the name '$n' is not a plain file name (no folder, no '..')."
  }
}
foreach ($p in @($IcathosTarget, $IcathosWorkingDirectory)) {
  if (-not (Is-FullPath $p)) { Stop-Switch "$p is not a full path (like C:\...); a shortcut needs one." }
}
$desktopLink = Join-Path $Desktop "$OldName.lnk"
$taskbarLink = Join-Path $TaskbarDir "$OldName.lnk"
$backupLink = Join-Path $Desktop "$BackupName.lnk"
$newLink = Join-Path $Desktop "$NewName.lnk"

Write-Output 'Icathos switch-over, Phase C (icathos/docs/switch-over.md section 7)'
foreach ($p in @($desktopLink, $taskbarLink)) {
  if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { Stop-Switch "the shortcut $p was not found." }
}
$old = Read-Link $desktopLink
$oldTask = Read-Link $taskbarLink
if (-not (Is-MissionControl $old)) { Stop-Switch "$desktopLink does not start Mission Control (native-launch.mjs in tools\mission-control). Already switched?" }
if (-not (Is-MissionControl $oldTask)) { Stop-Switch "$taskbarLink does not start Mission Control. Already switched?" }
if (-not (Same-Link $old $oldTask)) { Stop-Switch 'the desktop and taskbar shortcuts point at different things; sort that out by hand first.' }
foreach ($p in @($backupLink, $newLink)) {
  if (Test-Path -LiteralPath $p) { Stop-Switch "$p already exists; it is never overwritten." }
}
if (-not (Test-Path -LiteralPath $IcathosTarget -PathType Leaf)) { Stop-Switch "the Icathos target $IcathosTarget was not found." }
if (-not (Test-Path -LiteralPath $IcathosWorkingDirectory -PathType Container)) { Stop-Switch "the Icathos folder $IcathosWorkingDirectory was not found." }
if (-not (Test-Path -LiteralPath $BackupDir -PathType Container)) { Stop-Switch "the backup folder $BackupDir was not found." }

$deskBackup = Free-BackupPath 'Desktop'
$taskBackup = Free-BackupPath 'TaskBar'
$icathos = [pscustomobject]@{ Target = $IcathosTarget; Arguments = $IcathosArguments; Folder = $IcathosWorkingDirectory; Icon = ''; Style = 1; Description = 'Icathos' }

Write-Output 'The plan:'
Say "back up   $desktopLink -> $deskBackup"
Say "back up   $taskbarLink -> $taskBackup"
Say "create    $backupLink  (target $($old.Target) $($old.Arguments), folder $($old.Folder))"
Say "create    $newLink  (target $IcathosTarget $IcathosArguments, folder $IcathosWorkingDirectory)"
Say "remove    $desktopLink  (after the new one is checked)"
Say "repoint   $taskbarLink at Icathos, keeping its name (re-pin by hand if the icon looks old)"

if ($WhatIfPreference) {
  Write-Output 'WhatIf: nothing was changed.'
  exit 0
}

# ---- 2. Idle -----------------------------------------------------------------------------------------------
if (-not $IdleConfirmed) {
  $answer = Read-Host 'Type IDLE once Mission Control and Icathos both show nothing mid-turn'
  if ($answer -ne 'IDLE') { Stop-Switch 'not confirmed idle.' }
}

# ---- 3. Backups first --------------------------------------------------------------------------------------
try {
  Copy-Item -LiteralPath $desktopLink -Destination $deskBackup
  Copy-Item -LiteralPath $taskbarLink -Destination $taskBackup
  foreach ($pair in @(@($desktopLink, $deskBackup), @($taskbarLink, $taskBackup))) {
    if (-not (Same-File $pair[0] $pair[1]) -or -not (Same-Link (Read-Link $pair[0]) (Read-Link $pair[1]))) {
      throw "the backup $($pair[1]) does not match $($pair[0])."
    }
  }
} catch {
  Write-Output "STOPPED: the backups could not be made and checked: $($_.Exception.Message)"
  Write-Output 'No shortcut was changed. Any backup copy made is left where it is.'
  exit 1
}
Say "backed up and checked: $deskBackup, $taskBackup"

# ---- 4 to 6. The switch, undone on any failure -------------------------------------------------------------
$created = @()
try {
  Write-Link $backupLink $old
  $created += $backupLink
  $made = Read-Link $backupLink
  if (-not (Same-Link $made $old)) { throw "$backupLink did not come out as the old shortcut." }
  Say "created $backupLink"
  # The icon is cosmetic: a difference is reported, never a reason to undo.
  if ($made.Icon -ne $old.Icon) { Say "note: its icon came out as '$($made.Icon)', not '$($old.Icon)'. Set it by hand if you like." }

  Write-Link $newLink $icathos
  $created += $newLink
  if (-not (Same-Link (Read-Link $newLink) $icathos)) { throw "$newLink did not come out pointing at Icathos." }
  Say "created $newLink"

  Write-Link $taskbarLink $icathos
  if (-not (Same-Link (Read-Link $taskbarLink) $icathos)) { throw "$taskbarLink did not come out pointing at Icathos." }
  Say "repointed $taskbarLink"

  Remove-Item -LiteralPath $desktopLink
  Say "removed $desktopLink"
} catch {
  $why = $_.Exception.Message
  Write-Output "FAILED: $why"
  Write-Output 'Undoing this run, newest change first. Each step runs even if one before it failed:'
  # Each step has its own try, so one that throws never stops the rest.
  $notRestored = @()
  foreach ($r in @(@($taskbarLink, $taskBackup), @($desktopLink, $deskBackup))) {
    $ok = $false
    try {
      Copy-Item -LiteralPath $r[1] -Destination $r[0] -Force
      $ok = (Same-File $r[0] $r[1]) -and (Same-Link (Read-Link $r[0]) $old)
    } catch { Say "restoring $($r[0]) failed: $($_.Exception.Message)" }
    if ($ok) { Say "restored and checked: $($r[0])" }
    else { $notRestored += , $r; Say "COULD NOT VERIFY the restore: copy $($r[1]) back to $($r[0]) by hand." }
  }
  $left = @()
  [array]::Reverse($created)
  foreach ($p in $created) {
    try {
      if (Test-Path -LiteralPath $p -PathType Leaf) { Remove-Item -LiteralPath $p }
      Say "removed $p"
    } catch { $left += $p; Say "COULD NOT REMOVE $p ($($_.Exception.Message)): delete it by hand." }
  }
  if ($notRestored.Count -eq 0) { Say 'both shortcuts are restored from the backups and checked.' }
  Say "The backups are kept: $deskBackup, $taskBackup"
  if ($notRestored.Count -gt 0 -or $left.Count -gt 0) { Write-Output 'STOPPED, NOT FULLY UNDONE: do the steps above marked COULD NOT by hand.' }
  else { Write-Output 'STOPPED.' }
  exit 1
}

Write-Output 'Done.'
Say "Open '$NewName' and check Icathos's office on port 4610. '$BackupName' starts Mission Control, the backup."
Say 'If the taskbar shows the old icon or name, unpin it and pin Icathos again.'
exit 0
