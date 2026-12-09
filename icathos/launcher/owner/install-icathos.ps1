<#
.SYNOPSIS
  Icathos one-click launcher, L5: install the first staged release of Icathos and its launcher, update to a
  release whose packages changed (-Update), or go back to the previous release (-Rollback).
  The runbook is icathos/docs/one-click-launcher.md.

.DESCRIPTION
  OWNER-RUN ONLY. Sky runs this by hand, in a PowerShell window of their own. Agents never run it, not even with
  -WhatIf, except the tests, against a throwaway folder.

  Everything lives under <LocalAppData>\Icathos (pass $env:LOCALAPPDATA):
    cache\agent-office.git   the bare cache clone of fuzyb/agent-office (the same one the office's updates use);
    releases\<sha>\          one checked-out commit of main, built and tested in place;
    modules\<key>\           the shared package store (installed here by npm ci, linked into each release);
    launcher\                main.js and the rest of the built launcher, Icathos.exe, launcher.json;
    current.json             which release runs, and the one before it;
    updates.jsonl            one line per step, SHAs and step names only.
  The office home (-OfficeHome, for example data-s4) is only NAMED in launcher.json. It is never read, copied,
  moved or deleted, and neither is any other checkout. This script deletes no folder. The only files it ever
  replaces are its own, in launcher\ and current.json (and npm ci, as always, clears node_modules inside the new
  release folder before it installs).

  First install (no -Update, no -Rollback), in this order:
    1. Read-only checks: every path is a full path that exists, the office home holds .agent-office, the port
       is 1024 to 65535 and not 4600, -Sha is a full commit SHA, and nothing is installed yet.
    2. Fetch origin/main into the cache clone. It STOPS unless main's tip is exactly -Sha.
    3. Check out releases\<sha> (git worktree add --detach). A folder already there is reused only if it is a
       clean checkout of -Sha.
    4. Packages: if the store has none for this release's lockfiles yet, the owner-run `npm ci` (root, then
       icathos) runs in the release, and the packages are moved into modules\<key>\. Then the release is
       linked to the store with the release's own linkModules (icathos/launcher/release.ts).
       Electron's program: npm ci doesn't fetch it (Electron 45's package has no install script; it fetches
       its program on first use). So, after npm ci in icathos, the electron package's own install.js is run
       with -Node (owner-run, like npm ci; it downloads Electron), and dist\electron.exe and path.txt must be
       there before the packages are stored. A store that has this package set but not the program (an
       install made before this step) gets the same download, there, before the release is linked.
    5. Build and test with the release's own defaultSteps (release.ts). A failure stops here, recorded.
    6. The launcher: the release's built icathos\dist\launcher\*.js is copied to launcher\, Icathos.exe is
       compiled from the release's icathos\launcher\owner\IcathosLauncher.cs with -Csc, carrying the release's
       Icathos icon (src\client\public\assets\icathos-v1\icathos.ico; without that file it is built with no
       icon and a WARNING), and launcher.json is written (officeHome, port, node, and projectsDir only if given: paths and a port, no secrets).
    7. Last, current.json {sha, previous: null}. Until this is written, nothing counts as installed, so a
       failed run can simply be run again.

  -Update (Icathos closed): steps 2 to 5 for the new -Sha, then current.json switches to it, with the old
  release as previous. The next click on Icathos is gated by the launcher and rolls back by itself if the new
  release doesn't start. The launcher folder is not changed.

  -Rollback (Icathos closed): current.json goes back to the previous release; the one left is recorded as
  rolled back, so it isn't offered again until main moves.

  -RefreshLauncher (Icathos closed): the launcher folder from the release current.json names, the way the first
  install fills it: Icathos.exe is compiled from that release's stub source first (a failure changes nothing),
  then its built icathos\dist\launcher\*.js are copied in and the new Icathos.exe replaces the old. It never
  writes launcher.json (the office binding stays), current.json (the rollback stays), a release or the store.
  It is how a launcher change reaches an installed PC: -Update first (to a release that has it), then this.

  It never starts, stops or looks at a running program. To check Icathos is closed it only tries to connect to
  the office's port on 127.0.0.1, and asks you to type CLOSED.

.PARAMETER WhatIf
  Run the read-only checks, print the plan, and change nothing (no clone, no fetch, no folder, no file).

.EXAMPLE
  # First install (Sky, from a clone of main; see icathos/docs/one-click-launcher.md):
  .\icathos\launcher\owner\install-icathos.ps1 -WhatIf -Sha <main tip> `
    -OfficeHome '<the office home>' -Port 4610 `
    -Node 'C:\Program Files\nodejs\node.exe' -Npm 'C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js' `
    -Csc 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' -LocalAppData $env:LOCALAPPDATA
  # Then the same line without -WhatIf.

.EXAMPLE
  .\install-icathos.ps1 -Update -Sha <main tip> -Node '<node.exe>' -Npm '<npm-cli.js>' -LocalAppData $env:LOCALAPPDATA
  .\install-icathos.ps1 -Rollback -LocalAppData $env:LOCALAPPDATA
  .\install-icathos.ps1 -RefreshLauncher -Csc 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' -LocalAppData $env:LOCALAPPDATA
#>
[CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Install')]
param(
  [Parameter(Mandatory = $true, ParameterSetName = 'Update')] [switch]$Update,
  [Parameter(Mandatory = $true, ParameterSetName = 'Rollback')] [switch]$Rollback,
  [Parameter(Mandatory = $true, ParameterSetName = 'Refresh')] [switch]$RefreshLauncher,
  # Every path is required: there are no defaults, so it can never point at a real folder by accident.
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')] [Parameter(Mandatory = $true, ParameterSetName = 'Update')] [string]$Sha,
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')] [string]$OfficeHome,
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')] [int]$Port,
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')] [Parameter(Mandatory = $true, ParameterSetName = 'Update')] [string]$Node,
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')] [Parameter(Mandatory = $true, ParameterSetName = 'Update')] [string]$Npm,
  [Parameter(Mandatory = $true, ParameterSetName = 'Install')] [Parameter(Mandatory = $true, ParameterSetName = 'Refresh')] [string]$Csc,
  [Parameter(Mandatory = $true)] [string]$LocalAppData,
  # Only if the office is started with AGENT_OFFICE_PROJECTS today: its projects folder.
  [Parameter(ParameterSetName = 'Install')] [string]$ProjectsDir = '',
  # Skip the typed CLOSED confirmation (-Update, -Rollback and -RefreshLauncher).
  [Parameter(ParameterSetName = 'Update')] [Parameter(ParameterSetName = 'Rollback')] [Parameter(ParameterSetName = 'Refresh')] [switch]$IcathosClosed
)

Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'

# The repository releases come from (release.ts OFFICE_REPO_URL), and the only branch installed.
$RepoUrl = 'https://github.com/fuzyb/agent-office.git'
$FetchSpec = '+refs/heads/main:refs/remotes/origin/main'
$MainRef = 'refs/remotes/origin/main'
$ReservedPort = 4600
$Who = 'owner'
$Mode = $PSCmdlet.ParameterSetName
$script:Changed = $false

function Say([string]$Text) { Write-Host "  $Text" }
function Stop-Install([string]$Why) {
  Write-Host "STOPPED: $Why"
  if ($script:Changed) {
    Write-Host 'current.json was not changed, so what runs is unchanged. What this run made so far is kept; run it again once the cause is fixed.'
  } else {
    Write-Host 'Nothing was changed.'
  }
  exit 1
}

# ---- Small helpers ------------------------------------------------------------------------------------------
# A full path: a drive and a backslash, or a \\server share, with no control characters.
function Is-FullPath([string]$P) { (($P -match '^[A-Za-z]:[\\/]') -or ($P -match '^\\\\[^\\]')) -and ($P -notmatch '[\x00-\x1f]') }
function Full-Path([string]$P, [string]$What) {
  if (-not (Is-FullPath $P)) { Stop-Install "$What '$P' is not a full path (like C:\...)." }
  $f = [IO.Path]::GetFullPath($P)
  if ($f.Length -gt 3) { $f = $f.TrimEnd('\') }
  $f
}
function Need-Folder([string]$P, [string]$What) { if (-not (Test-Path -LiteralPath $P -PathType Container)) { Stop-Install "$What $P was not found." } }
function Need-File([string]$P, [string]$What) { if (-not (Test-Path -LiteralPath $P -PathType Leaf)) { Stop-Install "$What $P was not found." } }
function Is-Inside([string]$Parent, [string]$Child) {
  $p = $Parent.TrimEnd('\') + '\'
  $Child.TrimEnd('\').StartsWith($p, [StringComparison]::OrdinalIgnoreCase) -or ($Child.TrimEnd('\') -eq $Parent.TrimEnd('\'))
}
function Is-Sha([string]$S) { $S -cmatch '^[0-9a-f]{40}$' }
function Prop($O, [string]$Name) {
  if ($null -eq $O) { return $null }
  $p = $O.PSObject.Properties[$Name]
  if ($null -eq $p) { return $null }
  $p.Value
}

# A JSON string, escaped as JSON.stringify does for printable text.
function Json-Str([string]$S) {
  $sb = New-Object Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $S.ToCharArray()) {
    $c = [int]$ch
    if ($c -eq 34) { [void]$sb.Append('\"') }
    elseif ($c -eq 92) { [void]$sb.Append('\\') }
    elseif ($c -lt 32) { [void]$sb.Append(('\u{0:x4}' -f $c)) }
    else { [void]$sb.Append($ch) }
  }
  [void]$sb.Append('"')
  $sb.ToString()
}
function Json-ShaOrNull([string]$S) { if (Is-Sha $S) { '"' + $S + '"' } else { 'null' } }
function Now-Iso { (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture) }
$Utf8 = New-Object Text.UTF8Encoding $false

# Run a program with a fixed argument array in a folder; its output is captured, never shown or recorded.
function Invoke-Tool([string]$Exe, [string[]]$Argv, [string]$Cwd) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  Push-Location -LiteralPath $Cwd
  try {
    $out = @(& $Exe @Argv 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
    $ErrorActionPreference = $old
  }
  [pscustomobject]@{ Code = $code; Out = $out }
}
# The same, with its output shown to you as it runs (npm ci).
function Invoke-Shown([string]$Exe, [string[]]$Argv, [string]$Cwd) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  Push-Location -LiteralPath $Cwd
  try {
    & $Exe @Argv 2>&1 | ForEach-Object { Write-Host "    $_" }
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
    $ErrorActionPreference = $old
  }
  $code
}
function First-Line($Res) {
  $l = @($Res.Out | Where-Object { "$_".Trim() -ne '' } | Select-Object -First 1)
  if ($l.Count -gt 0) { $t = "$($l[0])".Trim(); if ($t.Length -gt 200) { $t = $t.Substring(0, 200) }; $t } else { "exit $($Res.Code)" }
}

# git's own switches for every call (release.ts gitArgs): no optional locks, no fsmonitor, never a credential prompt.
function Git([string]$Cwd, [string[]]$Argv) {
  Invoke-Tool $script:GitExe (@('--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'credential.interactive=never') + $Argv) $Cwd
}
# git with GIT_CEILING_DIRECTORIES set for this call only, so it never finds a repository above the folder.
function Git-Ceiling([string]$Cwd, [string]$Ceiling, [string[]]$Argv) {
  $old = $env:GIT_CEILING_DIRECTORIES
  $env:GIT_CEILING_DIRECTORIES = $Ceiling
  try { Git $Cwd $Argv } finally { $env:GIT_CEILING_DIRECTORIES = $old }
}

# The release's own release.ts, run by -Node with the release's tsx: the same linkModules, packageKey and
# defaultSteps the office's updates use, so this script never keeps a second copy of them. No double quotes in it.
$Helper = @'
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [mode, dir, cache, sha, store] = process.argv.slice(1);
const r = await import(pathToFileURL(path.join(dir, 'icathos', 'launcher', 'release.ts')).href);
const say = (o) => console.log('ICATHOS_INSTALL ' + JSON.stringify(o));
if (mode === 'link') {
  const key = await r.packageKey({}, cache, sha);
  if (typeof key !== 'string') { say({ ok: false, message: String(key && key.message) }); }
  else if (path.basename(store) !== key) { say({ ok: false, message: 'the package key is ' + key + ', not ' + path.basename(store) }); }
  else {
    let linked = 0;
    for (const sub of r.MODULE_DIRS) { const from = path.join(store, sub); if (existsSync(from)) linked += r.linkModules(from, path.join(dir, sub)); }
    say({ ok: true, key, linked });
  }
} else if (mode === 'build') {
  say(await r.buildAndTest({ dir, steps: r.defaultSteps(process.execPath) }));
}
'@
function Invoke-Helper([string]$Cwd, [string[]]$Argv) {
  $res = Invoke-Tool $Node (@('--import', 'tsx', '--input-type=module', '-e', ($Helper -replace "`r?`n", ' ')) + $Argv) $Cwd
  $line = @($res.Out | Where-Object { "$_".StartsWith('ICATHOS_INSTALL ') } | Select-Object -Last 1)
  if ($res.Code -ne 0 -or $line.Count -eq 0) { return $null }
  try { "$($line[0])".Substring(16) | ConvertFrom-Json } catch { $null }
}

# ---- current.json and the record (the formats of release.ts readCurrent and appendRecord) --------------------
function Read-Current {
  if (-not (Test-Path -LiteralPath $CurrentFile)) { return $null }
  try { $c = [IO.File]::ReadAllText($CurrentFile, $Utf8) | ConvertFrom-Json } catch { Stop-Install "$CurrentFile isn't valid JSON; look at it by hand." }
  $s = Prop $c 'sha'; $p = Prop $c 'previous'; $a = Prop $c 'at'
  if (-not (Is-Sha "$s") -or ($s -isnot [string]) -or -not ($null -eq $p -or (($p -is [string]) -and (Is-Sha $p))) -or ($a -isnot [string])) {
    Stop-Install "$CurrentFile isn't a valid {sha, previous, at}; look at it by hand."
  }
  [pscustomobject]@{ Sha = $s; Previous = $p }
}
# Replace current.json atomically: a new file beside it, then a rename over the old one.
function Write-Current([string]$S, [string]$Prev) {
  if (-not (Is-Sha $S)) { Stop-Install 'refusing to write an invalid current.json.' }
  $text = "{`n  ""sha"": ""$S"",`n  ""previous"": $(Json-ShaOrNull $Prev),`n  ""at"": ""$(Now-Iso)""`n}`n"
  $tmp = "$CurrentFile.$PID.install.tmp"
  [IO.File]::WriteAllText($tmp, $text, $Utf8)
  if (Test-Path -LiteralPath $CurrentFile) { [IO.File]::Replace($tmp, $CurrentFile, [NullString]::Value) }
  else { [IO.File]::Move($tmp, $CurrentFile) }
}
function Add-Record([string]$From, [string]$To, [string]$Step, [string]$Result, [string]$Reason, $Exit) {
  $line = '{"at":' + (Json-Str (Now-Iso)) + ',"who":' + (Json-Str $Who) + ',"from":' + (Json-ShaOrNull $From) + ',"to":' + (Json-ShaOrNull $To) +
    ',"step":' + (Json-Str $Step) + ',"result":' + (Json-Str $Result)
  if ($Reason) { $r = $Reason -replace '[\r\n\t]+', ' '; if ($r.Length -gt 300) { $r = $r.Substring(0, 300) }; $line += ',"reason":' + (Json-Str $r) }
  if ($null -ne $Exit) { $line += ',"exit":' + [int]$Exit }
  [IO.File]::AppendAllText($RecordFile, "$line}`n", $Utf8)
}
function Rolled-Back([string]$S) {
  if (-not (Test-Path -LiteralPath $RecordFile -PathType Leaf)) { return $false }
  foreach ($l in [IO.File]::ReadAllLines($RecordFile, $Utf8)) {
    if (-not $l.Trim()) { continue }
    try { $r = $l | ConvertFrom-Json } catch { continue }
    if ((Prop $r 'result') -eq 'rolled-back' -and (Prop $r 'to') -ceq $S) { return $true }
  }
  $false
}

# Is something listening on the office's port? 'open', 'closed' or 'unknown'. Only a connect attempt.
function Port-State([int]$P) {
  $c = New-Object Net.Sockets.TcpClient
  try {
    $ar = $c.BeginConnect('127.0.0.1', $P, $null, $null)
    # Windows takes about two seconds to refuse a closed port on 127.0.0.1 (it retries), so wait longer than that.
    if (-not $ar.AsyncWaitHandle.WaitOne(10000)) { return 'unknown' }
    try { $c.EndConnect($ar); 'open' } catch { 'closed' }
  } catch { 'unknown' } finally { $c.Close() }
}
function Read-LauncherPort {
  if (-not (Test-Path -LiteralPath $LauncherJson -PathType Leaf)) { Stop-Install "$LauncherJson was not found, so it can't be checked that Icathos is closed." }
  try { $j = [IO.File]::ReadAllText($LauncherJson, $Utf8) | ConvertFrom-Json } catch { Stop-Install "$LauncherJson isn't valid JSON." }
  $p = Prop $j 'port'
  if (-not ($p -is [int] -or $p -is [long]) -or $p -lt 1024 -or $p -gt 65535) { Stop-Install "$LauncherJson has no valid port." }
  [int]$p
}
function Need-Closed {
  $p = Read-LauncherPort
  $state = Port-State $p
  if ($state -eq 'open') { Stop-Install "something is listening on port $p (Icathos's office). Close Icathos and its office first." }
  if ($state -ne 'closed') { Stop-Install "couldn't tell whether port $p is free. Close Icathos and its office, then try again." }
  Say "port $p is free."
  $p
}
function Confirm-Closed {
  if (-not $IcathosClosed) {
    $answer = Read-Host 'Type CLOSED once Icathos is closed (its window, and the office it started)'
    if ($answer -ne 'CLOSED') { Stop-Install 'not confirmed closed.' }
  }
}

# ---- The steps shared by the first install and -Update -------------------------------------------------------
# Make sure the cache clone exists and is the office repository's (release.ts ensureCache).
function Ensure-Cache {
  if (-not (Test-Path -LiteralPath $CacheRepo)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $CacheRepo) | Out-Null
    $script:Changed = $true
    $res = Git (Split-Path -Parent $CacheRepo) @('clone', '--bare', '--no-tags', '--quiet', '--', $RepoUrl, $CacheRepo)
    if ($res.Code -ne 0) { Stop-Install "could not clone the office repository into the cache: $(First-Line $res)" }
    Say "cloned the cache: $CacheRepo"
  }
  $dir = Git-Ceiling $CacheRepo (Split-Path -Parent $CacheRepo) @('rev-parse', '--absolute-git-dir')
  $got = if ($dir.Code -eq 0 -and $dir.Out.Count -gt 0) { [IO.Path]::GetFullPath(("$($dir.Out[0])".Trim() -replace '/', '\')).TrimEnd('\') } else { '' }
  if ($got -ne $CacheRepo) { Stop-Install "$CacheRepo isn't the office repository's cache clone; look at it by hand." }
  $origin = Git $CacheRepo @('config', '--get', 'remote.origin.url')
  if ($origin.Code -ne 0 -or $origin.Out.Count -eq 0 -or "$($origin.Out[0])".Trim() -ne $RepoUrl) { Stop-Install "the cache clone points somewhere other than $RepoUrl." }
}
function Fetch-Tip {
  $res = Git $CacheRepo @('fetch', '--quiet', '--no-tags', 'origin', $FetchSpec)
  if ($res.Code -ne 0) { Stop-Install "could not fetch main: $(First-Line $res)" }
  $tip = Git $CacheRepo @('rev-parse', '--verify', '--quiet', "$MainRef^{commit}")
  $t = if ($tip.Code -eq 0 -and $tip.Out.Count -gt 0) { "$($tip.Out[0])".Trim() } else { '' }
  if (-not (Is-Sha $t)) { Stop-Install 'the office repository has no main branch.' }
  if ($t -cne $Sha) { Stop-Install "main's tip is $t, not $Sha. Look at main on GitHub (its checks should have passed) and pass its tip as -Sha." }
  Say "main's tip is $Sha."
}
# Check the release out, or reuse a clean checkout of it (release.ts stageRelease and isCleanCheckout).
function Stage-Release {
  if (Test-Path -LiteralPath $ReleaseDir) {
    $top = Git-Ceiling $ReleaseDir $ReleasesDir @('rev-parse', '--show-toplevel')
    $head = Git-Ceiling $ReleaseDir $ReleasesDir @('rev-parse', 'HEAD')
    $status = Git-Ceiling $ReleaseDir $ReleasesDir @('status', '--porcelain', '--untracked-files=no')
    $topPath = if ($top.Code -eq 0 -and $top.Out.Count -gt 0) { [IO.Path]::GetFullPath(("$($top.Out[0])".Trim() -replace '/', '\')).TrimEnd('\') } else { '' }
    $clean = ($topPath -eq $ReleaseDir) -and ($head.Code -eq 0) -and ($head.Out.Count -gt 0) -and ("$($head.Out[0])".Trim() -ceq $Sha) -and ($status.Code -eq 0) -and (@($status.Out | Where-Object { "$_".Trim() }).Count -eq 0)
    if (-not $clean) { Stop-Install "$ReleaseDir exists and isn't a clean checkout of $Sha; it's kept for you to look at." }
    Say "reusing the clean checkout $ReleaseDir"
    return
  }
  New-Item -ItemType Directory -Force -Path $ReleasesDir | Out-Null
  $script:Changed = $true
  $res = Git $CacheRepo @('worktree', 'add', '--detach', '--quiet', $ReleaseDir, $Sha)
  if ($res.Code -ne 0) { Stop-Install "could not check the release out: $(First-Line $res)" }
  Say "checked out $ReleaseDir"
}

# The package set's name in the store, as release.ts packageKey computes it: a hash of the two lockfiles' blob ids
# and the Electron pins. The release's own packageKey checks it again before anything is linked.
function Blob-Id([string]$File) {
  $r = Git $CacheRepo @('rev-parse', '--verify', '--quiet', "${Sha}:$File")
  if ($r.Code -eq 0 -and $r.Out.Count -gt 0 -and "$($r.Out[0])".Trim()) { "$($r.Out[0])".Trim() } else { $null }
}
function Electron-Pin([string]$File) {
  $r = Git $CacheRepo @('cat-file', 'blob', "${Sha}:$File")
  if ($r.Code -ne 0) { return $null }
  try { $pkg = ($r.Out -join "`n") | ConvertFrom-Json } catch { Stop-Install "$File at $($Sha.Substring(0, 7)) isn't valid JSON." }
  $pin = $null
  foreach ($section in @('dependencies', 'devDependencies')) {
    $v = Prop (Prop $pkg $section) 'electron'
    if ($null -ne $v) { $pin = $v; break }
  }
  if ($pin -isnot [string]) { return $null }
  if ($pin -notmatch '^[\x20-\x7e]*$') { Stop-Install "the Electron pin in $File is unusual; look at it by hand." }
  $pin
}
function Package-Key {
  $locks = @('package-lock.json', 'icathos/package-lock.json' | ForEach-Object { $b = Blob-Id $_; if ($b) { Json-Str $b } else { 'null' } })
  $pins = @('package.json', 'icathos/package.json' | ForEach-Object { $p = Electron-Pin $_; if ($null -ne $p) { Json-Str $p } else { 'null' } })
  $json = '{"locks":[' + ($locks -join ',') + '],"pins":' + (Json-Str ('[' + ($pins -join ',') + ']')) + '}'
  $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($Utf8.GetBytes($json))
  (-join ($hash | ForEach-Object { $_.ToString('x2') })).Substring(0, 16)
}
function Has-Junction([string]$Dir) {
  if (-not (Test-Path -LiteralPath $Dir -PathType Container)) { return $false }
  @(Get-ChildItem -LiteralPath $Dir -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count -gt 0
}

# Electron's program (dist\electron.exe, named by path.txt). Electron 45's npm package has no install script: it
# fetches its program on first use, which a staged release never gives it, so npm ci leaves it out. Its own
# install.js fetches it, run here with -Node (owner-run, like npm ci; it downloads Electron from Electron's own
# releases). Both files must be there afterwards, or the install stops, recorded. True when it downloaded.
function Electron-Ready([string]$Dir) {
  (Test-Path -LiteralPath (Join-Path $Dir 'path.txt') -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $Dir 'dist\electron.exe') -PathType Leaf)
}
function Ensure-Electron([string]$Dir, [string]$Why) {
  if (-not (Test-Path -LiteralPath (Join-Path $Dir 'package.json') -PathType Leaf)) { Stop-Install "$Dir has no electron package; look at it by hand." }
  if (Electron-Ready $Dir) { return $false }
  $installer = Join-Path $Dir 'install.js'
  if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { Stop-Install "$Dir has no install.js to fetch Electron's program with; look at it by hand." }
  Say "electron: fetching its program with its own install.js ($Why). It downloads about 100 MB."
  $script:Changed = $true
  $code = Invoke-Shown $Node @($installer) $Dir
  if ($code -ne 0 -or -not (Electron-Ready $Dir)) {
    Add-Record $script:From $Sha 'install-electron' 'failed' 'its install.js did not leave dist\electron.exe and path.txt' $code
    Stop-Install "Electron's own install.js (exit $code) did not leave dist\electron.exe and path.txt in $Dir."
  }
  Say 'electron: dist\electron.exe and path.txt are there.'
  return $true
}

# Packages into the store (owner-run npm ci, only when the store doesn't have this set yet), then linked.
function Install-Packages {
  $key = Package-Key
  $store = Join-Path $ModulesDir $key
  if (Test-Path -LiteralPath (Join-Path $store 'node_modules') -PathType Container) {
    Say "packages: the store already has this set ($key); nothing to install."
    # A store made before Electron's program was fetched here: fetch it now, in the store, before linking.
    $storedElectron = Join-Path $store 'icathos\node_modules\electron'
    if (Test-Path -LiteralPath (Join-Path $storedElectron 'package.json') -PathType Leaf) {
      if (Ensure-Electron $storedElectron 'the store has this set but not its program') {
        Add-Record $script:From $Sha 'electron-repair' 'ok' 'fetched into the store by its own install.js' $null
      }
    }
  } else {
    if (Test-Path -LiteralPath $store) { Stop-Install "$store exists but has no node_modules; look at it by hand." }
    foreach ($sub in @('node_modules', 'icathos\node_modules')) {
      if (Has-Junction (Join-Path $ReleaseDir $sub)) { Stop-Install "$ReleaseDir\$sub holds links already; look at it by hand." }
    }
    Say "packages: installing this set ($key) with npm ci (owner-run). This takes a few minutes."
    $script:Changed = $true
    foreach ($sub in @('.', 'icathos')) {
      $cwd = if ($sub -eq '.') { $ReleaseDir } else { Join-Path $ReleaseDir $sub }
      if (-not (Test-Path -LiteralPath (Join-Path $cwd 'package-lock.json') -PathType Leaf)) { continue }
      $code = Invoke-Shown $Node @($Npm, 'ci', '--no-audit', '--no-fund', '--include=dev') $cwd
      if ($code -ne 0) {
        Add-Record $script:From $Sha 'install-packages' 'failed' "npm ci in $sub failed" $code
        Stop-Install "npm ci in $cwd failed (exit $code)."
      }
    }
    # npm ci doesn't fetch Electron's program: its own install.js does, here in the release, before anything is stored.
    if (Test-Path -LiteralPath (Join-Path $ReleaseDir 'icathos\package-lock.json') -PathType Leaf) {
      $null = Ensure-Electron (Join-Path $ReleaseDir 'icathos\node_modules\electron') 'npm ci does not fetch it'
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $store 'icathos') | Out-Null
    foreach ($sub in @('node_modules', 'icathos\node_modules')) {
      $from = Join-Path $ReleaseDir $sub
      if (Test-Path -LiteralPath $from -PathType Container) { Move-Item -LiteralPath $from -Destination (Join-Path $store $sub) }
    }
    Add-Record $script:From $Sha 'install-packages' 'ok' '' $null
    Say "packages: moved into $store"
  }
  $linked = Invoke-Helper $store @('link', $ReleaseDir, $CacheRepo, $Sha, $store)
  if ($null -eq $linked) { Stop-Install "the release's linkModules could not be run with -Node (is tsx in the store $store?)." }
  if (-not (Prop $linked 'ok')) { Stop-Install "the packages were not linked: $(Prop $linked 'message')." }
  Say "packages: linked from $store"
}

# The launcher from a release (the first install, and -RefreshLauncher): Icathos.exe is compiled from the release's
# own stub source FIRST (to Icathos.new.exe), so a compiler failure changes nothing; then the release's built
# icathos\dist\launcher\*.js (and package.json, if any) are copied in; then the new exe replaces the old one. It
# never writes launcher.json (the office binding) or anything outside the launcher folder. Returns Icathos.exe.
function Install-LauncherFiles([string]$FromRelease, [string]$RecordFrom, [string]$RecordTo) {
  $dist = Join-Path $FromRelease 'icathos\dist\launcher'
  $stub = Join-Path $FromRelease 'icathos\launcher\owner\IcathosLauncher.cs'
  Need-File (Join-Path $dist 'main.js') "This release's built launcher"
  Need-File $stub "This release's launcher stub source"
  New-Item -ItemType Directory -Force -Path $LauncherDir | Out-Null
  $exePath = Join-Path $LauncherDir 'Icathos.exe'
  $newExe = Join-Path $LauncherDir 'Icathos.new.exe'
  # The Icathos icon (the brand's crystal obelisk) from the same release. The launcher works without it, so a missing
  # icon builds Icathos.exe without one, with a warning, instead of stopping (a first install has built and tested by
  # now, and a stop would leave nothing installed for a cosmetic reason).
  $icon = Join-Path $FromRelease 'src\client\public\assets\icathos-v1\icathos.ico'
  $cscArgs = @('/nologo', '/target:winexe', '/optimize+', "/out:$newExe")
  if (Test-Path -LiteralPath $icon -PathType Leaf) {
    $cscArgs += "/win32icon:$icon"
  } else {
    Write-Host "WARNING: the Icathos icon $icon was not found, so Icathos.exe is built without it (the shortcuts show a plain program icon)."
  }
  $res = Invoke-Tool $Csc ($cscArgs + @($stub)) $LauncherDir
  if ($res.Code -ne 0 -or -not (Test-Path -LiteralPath $newExe -PathType Leaf)) {
    Add-Record $RecordFrom $RecordTo 'compile-launcher' 'failed' 'csc failed' $res.Code
    Stop-Install "the C# compiler could not build Icathos.exe: $(First-Line $res)"
  }
  $script:Changed = $true
  foreach ($f in @(Get-ChildItem -LiteralPath $dist -File | Where-Object { $_.Name -like '*.js' -or $_.Name -eq 'package.json' })) {
    Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $LauncherDir $f.Name) -Force
  }
  Say "copied the launcher into $LauncherDir"
  try { Move-Item -LiteralPath $newExe -Destination $exePath -Force } catch { Stop-Install "Icathos.exe could not be replaced (is it running?): $($_.Exception.Message)" }
  Say "compiled $exePath"
  $exePath
}

function Build-Release {
  Say 'building and testing the release with its own steps (release.ts defaultSteps). This takes several minutes.'
  $built = Invoke-Helper $ReleaseDir @('build', $ReleaseDir)
  if ($null -eq $built) {
    Add-Record $script:From $Sha 'build-and-test' 'failed' 'the build could not be run' $null
    Stop-Install "the release's build and test could not be run with -Node."
  }
  if ((Prop $built 'kind') -ne 'built') {
    $step = "$(Prop $built 'step')"; $exit = Prop $built 'exit'; $line = "$(Prop $built 'line')"
    Add-Record $script:From $Sha $step 'failed' $line $exit
    Stop-Install "the release's step $step failed (exit $exit): $line"
  }
  Add-Record $script:From $Sha 'build-and-test' 'ok' '' $null
  Say "built and tested: $((Prop $built 'steps') -join ', ')"
}

# ---- 1. Read-only checks ------------------------------------------------------------------------------------
Write-Host "Icathos install script ($Mode), icathos/docs/one-click-launcher.md"
$LocalAppData = Full-Path $LocalAppData '-LocalAppData'
Need-Folder $LocalAppData 'The folder -LocalAppData'
$IcHome = Join-Path $LocalAppData 'Icathos'
$ReleasesDir = Join-Path $IcHome 'releases'
$ModulesDir = Join-Path $IcHome 'modules'
$CacheRepo = Join-Path $IcHome 'cache\agent-office.git'
$CurrentFile = Join-Path $IcHome 'current.json'
$RecordFile = Join-Path $IcHome 'updates.jsonl'
$LauncherDir = Join-Path $IcHome 'launcher'
$LauncherJson = Join-Path $LauncherDir 'launcher.json'
if ((Test-Path -LiteralPath $IcHome) -and -not (Test-Path -LiteralPath $IcHome -PathType Container)) { Stop-Install "$IcHome is not a folder." }

# ---- -Rollback ----------------------------------------------------------------------------------------------
if ($Mode -eq 'Rollback') {
  $cur = Read-Current
  if ($null -eq $cur) { Stop-Install 'nothing is installed yet (no current.json).' }
  if (-not $cur.Previous) { Stop-Install "there is no previous release to go back to (current is $($cur.Sha))." }
  Need-Folder (Join-Path $ReleasesDir $cur.Previous) 'The previous release'
  Need-Closed | Out-Null
  Write-Host 'The plan:'
  Say "current.json: $($cur.Sha) -> $($cur.Previous) (previous becomes none)"
  Say "record $($cur.Sha) as rolled back by you, so it isn't offered again until main moves"
  if ($WhatIfPreference) { Write-Host 'WhatIf: nothing was changed.'; exit 0 }
  Confirm-Closed
  Write-Current $cur.Previous $null
  Add-Record $cur.Previous $cur.Sha 'manual-rollback' 'rolled-back' 'rolled back by the owner (install-icathos.ps1 -Rollback)' $null
  Write-Host 'Done.'
  Say "Icathos now runs $($cur.Previous). Open it as usual."
  exit 0
}

# ---- -RefreshLauncher ---------------------------------------------------------------------------------------
# The launcher folder from the release current.json names (only the first install fills it otherwise, and -Update
# never changes it). It writes only launcher\*.js and launcher\Icathos.exe: never launcher.json (the office
# binding), current.json, a release or the store.
if ($Mode -eq 'Refresh') {
  $cur = Read-Current
  if ($null -eq $cur) { Stop-Install 'nothing is installed yet (no current.json); run the first install.' }
  $from = Join-Path $ReleasesDir $cur.Sha
  Need-Folder $from 'The current release'
  Need-File (Join-Path $from 'icathos\dist\launcher\main.js') "The current release's built launcher"
  Need-File (Join-Path $from 'icathos\launcher\owner\IcathosLauncher.cs') "The current release's launcher stub source"
  $Csc = Full-Path $Csc '-Csc'
  Need-File $Csc 'The C# compiler (-Csc)'
  Need-Closed | Out-Null
  Write-Host 'The plan:'
  Say "launcher  $LauncherDir  (dist\launcher\*.js from release $($cur.Sha); Icathos.exe compiled with $Csc, then swapped in)"
  Say "kept      $LauncherJson, $CurrentFile, the releases and the store: not written"
  if ($WhatIfPreference) { Write-Host 'WhatIf: nothing was changed.'; exit 0 }
  Confirm-Closed
  $exe = Install-LauncherFiles $from $cur.Sha $cur.Sha
  Add-Record $cur.Sha $cur.Sha 'refresh-launcher' 'ok' 'refreshed from the current release by the owner (install-icathos.ps1 -RefreshLauncher)' $null
  Write-Host 'Done.'
  Say "The launcher is release $($cur.Sha)'s. Open Icathos as usual ($exe)."
  exit 0
}

# ---- First install and -Update: the shared checks -----------------------------------------------------------
if (-not (Is-Sha $Sha)) { Stop-Install '-Sha must be the full 40-character commit SHA of main''s tip, in lowercase.' }
$Node = Full-Path $Node '-Node'
Need-File $Node 'Node (-Node)'
if ((Split-Path -Leaf $Node) -notmatch '^node(\.exe)?$') { Stop-Install "-Node must be the host's node.exe, not another program." }
$Npm = Full-Path $Npm '-Npm'
Need-File $Npm 'npm (-Npm)'
if ((Split-Path -Leaf $Npm) -ne 'npm-cli.js') { Stop-Install '-Npm must be npm''s npm-cli.js (beside node.exe: node_modules\npm\bin\npm-cli.js).' }
$gitCmd = @(Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
if ($gitCmd.Count -eq 0) { Stop-Install 'git was not found on PATH.' }
$script:GitExe = $gitCmd[0].Source
$ReleaseDir = Join-Path $ReleasesDir $Sha
$script:From = $null

if ($Mode -eq 'Install') {
  $OfficeHome = Full-Path $OfficeHome '-OfficeHome'
  Need-Folder $OfficeHome 'The office home'
  Need-Folder (Join-Path $OfficeHome '.agent-office') 'The office data folder'
  if ($Port -lt 1024 -or $Port -gt 65535) { Stop-Install '-Port must be a whole number from 1024 to 65535.' }
  if ($Port -eq $ReservedPort) { Stop-Install "-Port can't be $ReservedPort`: Mission Control's bridge uses it." }
  $Csc = Full-Path $Csc '-Csc'
  Need-File $Csc 'The C# compiler (-Csc)'
  if ($ProjectsDir) { $ProjectsDir = Full-Path $ProjectsDir '-ProjectsDir'; Need-Folder $ProjectsDir 'The projects folder' }
  if ((Is-Inside $OfficeHome $IcHome) -or (Is-Inside $IcHome $OfficeHome)) { Stop-Install 'the office home and the Icathos folder must not be inside each other.' }
  if (Test-Path -LiteralPath $CurrentFile) { Stop-Install "Icathos is installed already ($CurrentFile exists). Use -Update or -Rollback." }

  Write-Host 'The plan:'
  Say "cache     $CacheRepo  (fetch main; stop unless its tip is $Sha)"
  Say "release   $ReleaseDir  (git worktree add --detach)"
  Say "packages  $ModulesDir\<key>  (npm ci with $Npm, only if the store lacks this set; then linked)"
  Say "electron  its program fetched with its own install.js and $Node, only if dist\electron.exe or path.txt is missing (about 100 MB)"
  Say "build     the release's own build and test steps, with $Node"
  Say "launcher  $LauncherDir  (dist\launcher\*.js, Icathos.exe compiled with $Csc, launcher.json)"
  Say "binding   office home $OfficeHome (named only, never changed), port $Port$(if ($ProjectsDir) { ", projects $ProjectsDir" })"
  Say "last      $CurrentFile  {sha: $Sha, previous: null}"
} else {
  $cur = Read-Current
  if ($null -eq $cur) { Stop-Install 'nothing is installed yet (no current.json); run the first install.' }
  if ($cur.Sha -ceq $Sha) { Stop-Install "$Sha is the current release already." }
  if (Rolled-Back $Sha) { Stop-Install "$Sha was rolled back before; it's installed again only once main moves." }
  $script:From = $cur.Sha
  Need-Closed | Out-Null
  Write-Host 'The plan:'
  Say "cache     $CacheRepo  (fetch main; stop unless its tip is $Sha)"
  Say "release   $ReleaseDir  (git worktree add --detach)"
  Say "packages  $ModulesDir\<key>  (npm ci with $Npm, only if the store lacks this set; then linked)"
  Say "electron  its program fetched with its own install.js and $Node, only if dist\electron.exe or path.txt is missing (about 100 MB)"
  Say "build     the release's own build and test steps, with $Node"
  Say "switch    $CurrentFile  {sha: $Sha, previous: $($cur.Sha)}; the next click is gated and rolls back by itself"
}

if ($WhatIfPreference) {
  # Read-only: ask the repository for main's tip without fetching anything into the cache.
  $ls = Invoke-Tool $script:GitExe @('-c', 'credential.interactive=never', 'ls-remote', '--quiet', $RepoUrl, 'refs/heads/main') $LocalAppData
  $tip = if ($ls.Code -eq 0 -and $ls.Out.Count -gt 0) { ("$($ls.Out[0])" -split '\s+')[0] } else { '' }
  if (-not (Is-Sha $tip)) { Stop-Install "couldn't read main's tip from $RepoUrl`: $(First-Line $ls)" }
  if ($tip -cne $Sha) { Stop-Install "main's tip is $tip, not $Sha." }
  Say "main's tip is $Sha, as given."
  Write-Host 'WhatIf: nothing was changed.'
  exit 0
}

if ($Mode -eq 'Update') { Confirm-Closed }

# ---- 2 to 5. Cache, release, packages, build and test --------------------------------------------------------
New-Item -ItemType Directory -Force -Path $IcHome | Out-Null
Ensure-Cache
Fetch-Tip
Stage-Release
Add-Record $script:From $Sha 'stage' 'ok' '' $null
Install-Packages
Build-Release

if ($Mode -eq 'Update') {
  Write-Current $Sha $cur.Sha
  Add-Record $cur.Sha $Sha 'switch' 'ok' 'switched by the owner (install-icathos.ps1 -Update)' $null
  Write-Host 'Done.'
  Say "current.json is $Sha (previous $($cur.Sha)). The next click on Icathos starts it under the gate, and goes back by itself if it doesn't start."
  exit 0
}

# ---- 6. The launcher ----------------------------------------------------------------------------------------
$exe = Install-LauncherFiles $ReleaseDir $null $Sha

$json ="{`n  ""officeHome"": $(Json-Str $OfficeHome),`n  ""port"": $Port,`n  ""node"": $(Json-Str $Node)"
if ($ProjectsDir) { $json += ",`n  ""projectsDir"": $(Json-Str $ProjectsDir)" }
$json += "`n}`n"
[IO.File]::WriteAllText($LauncherJson, $json, $Utf8)
$back = [IO.File]::ReadAllText($LauncherJson, $Utf8) | ConvertFrom-Json
if ((Prop $back 'officeHome') -ne $OfficeHome -or (Prop $back 'port') -ne $Port -or (Prop $back 'node') -ne $Node) { Stop-Install "$LauncherJson did not read back as written." }
Say "wrote $LauncherJson"

# ---- 7. current.json, last ------------------------------------------------------------------------------------
Write-Current $Sha $null
Add-Record $null $Sha 'install' 'ok' 'first install by the owner (install-icathos.ps1)' $null
Write-Host 'Done.'
Say "Installed $Sha. Next: double-click $exe and check the list in icathos/docs/one-click-launcher.md, BEFORE any shortcut changes."
exit 0
