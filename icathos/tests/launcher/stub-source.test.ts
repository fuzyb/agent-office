// The console-free entries (L4): Icathos.exe's C# source and the VBS fallback. Their rules are checked on the source
// everywhere: GUI subsystem, Node started hidden, no argument passed on, only launcher.json's "node" read, nothing
// stopped, and the same handshake as main.ts.
//
// The real build is OPT-IN (ICATHOS_CSC_TEST=1, Windows, with the in-box C# compiler): it compiles Icathos.exe into a
// temp folder and runs it against a stand-in main.js that answers "ok". It never runs the real launcher, never touches
// a shortcut, and never shows a message box (only the "ok" path is run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HANDSHAKE, okLine } from '../../launcher/main.js';

const owner = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'launcher', 'owner');
const cs = readFileSync(path.join(owner, 'IcathosLauncher.cs'), 'utf8');
const vbs = readFileSync(path.join(owner, 'Icathos.vbs'), 'utf8');
/** The source without comments, so a rule can't be met by a comment. */
const csCode = cs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const vbsCode = vbs.replace(/^\s*'.*$/gm, '');

test('both sources are ASCII (csc and wscript read them without a byte-order mark)', () => {
  assert.ok(/^[\x00-\x7F]*$/.test(cs), 'IcathosLauncher.cs');
  assert.ok(/^[\x00-\x7F]*$/.test(vbs), 'Icathos.vbs');
});

test('Icathos.exe is built as a GUI program, and says how', () => {
  assert.match(cs, /\/target:winexe/);
  assert.match(cs, /\/reference:System\.Web\.Extensions\.dll/);
});

test('Icathos.exe starts Node hidden, with no shell, and with exactly main.js as its argument', () => {
  assert.match(csCode, /start\.CreateNoWindow = true;/);
  assert.match(csCode, /start\.UseShellExecute = false;/);
  assert.match(csCode, /start\.RedirectStandardOutput = true;/);
  assert.match(csCode, /start\.Arguments = Quote\(script\);/);
  assert.equal((csCode.match(/\.Arguments\s*=/g) ?? []).length, 1, 'the only arguments set');
  assert.match(csCode, /Path\.Combine\(here, "main\.js"\)/);
});

test('Icathos.exe passes nothing of its own command line on', () => {
  assert.match(csCode, /static int Main\(\)/, 'Main takes no arguments');
  assert.doesNotMatch(csCode, /GetCommandLineArgs|Environment\.CommandLine|string\[\] args/);
});

test('Icathos.exe reads only launcher.json, and only its "node" value, a full path to node.exe', () => {
  assert.equal((csCode.match(/File\.ReadAll\w+\(/g) ?? []).length, 1);
  assert.match(csCode, /"launcher\.json"/);
  assert.match(csCode, /TryGetValue\("node"/);
  assert.match(csCode, /"node\.exe"/);
  assert.match(csCode, /Path\.IsPathRooted\(node\)/);
});

test('Icathos.exe stops nothing and waits on nothing but the one handshake line', () => {
  assert.doesNotMatch(csCode, /\.Kill\(|taskkill|WaitForExit|Process\.GetProcess/);
  assert.match(csCode, new RegExp(`"${HANDSHAKE} "`), "the same handshake as main.ts");
  assert.match(csCode, /"ok"/);
  assert.match(csCode, /"error "/);
  assert.match(csCode, /HandshakeMs = 60000/);
});

test('the VBS fallback runs Node hidden (style 0), without waiting, and ignores its arguments', () => {
  assert.match(vbsCode, /shell\.Run """" & node & """ """ & script & """", 0, False/);
  assert.doesNotMatch(vbsCode, /WScript\.Arguments/);
  assert.equal((vbsCode.match(/\.Run /g) ?? []).length, 1);
  assert.doesNotMatch(vbsCode, /\.Exec\b|Terminate|taskkill/i, 'Exec would show a console window');
  assert.match(vbsCode, /"launcher\.json"/);
  assert.match(vbsCode, /"node\.exe"/);
});

const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const optIn = process.env.ICATHOS_CSC_TEST === '1' && process.platform === 'win32' && existsSync(csc);

test('opt-in: Icathos.exe compiles with the in-box C# compiler and exits 0 on "ok", leaving the stand-in running alone', { skip: optIn ? false : 'set ICATHOS_CSC_TEST=1 on Windows to compile and run Icathos.exe' }, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-exe-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const dir = path.join(root, 'Icathos', 'launcher');
  mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'Icathos.exe');
  const built = spawnSync(csc, ['/nologo', '/target:winexe', '/optimize+', '/reference:System.Web.Extensions.dll', `/out:${exe}`, path.join(owner, 'IcathosLauncher.cs')], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  // The PE header says GUI subsystem (2), not console (3): Windows gives it no console window.
  const pe = readFileSync(exe);
  const at = pe.readUInt32LE(0x3c);
  assert.equal(pe.toString('latin1', at, at + 4), 'PE\0\0');
  assert.equal(pe.readUInt16LE(at + 4 + 20 + 68), 2, 'IMAGE_SUBSYSTEM_WINDOWS_GUI');
  // A stand-in launcher: it answers "ok", then exits by itself a moment later (as if the app had closed).
  writeFileSync(path.join(dir, 'main.js'), `process.stdout.write(${JSON.stringify(`${okLine('started')}\n`)}); setTimeout(() => {}, 300);\n`);
  writeFileSync(path.join(dir, 'launcher.json'), JSON.stringify({ officeHome: root, port: 4610, node: process.execPath }));
  const t0 = Date.now();
  const ran = spawnSync(exe, ['--ignored', 'C:\\anything'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  assert.equal(ran.status, 0, 'exit 0 on the ok line (and the extra arguments were ignored)');
  assert.ok(Date.now() - t0 < 30_000, 'it returns at the handshake, not after the app');
});
