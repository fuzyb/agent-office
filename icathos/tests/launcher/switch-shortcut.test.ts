// S4-S2 part 2: the owner-run switch-shortcut script (icathos/launcher/owner/switch-shortcut.ps1), tested ONLY on
// fake shortcuts in a fresh temp folder. No real shortcut, desktop, taskbar or backup folder is ever passed to it:
// every path given to the script is checked to be inside this test's temp folder first. Windows only (it is a
// PowerShell script for WScript.Shell shortcuts); elsewhere the tests are skipped.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.join(import.meta.dirname, '..', '..', 'launcher', 'owner', 'switch-shortcut.ps1');
const WIN = process.platform === 'win32';
const TODAY = '2026-12-02';

/** Run PowerShell code (for making and reading fake shortcuts), with no profile and no prompts. */
function ps(code: string): string {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`powershell failed: ${r.stderr}`);
  return r.stdout;
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

function makeLink(file: string, target: string, args: string, folder: string) {
  ps(`$l = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(file)}); $l.TargetPath = ${q(target)}; $l.Arguments = ${q(args)}; $l.WorkingDirectory = ${q(folder)}; $l.Save()`);
}

interface Link { Target: string; Arguments: string; Folder: string }
function readLink(file: string): Link {
  return JSON.parse(ps(`$l = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(file)}); [pscustomobject]@{ Target = $l.TargetPath; Arguments = $l.Arguments; Folder = $l.WorkingDirectory } | ConvertTo-Json -Compress`)) as Link;
}
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** A fake world in a temp folder: a desktop and a taskbar folder with Mission Control-style shortcuts, a backup folder, an Icathos launcher. */
function world(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-switch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = {
    root,
    desktop: path.join(root, 'Desktop'),
    taskbar: path.join(root, 'TaskBar'),
    backups: path.join(root, 'shortcut-backups'),
    mc: path.join(root, 'hq', 'tools', 'mission-control'),
    icathosDir: path.join(root, 'Icathos'),
    psExe: path.join(root, 'fake-powershell.exe'),
  };
  for (const d of [p.desktop, p.taskbar, p.backups, p.mc, p.icathosDir]) mkdirSync(d, { recursive: true });
  writeFileSync(p.psExe, '');
  const launcher = path.join(p.icathosDir, 'icathos-launcher.cmd');
  writeFileSync(launcher, '');
  const mcArgs = `-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "& 'node.exe' 'native-launch.mjs'"`;
  const deskLink = path.join(p.desktop, 'AI Operations HQ.lnk');
  const taskLink = path.join(p.taskbar, 'AI Operations HQ.lnk');
  makeLink(deskLink, p.psExe, mcArgs, p.mc);
  makeLink(taskLink, p.psExe, mcArgs, p.mc);
  // "AI Office" on the desktop: never touched.
  const office = path.join(p.desktop, 'AI Office.lnk');
  makeLink(office, p.psExe, '/c start.cmd', p.root);
  return { ...p, launcher, mcArgs, deskLink, taskLink, office };
}
type World = ReturnType<typeof world>;

const PATH_PARAMS = ['Desktop', 'TaskbarDir', 'BackupDir', 'IcathosTarget', 'IcathosWorkingDirectory'] as const;

function params(w: World, over: Record<string, string>): Record<string, string> {
  const p: Record<string, string> = {
    Desktop: w.desktop, TaskbarDir: w.taskbar, BackupDir: w.backups, IcathosTarget: w.launcher, IcathosWorkingDirectory: w.icathosDir, Today: TODAY, ...over,
  };
  for (const k of PATH_PARAMS) {
    // Relative paths resolve against the temp folder, which is also the script's working folder.
    assert.ok(path.resolve(w.root, p[k]).startsWith(path.resolve(w.root) + path.sep), `refusing to run the script with ${k} outside the test folder: ${p[k]}`);
  }
  return p;
}

/**
 * Run the real script with stand-in PowerShell functions defined first, so a step of the script throws on cue.
 * A function wins over a cmdlet of the same name, so `function Remove-Item { ... }` replaces the script's
 * Remove-Item, and the stand-in passes the calls it doesn't refuse on to the real cmdlet. Fake world only.
 */
function runWith(w: World, standIns: string) {
  const p = params(w, {});
  const call = Object.entries(p).map(([k, v]) => `-${k} ${q(v)}`).join(' ');
  const code = `${standIns}\n& ${q(SCRIPT)} ${call} -IdleConfirmed\nexit $LASTEXITCODE`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, cwd: w.root });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Run the real script against the fake world only: every path it gets must be inside the temp folder. */
function run(w: World, extra: string[] = [], over: Record<string, string> = {}, input?: string) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT];
  for (const [k, v] of Object.entries(params(w, over))) args.push(`-${k}`, v);
  args.push(...extra);
  const r = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true, input: input ?? '', cwd: w.root });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Every file under the world, with its hash: to show that nothing changed. */
function snapshot(w: World): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[path.relative(w.root, f)] = hash(f);
    }
  };
  walk(w.root);
  return out;
}

const opts = { skip: !WIN && 'Windows only: a PowerShell script for WScript.Shell shortcuts' };

test('the script itself: owner-run, every path required, no process commands, nothing of Mission Control but the two shortcuts', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  assert.match(src, /OWNER-RUN ONLY/);
  assert.match(src, /Agents never run it/);
  assert.match(src, /SupportsShouldProcess = \$true/);
  for (const p of ['Desktop', 'TaskbarDir', 'BackupDir', 'IcathosTarget', 'IcathosWorkingDirectory']) {
    assert.match(src, new RegExp(`\\[Parameter\\(Mandatory = \\$true\\)\\] \\[string\\]\\$${p}`), `${p} is required`);
  }
  const code = src.replace(/<#[\s\S]*?#>/g, '').replace(/^\s*#.*$/gm, '');
  for (const banned of [/Start-Process/i, /Stop-Process/i, /Invoke-Item/i, /taskkill/i, /Get-Process/i, /Get-CimInstance/i, /Restart-/i, /-Recurse/i, /Set-ItemProperty/i, /HKCU:|HKLM:/i, /\.Run\(/, /& \$/]) {
    assert.doesNotMatch(code, banned, `the script must not contain ${banned}`);
  }
  assert.ok(/^[\x00-\x7F]*$/.test(src), 'ASCII only (Windows PowerShell 5.1 reads it without a BOM)');
});

test('-WhatIf prints the plan and changes nothing', opts, (t) => {
  const w = world(t);
  const before = snapshot(w);
  const r = run(w, ['-WhatIf']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /The plan:/);
  assert.match(r.out, /back up .*AI Operations HQ\.lnk -> .*Desktop__AI Operations HQ__2026-12-02\.lnk/);
  assert.match(r.out, /WhatIf: nothing was changed\./);
  assert.deepEqual(snapshot(w), before);
});

test('the switch: backups first and checked, "Mission Control (backup)" with the old target, Icathos on the desktop, the taskbar repointed in place', opts, (t) => {
  const w = world(t);
  const deskHash = hash(w.deskLink);
  const taskHash = hash(w.taskLink);
  const officeHash = hash(w.office);
  const old = readLink(w.deskLink);
  const r = run(w, ['-IdleConfirmed']);
  assert.equal(r.code, 0, r.out);
  const deskBackup = path.join(w.backups, `Desktop__AI Operations HQ__${TODAY}.lnk`);
  const taskBackup = path.join(w.backups, `TaskBar__AI Operations HQ__${TODAY}.lnk`);
  assert.equal(hash(deskBackup), deskHash, 'the desktop backup is the original, byte for byte');
  assert.equal(hash(taskBackup), taskHash);
  assert.deepEqual(readLink(path.join(w.desktop, 'Mission Control (backup).lnk')), old, 'the backup shortcut starts Mission Control exactly as before');
  assert.deepEqual(readLink(path.join(w.desktop, 'Icathos.lnk')), { Target: w.launcher, Arguments: '', Folder: w.icathosDir });
  assert.equal(existsSync(w.deskLink), false, 'the old desktop shortcut is gone');
  assert.equal(existsSync(w.taskLink), true, 'the taskbar shortcut keeps its name (so the pin keeps working)');
  assert.deepEqual(readLink(w.taskLink), { Target: w.launcher, Arguments: '', Folder: w.icathosDir });
  assert.equal(hash(w.office), officeHash, '"AI Office" is untouched');
  assert.match(r.out, /Done\./);
});

test('run again after the switch: it refuses, and makes no new backup', opts, (t) => {
  const w = world(t);
  assert.equal(run(w, ['-IdleConfirmed']).code, 0);
  // Put a shortcut back under the old name pointing at Icathos, as if someone ran it twice.
  makeLink(w.deskLink, w.launcher, '', w.icathosDir);
  const before = snapshot(w);
  const r = run(w, ['-IdleConfirmed']);
  assert.equal(r.code, 1);
  assert.match(r.out, /does not start Mission Control.*Already switched\?/);
  assert.deepEqual(snapshot(w), before);
});

test('an existing backup is never overwritten: the next one that day gets -2', opts, (t) => {
  const w = world(t);
  const earlier = path.join(w.backups, `Desktop__AI Operations HQ__${TODAY}.lnk`);
  writeFileSync(earlier, 'an earlier backup');
  const r = run(w, ['-IdleConfirmed']);
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(earlier, 'utf8'), 'an earlier backup');
  assert.ok(existsSync(path.join(w.backups, `Desktop__AI Operations HQ__${TODAY}-2.lnk`)));
  assert.ok(existsSync(path.join(w.backups, `TaskBar__AI Operations HQ__${TODAY}.lnk`)));
});

test('a failure after the backups undoes everything: created shortcuts removed, both originals restored and checked', opts, (t) => {
  const w = world(t);
  const old = readLink(w.deskLink);
  const deskHash = hash(w.deskLink);
  // The taskbar shortcut can't be written (read-only): the switch fails at its last change.
  chmodSync(w.taskLink, 0o444);
  let r: ReturnType<typeof run>;
  try {
    r = run(w, ['-IdleConfirmed']);
  } finally {
    if (existsSync(w.taskLink)) chmodSync(w.taskLink, 0o666); // so the temp folder can be removed
  }
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAILED:/);
  assert.match(r.out, /both shortcuts are restored from the backups and checked/);
  assert.equal(existsSync(path.join(w.desktop, 'Mission Control (backup).lnk')), false);
  assert.equal(existsSync(path.join(w.desktop, 'Icathos.lnk')), false);
  assert.equal(hash(w.deskLink), deskHash);
  assert.deepEqual(readLink(w.deskLink), old);
  assert.deepEqual(readLink(w.taskLink), old);
  assert.ok(existsSync(path.join(w.backups, `Desktop__AI Operations HQ__${TODAY}.lnk`)), 'the backups stay');
});

test("the undo's own Remove-Item throws: every removal is tried and reported, both shortcuts are still restored and checked", opts, (t) => {
  const w = world(t);
  const old = readLink(w.deskLink);
  const deskHash = hash(w.deskLink);
  // Every Remove-Item throws: the switch fails at its last step (removing the old desktop shortcut), and the
  // undo can't remove the two shortcuts it created either.
  const r = runWith(w, `function Remove-Item { param([string]$LiteralPath) throw "test: cannot delete $LiteralPath" }`);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAILED: test: cannot delete .*Desktop[\\/]AI Operations HQ\.lnk/);
  assert.match(r.out, /restored and checked: .*TaskBar[\\/]AI Operations HQ\.lnk/);
  assert.match(r.out, /restored and checked: .*Desktop[\\/]AI Operations HQ\.lnk/);
  assert.match(r.out, /COULD NOT REMOVE .*Icathos\.lnk .*delete it by hand/);
  assert.match(r.out, /COULD NOT REMOVE .*Mission Control \(backup\)\.lnk .*delete it by hand/, 'the second removal ran after the first threw');
  assert.match(r.out, /both shortcuts are restored from the backups and checked/);
  assert.match(r.out, /The backups are kept: .*Desktop__AI Operations HQ__2026-12-02\.lnk, .*TaskBar__AI Operations HQ__2026-12-02\.lnk/);
  assert.match(r.out, /STOPPED, NOT FULLY UNDONE/);
  assert.equal(hash(w.deskLink), deskHash);
  assert.deepEqual(readLink(w.taskLink), old, 'the taskbar shortcut, repointed before the failure, is back');
  assert.ok(existsSync(path.join(w.desktop, 'Icathos.lnk')), 'left for Sky, as the output says');
});

test("the undo's own Copy-Item throws: that restore is named for doing by hand, and the other undo steps still run", opts, (t) => {
  const w = world(t);
  const old = readLink(w.deskLink);
  const deskHash = hash(w.deskLink);
  const taskBackup = path.join(w.backups, `TaskBar__AI Operations HQ__${TODAY}.lnk`);
  // The taskbar shortcut is read-only, so the switch fails when it repoints it; and the undo's first step,
  // the Copy-Item -Force of its backup back over it, throws. Every other Copy-Item is the real one.
  chmodSync(w.taskLink, 0o444);
  let r: ReturnType<typeof runWith>;
  try {
    r = runWith(w, [
      'function Copy-Item { param([string]$LiteralPath, [string]$Destination, [switch]$Force)',
      `  if ($Force -and $Destination -eq ${q(w.taskLink)}) { throw 'test: the restore copy failed' }`,
      '  Microsoft.PowerShell.Management\\Copy-Item -LiteralPath $LiteralPath -Destination $Destination -Force:$Force }',
    ].join('\n'));
  } finally {
    if (existsSync(w.taskLink)) chmodSync(w.taskLink, 0o666); // so the temp folder can be removed
  }
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAILED:/);
  assert.match(r.out, /restoring .*TaskBar[\\/]AI Operations HQ\.lnk failed: test: the restore copy failed/);
  assert.ok(r.out.includes(`COULD NOT VERIFY the restore: copy ${taskBackup} back to ${w.taskLink} by hand.`), r.out);
  assert.match(r.out, /restored and checked: .*Desktop[\\/]AI Operations HQ\.lnk/, 'the next undo step ran');
  assert.match(r.out, /removed .*Icathos\.lnk/);
  assert.match(r.out, /removed .*Mission Control \(backup\)\.lnk/);
  assert.doesNotMatch(r.out, /both shortcuts are restored/);
  assert.match(r.out, /STOPPED, NOT FULLY UNDONE/);
  assert.equal(existsSync(path.join(w.desktop, 'Icathos.lnk')), false);
  assert.equal(existsSync(path.join(w.desktop, 'Mission Control (backup).lnk')), false);
  assert.equal(hash(w.deskLink), deskHash);
  assert.deepEqual(readLink(w.taskLink), old, 'never changed, since it could not be written');
  assert.ok(existsSync(taskBackup), 'the backup is kept');
});

test('a backup copy that throws stops with a clear message, and no shortcut changes', opts, (t) => {
  const w = world(t);
  const before = snapshot(w);
  const r = runWith(w, 'function Copy-Item { throw "test: the disk is full" }');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /STOPPED: the backups could not be made and checked: test: the disk is full/);
  assert.match(r.out, /No shortcut was changed/);
  assert.deepEqual(snapshot(w), before);
});

test('refusals for bad names, a bad date and relative Icathos paths, before anything changes', opts, (t) => {
  const cases: [string, Record<string, string>, RegExp][] = [
    ['a name with a folder', { NewName: '..\\Icathos' }, /is not a plain file name/],
    ['a name with ..', { BackupName: 'x..y' }, /is not a plain file name/],
    ['a name with a slash', { OldName: 'a/b' }, /is not a plain file name/],
    ['an empty name', { NewName: ' ' }, /is not a plain file name/],
    ['a relative Icathos target', { IcathosTarget: 'Icathos\\icathos-launcher.cmd' }, /is not a full path/],
    ['a relative Icathos folder', { IcathosWorkingDirectory: 'Icathos' }, /is not a full path/],
    ['a date with a folder in it', { Today: '2026-12-02\\..\\x' }, /Today/],
  ];
  for (const [why, over, expect] of cases) {
    const w = world(t);
    const before = snapshot(w);
    const r = run(w, ['-IdleConfirmed'], over);
    assert.equal(r.code, 1, `${why}: ${r.out}`);
    assert.match(r.out, expect, why);
    assert.deepEqual(snapshot(w), before, `${why}: nothing changed`);
  }
});

test('refusals before anything changes: not Mission Control, targets differ, names taken, no Icathos target or backup folder, not idle', opts, (t) => {
  const cases: [string, (w: World) => void, string[], Record<string, string>, RegExp, string?][] = [
    ['the desktop shortcut is not Mission Control', (w) => makeLink(w.deskLink, w.psExe, '/c other.cmd', w.root), ['-IdleConfirmed'], {}, /does not start Mission Control/],
    ['desktop and taskbar differ', (w) => makeLink(w.taskLink, w.psExe, `${w.mcArgs} --other`, w.mc), ['-IdleConfirmed'], {}, /point at different things/],
    ['"Mission Control (backup)" exists', (w) => writeFileSync(path.join(w.desktop, 'Mission Control (backup).lnk'), 'x'), ['-IdleConfirmed'], {}, /already exists; it is never overwritten/],
    ['"Icathos" exists', (w) => writeFileSync(path.join(w.desktop, 'Icathos.lnk'), 'x'), ['-IdleConfirmed'], {}, /already exists/],
    ['no Icathos target', () => {}, ['-IdleConfirmed'], { IcathosTarget: 'MISSING' }, /the Icathos target .* was not found/],
    ['no backup folder', () => {}, ['-IdleConfirmed'], { BackupDir: 'MISSING' }, /the backup folder .* was not found/],
    ['not confirmed idle', () => {}, [], {}, /not confirmed idle/, 'nope\n'],
  ];
  for (const [why, setup, extra, over, expect, input] of cases) {
    const w = world(t);
    setup(w);
    const resolved = Object.fromEntries(Object.entries(over).map(([k, v]) => [k, path.join(w.root, v)]));
    const before = snapshot(w);
    const r = run(w, extra, resolved, input);
    assert.equal(r.code, 1, `${why}: ${r.out}`);
    assert.match(r.out, expect, why);
    assert.deepEqual(snapshot(w), before, `${why}: nothing changed`);
  }
});
