// The one-click launcher, L3: launcher.json (config.ts). Paths and a port only; every key checked; an unknown key
// refused; the Windows rules tested with path.win32 on any machine; the file checks on stand-in and real folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CONFIG_MAX_BYTES, LAUNCHER_CONFIG_FILE, launcherConfigFile, nodeConfigFs, officeDataDir, parseLauncherConfig, readLauncherConfig, RESERVED_PORT,
  type ConfigFs,
} from '../../launcher/config.js';

const win = path.win32.isAbsolute;
const GOOD = { officeHome: 'D:\\Office\\home', port: 4610, node: 'C:\\Program Files\\nodejs\\node.exe' };
const text = (o: Record<string, unknown>) => JSON.stringify(o);

test('a good launcher.json: the office home, port 4610 and the host Node; projectsDir only when set', () => {
  assert.deepEqual(parseLauncherConfig(text(GOOD), win), { ok: true, config: { ...GOOD, projectsDir: null } });
  assert.deepEqual(parseLauncherConfig(text({ ...GOOD, projectsDir: 'F:\\Projects' }), win), { ok: true, config: { ...GOOD, projectsDir: 'F:\\Projects' } });
  assert.deepEqual(parseLauncherConfig(text({ ...GOOD, projectsDir: null }), win), { ok: true, config: { ...GOOD, projectsDir: null } });
  assert.equal(parseLauncherConfig(text({ ...GOOD, node: 'C:\\nodejs\\NODE.EXE' }), win).ok, true, 'Windows names are case-insensitive');
  assert.equal(parseLauncherConfig(text({ officeHome: '/home/sky/office', port: 4610, node: '/usr/bin/node' }), path.posix.isAbsolute).ok, true);
});

const bad: [string, unknown, RegExp][] = [
  ['not JSON', '{', /isn't valid JSON/],
  ['an array', '[]', /isn't a JSON object/],
  ['null', 'null', /isn't a JSON object/],
  ['an unknown setting (a password would be one)', { ...GOOD, password: 'hunter2' }, /a setting the launcher doesn't know: "password"/],
  ['an unknown setting such as automerge', { ...GOOD, AGENT_OFFICE_AUTOMERGE: 'enabled' }, /doesn't know/],
  ['no officeHome', { port: 4610, node: GOOD.node }, /missing "officeHome"/],
  ['no port', { officeHome: GOOD.officeHome, node: GOOD.node }, /missing "port"/],
  ['no node', { officeHome: GOOD.officeHome, port: 4610 }, /missing "node"/],
  ['a relative office home', { ...GOOD, officeHome: 'office-home' }, /"officeHome" must be a full path/],
  ['an office home with a NUL', { ...GOOD, officeHome: 'F:\\HQ\u0000\\x' }, /"officeHome" must be a full path/],
  ['an office home that is not a string', { ...GOOD, officeHome: 42 }, /"officeHome" must be a full path/],
  ['a port as a string', { ...GOOD, port: '4610' }, /"port" must be a whole number/],
  ['a port with a fraction', { ...GOOD, port: 4610.5 }, /"port" must be a whole number/],
  ['a port below 1024', { ...GOOD, port: 80 }, /"port" must be a whole number from 1024 to 65535/],
  ['a port above 65535', { ...GOOD, port: 70000 }, /"port" must be a whole number/],
  ["Mission Control's 4600", { ...GOOD, port: RESERVED_PORT }, /can't be 4600/],
  ['a relative node', { ...GOOD, node: 'node.exe' }, /"node" must be the full path/],
  ["Electron's executable as node", { ...GOOD, node: 'C:\\x\\icathos\\node_modules\\electron\\dist\\electron.exe' }, /must be the host's node\.exe/],
  ['another program as node', { ...GOOD, node: 'C:\\Windows\\System32\\cmd.exe' }, /must be the host's node\.exe/],
  ['node.exe.bat', { ...GOOD, node: 'C:\\x\\node.exe.bat' }, /must be the host's node\.exe/],
  ['a relative projects folder', { ...GOOD, projectsDir: 'projects' }, /"projectsDir" must be a full path/],
];
for (const [name, value, why] of bad) {
  test(`refused: ${name}`, () => {
    const out = parseLauncherConfig(typeof value === 'string' ? value : text(value as Record<string, unknown>), win);
    assert.equal(out.ok, false);
    if (!out.ok) assert.match(out.message, why);
  });
}

test('refused: a file too big to be the settings', () => {
  const out = parseLauncherConfig(`${text(GOOD)}${' '.repeat(CONFIG_MAX_BYTES)}`, win);
  assert.equal(out.ok, false);
});

test("the messages name the setting, never its value (a path or anything secret-shaped someone put there)", () => {
  const values = ['F:\\secret-folder\\x', 'relative-secret-folder', 'C:\\secret-tool\\evil.exe'];
  for (const o of [{ ...GOOD, officeHome: values[1] }, { ...GOOD, node: values[2] }, { ...GOOD, projectsDir: values[1] }, { ...GOOD, port: 'secret' }]) {
    const out = parseLauncherConfig(text(o), win);
    assert.equal(out.ok, false);
    if (!out.ok) for (const v of [...values, 'secret']) assert.ok(!out.message.includes(v), out.message);
  }
});

test('the office data folder and the settings file are where the office and the launcher keep them', () => {
  assert.equal(officeDataDir({ officeHome: path.join('X', 'office-home') }), path.join('X', 'office-home', '.agent-office'));
  assert.equal(launcherConfigFile(path.join('L', 'launcher')), path.join('L', 'launcher', LAUNCHER_CONFIG_FILE));
});

// ── What it names must be there ──────────────────────────────────────────────────

function fakeFs(files: Record<string, string>, dirs: string[]): ConfigFs {
  return {
    read: (f) => {
      if (!(f in files)) throw new Error('ENOENT');
      return files[f];
    },
    kind: (p) => (dirs.includes(p) ? 'dir' : p in files || p === GOOD.node ? 'file' : null),
    isAbsolute: win,
  };
}
const FILE = 'L:\\Icathos\\launcher\\launcher.json';
const HOME_DIRS = [GOOD.officeHome, path.join(GOOD.officeHome, '.agent-office')];

test('readLauncherConfig: the office home must be an existing office home, and Node must be there; it never creates either', () => {
  assert.equal(readLauncherConfig(FILE, fakeFs({ [FILE]: text(GOOD) }, HOME_DIRS)).ok, true);
  assert.equal(readLauncherConfig(FILE, fakeFs({ [FILE]: `\uFEFF${text(GOOD)}` }, HOME_DIRS)).ok, true, 'a byte-order mark (Windows PowerShell 5.1 writes one)');
  const cases: [string, ConfigFs, RegExp][] = [
    ['no settings file', fakeFs({}, HOME_DIRS), /couldn't be read\. Run the Icathos install script again/],
    ['no office home', fakeFs({ [FILE]: text(GOOD) }, []), /not a folder on this PC/],
    ['a home with no .agent-office', fakeFs({ [FILE]: text(GOOD) }, [GOOD.officeHome]), /has no \.agent-office folder/],
    ['no node.exe', { ...fakeFs({ [FILE]: text(GOOD) }, HOME_DIRS), kind: (p) => (HOME_DIRS.includes(p) ? 'dir' : null) }, /The Node named in launcher\.json is not on this PC/],
  ];
  for (const [name, fs, why] of cases) {
    const out = readLauncherConfig(FILE, fs);
    assert.equal(out.ok, false, name);
    if (!out.ok) assert.match(out.message, why, name);
  }
});

test('readLauncherConfig on real folders: an office home in temp, and this Node', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'office-home');
  mkdirSync(path.join(home, '.agent-office'), { recursive: true });
  const file = path.join(root, LAUNCHER_CONFIG_FILE);
  writeFileSync(file, text({ officeHome: home, port: 4610, node: process.execPath }));
  assert.deepEqual(readLauncherConfig(file, nodeConfigFs), { ok: true, config: { officeHome: home, port: 4610, node: process.execPath, projectsDir: null } });
  writeFileSync(file, text({ officeHome: path.join(root, 'missing'), port: 4610, node: process.execPath }));
  assert.equal(readLauncherConfig(file, nodeConfigFs).ok, false);
  writeFileSync(file, `${text({ officeHome: home, port: 4610, node: process.execPath })}${' '.repeat(CONFIG_MAX_BYTES)}`);
  assert.equal(readLauncherConfig(file, nodeConfigFs).ok, false, 'an oversized file is refused');
});
