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
  If any step after the backups fails, everything this run changed is undone: what it created is removed and
  both shortcuts are restored from the backups and checked. Then it stops.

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
  [string]$Today = (Get-Date).ToString('yyyy-MM-dd')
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
Copy-Item -LiteralPath $desktopLink -Destination $deskBackup
Copy-Item -LiteralPath $taskbarLink -Destination $taskBackup
foreach ($pair in @(@($desktopLink, $deskBackup), @($taskbarLink, $taskBackup))) {
  $a = (Get-FileHash -LiteralPath $pair[0] -Algorithm SHA256).Hash
  $b = (Get-FileHash -LiteralPath $pair[1] -Algorithm SHA256).Hash
  if ($a -ne $b -or -not (Same-Link (Read-Link $pair[0]) (Read-Link $pair[1]))) {
    Write-Output "STOPPED: the backup $($pair[1]) does not match $($pair[0])."
    Write-Output 'No shortcut was changed. The backup copies are left where they are.'
    exit 1
  }
}
Say "backed up and checked: $deskBackup, $taskBackup"

# ---- 4 to 6. The switch, undone on any failure -------------------------------------------------------------
$created = @()
try {
  Write-Link $backupLink $old
  $created += $backupLink
  if (-not (Same-Link (Read-Link $backupLink) $old)) { throw "$backupLink did not come out as the old shortcut." }
  Say "created $backupLink"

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
  Write-Output 'Undoing this run:'
  foreach ($p in $created) {
    if (Test-Path -LiteralPath $p -PathType Leaf) { Remove-Item -LiteralPath $p; Say "removed $p" }
  }
  Copy-Item -LiteralPath $deskBackup -Destination $desktopLink -Force
  Copy-Item -LiteralPath $taskBackup -Destination $taskbarLink -Force
  $ok = (Same-Link (Read-Link $desktopLink) $old) -and (Same-Link (Read-Link $taskbarLink) $old)
  if ($ok) { Say 'both shortcuts are restored from the backups and checked.' }
  else { Say "COULD NOT VERIFY the restore: copy $deskBackup and $taskBackup back by hand." }
  Write-Output 'STOPPED.'
  exit 1
}

Write-Output 'Done.'
Say "Open '$NewName' and check Icathos's office on port 4610. '$BackupName' starts Mission Control, the backup."
Say 'If the taskbar shows the old icon or name, unpin it and pin Icathos again.'
exit 0
