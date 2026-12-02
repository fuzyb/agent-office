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

/** Run the real script against the fake world only: every path it gets must be inside the temp folder. */
function run(w: World, extra: string[] = [], over: Record<string, string> = {}, input?: string) {
  const params: Record<string, string> = {
    Desktop: w.desktop, TaskbarDir: w.taskbar, BackupDir: w.backups, IcathosTarget: w.launcher, IcathosWorkingDirectory: w.icathosDir, Today: TODAY, ...over,
  };
  for (const [k, v] of Object.entries(params)) {
    if (k === 'Today') continue;
    assert.ok(path.resolve(v).startsWith(path.resolve(w.root) + path.sep), `refusing to run the script with ${k} outside the test folder: ${v}`);
  }
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT];
  for (const [k, v] of Object.entries(params)) args.push(`-${k}`, v);
  args.push(...extra);
  const r = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true, input: input ?? '' });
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
