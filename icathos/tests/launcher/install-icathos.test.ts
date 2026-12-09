// L5 of the one-click launcher: the owner-run install script (icathos/launcher/owner/install-icathos.ps1), tested
// ONLY in a fresh temp folder. No real %LOCALAPPDATA%, office home, npm, C# compiler or network is ever used:
//   - every path given to the script is checked to be inside this test's temp folder first;
//   - "fuzyb/agent-office" is a local repository: git's own url.<local>.insteadOf, in a global config of the
//     test's own, and GIT_ALLOW_PROTOCOL=file, so a fetch can't reach the network;
//   - npm and csc are stand-ins (a fake npm-cli.js run by this Node, a csc.cmd), and the fake packages hold a
//     stand-in tsx that only maps `./x.js` to `./x.ts` (Node strips the types itself);
//   - the fake repository carries the REAL icathos/launcher/release.ts and process.ts, so the script's linking,
//     package key and build steps are the real ones.
// Windows only (a PowerShell script); elsewhere only the source checks run.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseLauncherConfig } from '../../launcher/config.js';
import { OFFICE_REPO_URL, packageKey, readCurrent, readRecords, rolledBackShas } from '../../launcher/release.js';

const LAUNCHER = path.join(import.meta.dirname, '..', '..', 'launcher');
const SCRIPT = path.join(LAUNCHER, 'owner', 'install-icathos.ps1');
const WIN = process.platform === 'win32';
const opts = { skip: !WIN && 'Windows only: an owner-run PowerShell script' };

// The Icathos icon Icathos.exe carries: the brand file already in every release checkout.
const ICON_REL = 'src/client/public/assets/icathos-v1/icathos.ico';
/** csc's arguments for Icathos.exe: a GUI program, carrying the release's icon unless that file is missing. */
const cscArgs = (out: string, rel: string, icon = true) => [
  '/nologo', '/target:winexe', '/optimize+', `/out:${out}`,
  ...(icon ? [`/win32icon:${path.join(rel, ...ICON_REL.split('/'))}`] : []),
  path.join(rel, 'icathos', 'launcher', 'owner', 'IcathosLauncher.cs'),
];

const TEST_OK = "import test from 'node:test';\ntest('ok', () => {});\n";
const TEST_BAD = "import test from 'node:test';\ntest('bad', () => { throw new Error('broken on purpose'); });\n";

function baseFiles(): Record<string, string> {
  return {
    'package.json': JSON.stringify({ name: 'fake-office', devDependencies: { vite: '^8.0.0' } }, null, 2),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/vite': { version: '8.0.0' } } }, null, 2),
    'icathos/package.json': JSON.stringify({ name: 'icathos', type: 'module', devDependencies: { electron: '45.5.0' } }, null, 2),
    'icathos/package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/electron': { version: '45.5.0' } } }, null, 2),
    // The real release manager: the script links and builds through it.
    'icathos/launcher/release.ts': readFileSync(path.join(LAUNCHER, 'release.ts'), 'utf8'),
    'icathos/launcher/process.ts': readFileSync(path.join(LAUNCHER, 'process.ts'), 'utf8'),
    'icathos/launcher/owner/IcathosLauncher.cs': '// stand-in for the L4 stub source\n',
    // Where every release carries the brand's .ico (the real one is checked below, not copied here).
    [ICON_REL]: 'stand-in icon\n',
    'icathos/dist/launcher/main.js': '// stand-in launcher main\n',
    'icathos/dist/launcher/stub.js': '// stand-in launcher module\n',
    'icathos/dist/launcher/notes.txt': 'not a launcher file\n',
    'icathos/tests/scene/ok.test.ts': TEST_OK,
    'icathos/tests/shell/ok.test.ts': TEST_OK,
    'icathos/tests/backend/ok.test.ts': TEST_OK,
  };
}

// The stand-in npm: records each call; `ci` writes fake packages (a tsx that maps .js to .ts, a vite and a tsc that
// do nothing, an electron folder). A file named npm-fail in the world makes it fail.
const FAKE_NPM = `import fs from 'node:fs';
import path from 'node:path';
const root = path.join(import.meta.dirname, '..');
const cwd = process.cwd();
fs.appendFileSync(path.join(root, 'npm-calls.log'), JSON.stringify({ cwd, args: process.argv.slice(2) }) + '\\n');
if (fs.existsSync(path.join(root, 'npm-fail'))) process.exit(3);
if (process.argv[2] !== 'ci') process.exit(2);
const w = (rel, text) => { const f = path.join(cwd, 'node_modules', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
w('.package-lock.json', '{}');
if (path.basename(cwd) === 'icathos') {
  // As Electron 45 ships: a package with no install script and no program; its own install.js fetches the program.
  w('electron/package.json', JSON.stringify({ name: 'electron', version: '45.5.0' }));
  w('electron/install.js', [
    "const fs = require('fs'); const path = require('path');",
    'const root = ' + JSON.stringify(root) + ';',
    "fs.appendFileSync(path.join(root, 'electron-calls.log'), JSON.stringify({ cwd: process.cwd(), dir: __dirname }) + String.fromCharCode(10));",
    "if (fs.existsSync(path.join(root, 'electron-fail'))) process.exit(4);",
    "if (!fs.existsSync(path.join(root, 'electron-noop'))) {",
    "  fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });",
    "  fs.writeFileSync(path.join(__dirname, 'dist', 'electron.exe'), 'MZ stand-in electron');",
    "  fs.writeFileSync(path.join(__dirname, 'path.txt'), 'electron.exe');",
    '}',
  ].join('\\n'));
} else {
  w('tsx/package.json', JSON.stringify({ name: 'tsx', type: 'module', exports: './index.mjs' }));
  w('tsx/index.mjs', [
    "import { registerHooks } from 'node:module';",
    'registerHooks({ resolve(s, c, next) { try { return next(s, c); } catch (e) {',
    "  if (s.startsWith('.') && s.endsWith('.js')) return next(s.slice(0, -3) + '.ts', c); throw e; } } });",
  ].join('\\n'));
  w('vite/bin/vite.js', 'process.exit(0);\\n');
  w('typescript/bin/tsc', 'process.exit(0);\\n');
}
`;

// The stand-in csc: records its arguments, and writes the /out: file. A file named csc-fail makes it fail.
const FAKE_CSC = `import fs from 'node:fs';
import path from 'node:path';
const root = path.join(import.meta.dirname, '..');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, 'csc-calls.log'), JSON.stringify(args) + '\\n');
if (fs.existsSync(path.join(root, 'csc-fail'))) { console.log('error CS0000: failing on purpose'); process.exit(1); }
const out = args.find((a) => a.startsWith('/out:')).slice(5);
fs.writeFileSync(out, 'MZ stand-in exe from ' + args[args.length - 1]);
`;

interface World {
  root: string;
  upstream: string;
  lad: string;
  icHome: string;
  officeHome: string;
  npm: string;
  csc: string;
  port: number;
  env: NodeJS.ProcessEnv;
  sha: string;
  commit(files: Record<string, string>, title: string): string;
  npmCalls(): { cwd: string; args: string[] }[];
  cscCalls(): string[][];
  /** Each run of the electron package's own (stand-in) install.js: the folder it ran in, and its own folder. */
  electronCalls(): { cwd: string; dir: string }[];
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => resolve(typeof a === 'object' && a ? a.port : 0));
    });
  });
}

async function world(t: { after(fn: () => void): void }): Promise<World> {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-install-'));
  t.after(() => dispose(root));
  const upstream = path.join(root, 'upstream');
  const lad = path.join(root, 'LocalAppData');
  const officeHome = path.join(root, 'data-s4');
  const tools = path.join(root, 'tools');
  for (const d of [upstream, lad, path.join(officeHome, '.agent-office'), tools]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(officeHome, '.agent-office', 'office.db'), 'the office data: never touched\n');
  writeFileSync(path.join(tools, 'package.json'), '{"type":"module"}\n');
  const npm = path.join(tools, 'npm-cli.js');
  writeFileSync(npm, FAKE_NPM);
  writeFileSync(path.join(tools, 'fake-csc.js'), FAKE_CSC);
  const csc = path.join(tools, 'csc.cmd');
  writeFileSync(csc, `@"${process.execPath}" "${path.join(tools, 'fake-csc.js')}" %*\r\n@exit /b %ERRORLEVEL%\r\n`);
  const gitconfig = path.join(root, 'gitconfig');
  writeFileSync(gitconfig, `[url "${pathToFileURL(upstream).href}"]\n\tinsteadOf = ${OFFICE_REPO_URL}\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' };
  const git = (args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=Install Test', '-c', 'user.email=install@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: upstream, env, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(['init', '--quiet', '-b', 'main']);
  const commit = (files: Record<string, string>, title: string) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(upstream, rel)), { recursive: true });
      writeFileSync(path.join(upstream, rel), text);
    }
    git(['add', '--all']);
    git(['commit', '--quiet', '--allow-empty', '-m', title]);
    return git(['rev-parse', 'HEAD']);
  };
  const sha = commit(baseFiles(), 'first release');
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    root, upstream, lad, icHome: path.join(lad, 'Icathos'), officeHome, npm, csc, port: await freePort(), env, sha, commit,
    npmCalls: () => lines(path.join(root, 'npm-calls.log')),
    cscCalls: () => lines(path.join(root, 'csc-calls.log')),
    electronCalls: () => lines(path.join(root, 'electron-calls.log')),
  };
}

/** Junctions first, one by one (never followed), then the throwaway folder. */
function dispose(root: string) {
  const walk = (d: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e);
      const s = lstatSync(p);
      if (s.isSymbolicLink()) unlinkSync(p);
      else if (s.isDirectory()) walk(p);
    }
  };
  walk(root);
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

const PATH_PARAMS = ['OfficeHome', 'Npm', 'Csc', 'LocalAppData', 'ProjectsDir'];

/** Run the real script against the fake world only: every path it gets must be inside the temp folder. */
function run(w: World, params: Record<string, string | number>, flags: string[] = [], input = '') {
  for (const k of PATH_PARAMS) {
    if (params[k] === undefined) continue;
    const p = path.resolve(w.root, String(params[k]));
    assert.ok(p.startsWith(path.resolve(w.root) + path.sep), `refusing to run the script with ${k} outside the test folder: ${p}`);
  }
  if (params.Node !== undefined) assert.equal(params.Node, process.execPath, 'only this test run\'s own Node');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT];
  for (const [k, v] of Object.entries(params)) args.push(`-${k}`, String(v));
  args.push(...flags);
  const r = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true, input, cwd: w.root, env: w.env, timeout: 300_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const install = (w: World, over: Record<string, string | number> = {}) => ({
  Sha: w.sha, OfficeHome: w.officeHome, Port: w.port, Node: process.execPath, Npm: w.npm, Csc: w.csc, LocalAppData: w.lad, ...over,
});
const update = (w: World, sha: string) => ({ Sha: sha, Node: process.execPath, Npm: w.npm, LocalAppData: w.lad });

/** Every file and link under a folder, with its hash or target: to show that nothing changed. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const f = path.join(d, e);
      const s = lstatSync(f);
      const rel = path.relative(dir, f);
      if (s.isSymbolicLink()) out[rel] = `link ${readlinkSync(f)}`;
      else if (s.isDirectory()) {
        out[rel] = 'dir';
        walk(f);
      } else out[rel] = createHash('sha256').update(readFileSync(f)).digest('hex');
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

const records = (w: World) => readRecords(path.join(w.icHome, 'updates.jsonl'));
const current = (w: World) => readCurrent(path.join(w.icHome, 'current.json'));

// ---------------------------------------------------------------------------------------------------------------

test('the script itself: owner-run, ASCII, no defaults to real folders, no process control, deletes nothing, nothing of Mission Control', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  assert.match(src, /OWNER-RUN ONLY/);
  assert.match(src, /Agents never run it/);
  assert.match(src, /SupportsShouldProcess = \$true/);
  assert.ok(/^[\x00-\x7F]*$/.test(src), 'ASCII only (Windows PowerShell 5.1 reads it without a BOM)');
  const code = src.replace(/<#[\s\S]*?#>/g, '').replace(/^\s*#.*$/gm, '');
  for (const banned of [
    /Start-Process/i, /Stop-Process/i, /Get-Process/i, /taskkill/i, /Invoke-Item/i, /Invoke-Expression/i, /\biex\b/i, /Get-CimInstance/i, /Get-WmiObject/i,
    /Restart-/i, /Remove-Item/i, /\brmdir\b/i, /\bdel\b/i, /-Recurse/i, /\.Delete\(/i, /Clear-Content/i, /Set-ItemProperty/i, /HKCU:|HKLM:/i,
    /Invoke-WebRequest/i, /Invoke-RestMethod/i, /DownloadString|DownloadFile|WebClient/i, /\.Run\(/, /npm install/i, /\bnpm i\b/i,
    /mission-control|native-launch/i, /\$env:LOCALAPPDATA/i, /\$env:(?!GIT_CEILING_DIRECTORIES)/i, /'[A-Za-z]:\\/, /icathos-trial|data-s4/i,
    /password|token|secret|AGENT_OFFICE_/i,
  ]) {
    assert.doesNotMatch(code, banned, `the script must not contain ${banned}`);
  }
  // npm runs exactly once in the code, as `ci`, from the -Npm and -Node the owner passed.
  assert.equal(code.match(/\$Npm, 'ci'/g)?.length, 1);
  // The release's release.ts is run inline; PowerShell 5.1 mangles double quotes in native arguments.
  const helper = /\$Helper = @'\r?\n([\s\S]*?)\r?\n'@/.exec(src);
  assert.ok(helper, 'the helper here-string');
  assert.doesNotMatch(helper[1], /"/, 'no double quotes in the inline helper');
  assert.doesNotMatch(helper[1], /\/\/|\/\*/, 'no comments in the inline helper (its lines are joined)');
});

test('every path is a mandatory parameter in each mode, and there are no other defaults', opts, () => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Command -Name '${SCRIPT.replace(/'/g, "''")}').ParameterSets | ForEach-Object { [pscustomobject]@{ n = $_.Name; m = @($_.Parameters | Where-Object IsMandatory | ForEach-Object Name) } } | ConvertTo-Json -Compress`,
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const sets = Object.fromEntries((JSON.parse(r.stdout) as { n: string; m: string[] }[]).map((s) => [s.n, [...s.m].sort()]));
  assert.deepEqual(sets.Install, ['Csc', 'LocalAppData', 'Node', 'Npm', 'OfficeHome', 'Port', 'Sha']);
  assert.deepEqual(sets.Update, ['LocalAppData', 'Node', 'Npm', 'Sha', 'Update']);
  assert.deepEqual(sets.Rollback, ['LocalAppData', 'Rollback']);
  assert.deepEqual(sets.Refresh, ['Csc', 'LocalAppData', 'RefreshLauncher']);
});

test('-WhatIf: read-only checks and the plan, main\'s tip read without fetching; nothing changes', opts, async (t) => {
  const w = await world(t);
  const before = snapshot(w.root);
  const r = run(w, install(w), ['-WhatIf']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /The plan:/);
  assert.ok(r.out.includes(`main's tip is ${w.sha}, as given.`), r.out);
  assert.match(r.out, /WhatIf: nothing was changed\./);
  assert.deepEqual(snapshot(w.root), before);

  const wrong = run(w, install(w, { Sha: 'a'.repeat(40) }), ['-WhatIf']);
  assert.equal(wrong.code, 1, wrong.out);
  assert.ok(wrong.out.includes(`STOPPED: main's tip is ${w.sha}, not ${'a'.repeat(40)}.`), wrong.out);
  assert.deepEqual(snapshot(w.root), before);
});

test('first install: release checked out, packages in the store and linked, built, launcher and launcher.json, current.json last', opts, async (t) => {
  const w = await world(t);
  const office = snapshot(w.officeHome);
  const r = run(w, install(w));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Done\./);

  const cur = current(w);
  assert.equal(cur?.sha, w.sha);
  assert.equal(cur?.previous, null);

  // The release is a checkout of exactly -Sha.
  const rel = path.join(w.icHome, 'releases', w.sha);
  assert.ok(existsSync(path.join(rel, 'icathos', 'launcher', 'release.ts')));

  // npm ci ran twice, in the release (root, then icathos), as `ci` only.
  const calls = w.npmCalls();
  assert.deepEqual(calls.map((c) => path.relative(rel, c.cwd)), ['', 'icathos']);
  for (const c of calls) assert.deepEqual(c.args, ['ci', '--no-audit', '--no-fund', '--include=dev']);

  // The store is named by the real packageKey, holds the packages, and the release links to it.
  const key = await packageKey({ env: { ...process.env, GIT_CONFIG_GLOBAL: String(w.env.GIT_CONFIG_GLOBAL), GIT_CONFIG_NOSYSTEM: '1' } as Record<string, string> }, path.join(w.icHome, 'cache', 'agent-office.git'), w.sha);
  assert.equal(typeof key, 'string');
  const store = path.join(w.icHome, 'modules', key as string);
  assert.ok(lstatSync(path.join(store, 'node_modules', 'tsx')).isDirectory());
  assert.ok(lstatSync(path.join(store, 'icathos', 'node_modules', 'electron')).isDirectory());
  assert.ok(lstatSync(path.join(rel, 'node_modules', 'tsx')).isSymbolicLink(), 'the release links its packages');
  assert.ok(lstatSync(path.join(rel, 'icathos', 'node_modules', 'electron')).isSymbolicLink());
  assert.ok(!lstatSync(path.join(rel, 'node_modules')).isSymbolicLink(), 'the folder itself is the release\'s own');

  // Electron's program: fetched once by the package's own install.js, in the release right after npm ci, before
  // the packages were stored; the release reaches it through its link (what the launcher starts).
  const releaseElectron = path.join(rel, 'icathos', 'node_modules', 'electron');
  assert.deepEqual(w.electronCalls(), [{ cwd: releaseElectron, dir: releaseElectron }]);
  for (const f of ['dist/electron.exe', 'path.txt']) {
    assert.ok(existsSync(path.join(store, 'icathos', 'node_modules', 'electron', f)), `the store has ${f}`);
    assert.ok(existsSync(path.join(releaseElectron, f)), `the release reaches ${f}`);
  }

  // The launcher: the built .js files only, Icathos.exe compiled from the release's stub source as a GUI program.
  const ld = path.join(w.icHome, 'launcher');
  assert.deepEqual(readdirSync(ld).sort(), ['Icathos.exe', 'launcher.json', 'main.js', 'stub.js']);
  const csc = w.cscCalls();
  assert.equal(csc.length, 1);
  assert.deepEqual(csc[0], cscArgs(path.join(ld, 'Icathos.new.exe'), rel), 'with /win32icon: the release\'s own icathos.ico');
  assert.doesNotMatch(r.out, /WARNING/);
  assert.match(readFileSync(path.join(ld, 'Icathos.exe'), 'utf8'), /^MZ stand-in exe/);

  // launcher.json is exactly what the launcher's own parser accepts: paths and a port.
  const cfg = parseLauncherConfig(readFileSync(path.join(ld, 'launcher.json'), 'utf8'));
  assert.ok(cfg.ok, JSON.stringify(cfg));
  assert.deepEqual(cfg.config, { officeHome: w.officeHome, port: w.port, node: process.execPath, projectsDir: null });

  // The record: SHAs and step names; the office home is untouched.
  const lines = readFileSync(path.join(w.icHome, 'updates.jsonl'), 'utf8').split('\n').filter(Boolean);
  for (const l of lines) assert.doesNotThrow(() => JSON.parse(l), `every record line is JSON: ${l}`);
  const steps = records(w).map((x) => `${x.step}:${x.result}`);
  assert.equal(steps.length, lines.length);
  assert.deepEqual(steps, ['stage:ok', 'install-packages:ok', 'build-and-test:ok', 'install:ok']);
  assert.deepEqual(snapshot(w.officeHome), office, 'the office home is never changed');

  // Installed: a second first install refuses, and changes nothing.
  const before = snapshot(w.root);
  const again = run(w, install(w));
  assert.equal(again.code, 1, again.out);
  assert.match(again.out, /installed already .* Use -Update or -Rollback/);
  assert.deepEqual(snapshot(w.root), before);
});

test('first install with -ProjectsDir writes it to launcher.json', opts, async (t) => {
  const w = await world(t);
  const projects = path.join(w.root, 'projects');
  mkdirSync(projects);
  const r = run(w, install(w, { ProjectsDir: projects }));
  assert.equal(r.code, 0, r.out);
  const cfg = parseLauncherConfig(readFileSync(path.join(w.icHome, 'launcher', 'launcher.json'), 'utf8'));
  assert.ok(cfg.ok);
  assert.equal(cfg.config.projectsDir, projects);
});

test('refusals before anything changes: bad SHA, relative or missing paths, not an office home, bad port, wrong programs', opts, async (t) => {
  const w = await world(t);
  const notNode = path.join(w.root, 'tools', 'package.json');
  const cases: [string, Record<string, string | number>, RegExp][] = [
    ['a short SHA', { Sha: w.sha.slice(0, 7) }, /-Sha must be the full 40-character/],
    ['an uppercase SHA', { Sha: w.sha.toUpperCase() }, /-Sha must be the full 40-character/],
    ['a relative LocalAppData', { LocalAppData: 'LocalAppData' }, /-LocalAppData 'LocalAppData' is not a full path/],
    ['a missing LocalAppData', { LocalAppData: path.join(w.root, 'nope') }, /The folder -LocalAppData .* was not found/],
    ['a relative office home', { OfficeHome: 'data-s4' }, /-OfficeHome 'data-s4' is not a full path/],
    ['an office home without .agent-office', { OfficeHome: path.join(w.root, 'tools') }, /The office data folder .*\.agent-office was not found/],
    ['port 4600', { Port: 4600 }, /-Port can't be 4600/],
    ['port 80', { Port: 80 }, /-Port must be a whole number from 1024 to 65535/],
    ['npm that is not npm-cli.js', { Npm: notNode }, /-Npm must be npm's npm-cli\.js/],
    ['a missing csc', { Csc: path.join(w.root, 'tools', 'csc.exe') }, /The C# compiler \(-Csc\) .* was not found/],
    ['the Icathos folder inside the office home', { LocalAppData: w.officeHome }, /must not be inside each other/],
    ['a missing projects folder', { ProjectsDir: path.join(w.root, 'nope') }, /The projects folder .* was not found/],
  ];
  for (const [why, over, expect] of cases) {
    const before = snapshot(w.root);
    const r = run(w, install(w, over));
    assert.equal(r.code, 1, `${why}: ${r.out}`);
    assert.match(r.out, expect, why);
    assert.match(r.out, /Nothing was changed\./, why);
    assert.deepEqual(snapshot(w.root), before, `${why}: nothing changed`);
  }
});

test('main moved past -Sha: it stops after the fetch; nothing is checked out and nothing counts as installed', opts, async (t) => {
  const w = await world(t);
  const tip = w.commit({ 'src/app.txt': 'two\n' }, 'main moved');
  const r = run(w, install(w));
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`STOPPED: main's tip is ${tip}, not ${w.sha}.`), r.out);
  assert.equal(existsSync(path.join(w.icHome, 'releases')), false);
  assert.equal(existsSync(path.join(w.icHome, 'current.json')), false);
  assert.equal(w.npmCalls().length, 0);
});

test('a failed build or test: recorded, no launcher, no current.json; the next main installs', opts, async (t) => {
  const w = await world(t);
  const bad = w.commit({ 'icathos/tests/shell/ok.test.ts': TEST_BAD }, 'a broken test');
  const r = run(w, install(w, { Sha: bad }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the release's step icathos:test failed/);
  assert.match(r.out, /current\.json was not changed/);
  assert.equal(existsSync(path.join(w.icHome, 'current.json')), false);
  assert.equal(existsSync(path.join(w.icHome, 'launcher')), false);
  assert.ok(records(w).some((x) => x.step === 'icathos:test' && x.result === 'failed' && x.to === bad));

  const fixed = w.commit({ 'icathos/tests/shell/ok.test.ts': TEST_OK }, 'fixed');
  const again = run(w, install(w, { Sha: fixed }));
  assert.equal(again.code, 0, again.out);
  assert.equal(current(w)?.sha, fixed);
  assert.equal(w.npmCalls().length, 2, 'the store from the failed run is reused: same lockfiles, no second npm ci');
});

test('failing npm ci and failing csc stop with clear messages and no current.json', opts, async (t) => {
  const w = await world(t);
  writeFileSync(path.join(w.root, 'npm-fail'), '');
  const r = run(w, install(w));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /STOPPED: npm ci in .* failed \(exit 3\)/);
  assert.equal(existsSync(path.join(w.icHome, 'current.json')), false);
  unlinkSync(path.join(w.root, 'npm-fail'));

  writeFileSync(path.join(w.root, 'csc-fail'), '');
  const c = run(w, install(w));
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /the C# compiler could not build Icathos\.exe: error CS0000/);
  assert.equal(existsSync(path.join(w.icHome, 'current.json')), false);
  unlinkSync(path.join(w.root, 'csc-fail'));

  const ok = run(w, install(w));
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /reusing the clean checkout/);
});

test('a release folder that is not a clean checkout is kept and refused', opts, async (t) => {
  const w = await world(t);
  mkdirSync(path.join(w.icHome, 'releases', w.sha), { recursive: true });
  writeFileSync(path.join(w.icHome, 'releases', w.sha, 'something.txt'), 'yours');
  const r = run(w, install(w));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /exists and isn't a clean checkout .* kept for you to look at/);
  assert.equal(readFileSync(path.join(w.icHome, 'releases', w.sha, 'something.txt'), 'utf8'), 'yours');
});

test('-Update: same packages reuse the store; changed packages get a new store; current.json switches; the launcher is left alone', opts, async (t) => {
  const w = await world(t);
  assert.equal(run(w, install(w)).code, 0);
  const launcher = snapshot(path.join(w.icHome, 'launcher'));

  // Before anything: the same SHA, and a SHA that isn't main's tip.
  assert.match(run(w, update(w, w.sha), ['-Update', '-IcathosClosed']).out, /is the current release already/);
  const two = w.commit({ 'src/app.txt': 'two\n' }, 'two');

  const what = snapshot(w.root);
  const wi = run(w, update(w, two), ['-Update', '-WhatIf']);
  assert.equal(wi.code, 0, wi.out);
  assert.match(wi.out, /switch .*previous: /);
  assert.deepEqual(snapshot(w.root), what, '-WhatIf changes nothing');

  const r = run(w, update(w, two), ['-Update', '-IcathosClosed']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /the store already has this set/);
  assert.deepEqual(current(w) && { sha: current(w)!.sha, previous: current(w)!.previous }, { sha: two, previous: w.sha });
  assert.equal(w.npmCalls().length, 2, 'no npm ci for an unchanged package set');
  assert.equal(w.electronCalls().length, 1, "the store already has Electron's program: nothing is downloaded again");
  assert.ok(lstatSync(path.join(w.icHome, 'releases', two, 'node_modules', 'tsx')).isSymbolicLink());
  assert.deepEqual(snapshot(path.join(w.icHome, 'launcher')), launcher, 'the launcher folder is not changed by -Update');
  assert.ok(records(w).some((x) => x.step === 'switch' && x.result === 'ok' && x.from === w.sha && x.to === two));

  // A changed lockfile: npm ci again, into a new store folder.
  const three = w.commit({ 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/vite': { version: '8.1.0' } } }) }, 'packages changed');
  const p = run(w, update(w, three), ['-Update', '-IcathosClosed']);
  assert.equal(p.code, 0, p.out);
  assert.equal(w.npmCalls().length, 4);
  assert.equal(readdirSync(path.join(w.icHome, 'modules')).length, 2);
  assert.equal(current(w)?.sha, three);
  assert.equal(current(w)?.previous, two);
});

// ── Electron's program (the one click opening nothing, fuzyb/ai-operations-hq#26 7557133832) ──────────────────

/** The store folder of the world's first release. */
async function storeOf(w: World, sha: string): Promise<string> {
  const key = await packageKey({ env: { ...process.env, GIT_CONFIG_GLOBAL: String(w.env.GIT_CONFIG_GLOBAL), GIT_CONFIG_NOSYSTEM: '1' } as Record<string, string> }, path.join(w.icHome, 'cache', 'agent-office.git'), sha);
  assert.equal(typeof key, 'string');
  return path.join(w.icHome, 'modules', key as string);
}

test("repair: a store made without Electron's program (the owner's install) gets it on the next -Update, in the store, before linking", opts, async (t) => {
  const w = await world(t);
  assert.equal(run(w, install(w)).code, 0);
  const storedElectron = path.join(await storeOf(w, w.sha), 'icathos', 'node_modules', 'electron');
  // As the owner's PC is: the package, its install.js, no program.
  rmSync(path.join(storedElectron, 'dist'), { recursive: true, force: true });
  unlinkSync(path.join(storedElectron, 'path.txt'));
  const office = snapshot(w.officeHome);
  const launcher = snapshot(path.join(w.icHome, 'launcher'));

  const two = w.commit({ 'src/app.txt': 'two\n' }, 'two');
  const r = run(w, update(w, two), ['-Update', '-IcathosClosed']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /the store already has this set/);
  assert.match(r.out, /electron: fetching its program with its own install\.js \(the store has this set but not its program\)/);
  assert.deepEqual(w.electronCalls().slice(1), [{ cwd: storedElectron, dir: storedElectron }], 'fetched once more, in the store itself');
  assert.equal(w.npmCalls().length, 2, 'no npm ci: only the program was missing');
  for (const f of ['dist/electron.exe', 'path.txt']) {
    assert.ok(existsSync(path.join(storedElectron, f)), `the store has ${f} again`);
    assert.ok(existsSync(path.join(w.icHome, 'releases', two, 'icathos', 'node_modules', 'electron', f)), `the new release reaches ${f}`);
    assert.ok(existsSync(path.join(w.icHome, 'releases', w.sha, 'icathos', 'node_modules', 'electron', f)), `so does the first one (shared store), for a rollback`);
  }
  assert.ok(records(w).some((x) => x.step === 'electron-repair' && x.result === 'ok' && x.to === two));
  assert.deepEqual(current(w) && { sha: current(w)!.sha, previous: current(w)!.previous }, { sha: two, previous: w.sha }, 'current.json switched, with the rollback kept');
  assert.deepEqual(snapshot(w.officeHome), office, 'the office home is never changed');
  assert.deepEqual(snapshot(path.join(w.icHome, 'launcher')), launcher, 'the launcher folder is not changed by -Update');
});

test("Electron's install.js failing, or leaving no program: stopped and recorded, nothing stored, no current.json; a later run installs", opts, async (t) => {
  for (const [flag, exit] of [['electron-fail', 4], ['electron-noop', 0]] as const) {
    const w = await world(t);
    writeFileSync(path.join(w.root, flag), '');
    const r = run(w, install(w));
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(`STOPPED: Electron's own install.js (exit ${exit}) did not leave dist\\electron.exe and path.txt in`), r.out);
    assert.match(r.out, /current\.json was not changed/);
    assert.equal(existsSync(path.join(w.icHome, 'current.json')), false);
    assert.equal(existsSync(path.join(w.icHome, 'modules')), false, 'nothing was stored without its program');
    assert.ok(records(w).some((x) => x.step === 'install-electron' && x.result === 'failed' && x.to === w.sha && x.exit === exit));
    unlinkSync(path.join(w.root, flag));
    const again = run(w, install(w));
    assert.equal(again.code, 0, again.out);
    assert.equal(current(w)?.sha, w.sha);
  }
});

test("-WhatIf names the Electron step in the plan, and still changes nothing", opts, async (t) => {
  const w = await world(t);
  const before = snapshot(w.root);
  const r = run(w, install(w), ['-WhatIf']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /electron {2}its program fetched with its own install\.js .* only if dist\\electron\.exe or path\.txt is missing/);
  assert.deepEqual(snapshot(w.root), before);
  assert.deepEqual(w.electronCalls(), []);
});

test('-Update and -Rollback refuse while the office port answers, or when not confirmed closed', opts, async (t) => {
  const w = await world(t);
  assert.equal(run(w, install(w)).code, 0);
  const one = w.commit({ 'src/app.txt': 'one\n' }, 'one');
  assert.equal(run(w, update(w, one), ['-Update', '-IcathosClosed']).code, 0, 'so -Rollback has a previous release');
  const two = w.commit({ 'src/app.txt': 'two\n' }, 'two');

  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(w.port, '127.0.0.1', () => resolve()));
  try {
    const before = snapshot(w.root);
    for (const [params, flag] of [[update(w, two), '-Update'], [{ LocalAppData: w.lad }, '-Rollback']] as const) {
      const r = run(w, params, [flag, '-IcathosClosed']);
      assert.equal(r.code, 1, r.out);
      assert.ok(r.out.includes(`something is listening on port ${w.port}`), r.out);
    }
    assert.deepEqual(snapshot(w.root), before);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const before = snapshot(w.root);
  const r = run(w, update(w, two), ['-Update'], 'yes\n');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not confirmed closed/);
  assert.deepEqual(snapshot(w.root), before);
});

test('-Rollback: back to the previous release, recorded as rolled back, then nothing more to go back to', opts, async (t) => {
  const w = await world(t);
  assert.match(run(w, { LocalAppData: w.lad }, ['-Rollback', '-IcathosClosed']).out, /nothing is installed yet/);
  assert.match(run(w, update(w, w.sha), ['-Update', '-IcathosClosed']).out, /nothing is installed yet/);
  assert.equal(run(w, install(w)).code, 0);
  assert.match(run(w, { LocalAppData: w.lad }, ['-Rollback', '-IcathosClosed']).out, /there is no previous release/);
  const two = w.commit({ 'src/app.txt': 'two\n' }, 'two');
  assert.equal(run(w, update(w, two), ['-Update', '-IcathosClosed']).code, 0);

  const before = snapshot(w.root);
  const wi = run(w, { LocalAppData: w.lad }, ['-Rollback', '-WhatIf']);
  assert.equal(wi.code, 0, wi.out);
  assert.deepEqual(snapshot(w.root), before, '-WhatIf changes nothing');

  const r = run(w, { LocalAppData: w.lad }, ['-Rollback'], 'CLOSED\n');
  assert.equal(r.code, 0, r.out);
  assert.equal(current(w)?.sha, w.sha);
  assert.equal(current(w)?.previous, null);
  assert.ok(rolledBackShas(records(w)).has(two), 'the release left is not offered again until main moves');
  assert.ok(existsSync(path.join(w.icHome, 'releases', two)), 'nothing is deleted');

  // Installing the rolled-back SHA again by hand is refused, as the office's updates refuse it.
  const again = run(w, update(w, two), ['-Update', '-IcathosClosed']);
  assert.equal(again.code, 1, again.out);
  assert.match(again.out, /was rolled back before/);
});

// ── -RefreshLauncher: how a launcher change reaches an installed PC ────────────────────────────────────────────

const refresh = (w: World) => ({ Csc: w.csc, LocalAppData: w.lad });
const NEW_MAIN = '// the launcher main of a later release\n';
const NEW_STUB = '// the launcher stub source of a later release\n';

/** Installed, then updated to a release whose launcher changed: what -RefreshLauncher exists for. */
async function updatedWorld(t: { after(fn: () => void): void }) {
  const w = await world(t);
  assert.equal(run(w, install(w)).code, 0);
  const two = w.commit({ 'icathos/dist/launcher/main.js': NEW_MAIN, 'icathos/launcher/owner/IcathosLauncher.cs': NEW_STUB }, 'a launcher change');
  assert.equal(run(w, update(w, two), ['-Update', '-IcathosClosed']).code, 0);
  return { w, two };
}

/** What -RefreshLauncher must never write: the office binding, the release choice, the releases, the store, the office. */
function kept(w: World) {
  return {
    launcherJson: readFileSync(path.join(w.icHome, 'launcher', 'launcher.json'), 'utf8'),
    current: readFileSync(path.join(w.icHome, 'current.json'), 'utf8'),
    releases: snapshot(path.join(w.icHome, 'releases')),
    modules: snapshot(path.join(w.icHome, 'modules')),
    office: snapshot(w.officeHome),
  };
}

test("-RefreshLauncher: the current release's launcher files and a fresh Icathos.exe; launcher.json, current.json, releases and store untouched", opts, async (t) => {
  const { w, two } = await updatedWorld(t);
  const ld = path.join(w.icHome, 'launcher');
  assert.notEqual(readFileSync(path.join(ld, 'main.js'), 'utf8'), NEW_MAIN, '-Update left the old launcher in place');
  const before = kept(w);
  const cscBefore = w.cscCalls().length;

  const r = run(w, refresh(w), ['-RefreshLauncher', '-IcathosClosed']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Done\./);
  assert.equal(readFileSync(path.join(ld, 'main.js'), 'utf8'), NEW_MAIN, 'the launcher is the current release\'s');
  const rel = path.join(w.icHome, 'releases', two);
  const csc = w.cscCalls();
  assert.equal(csc.length, cscBefore + 1);
  assert.deepEqual(csc.at(-1), cscArgs(path.join(ld, 'Icathos.new.exe'), rel), 'the current release\'s icon, not the first one\'s');
  assert.match(readFileSync(path.join(ld, 'Icathos.exe'), 'utf8'), new RegExp(`MZ stand-in exe from ${path.join(rel, 'icathos', 'launcher', 'owner', 'IcathosLauncher.cs').replace(/[\\.]/g, (c) => `\\${c}`)}`));
  assert.deepEqual(readdirSync(ld).sort(), ['Icathos.exe', 'launcher.json', 'main.js', 'stub.js'], 'no Icathos.new.exe left, no other file');
  assert.deepEqual(kept(w), before, 'launcher.json (the data-s4 binding), current.json (the rollback), the releases, the store and the office: all as they were');
  assert.ok(records(w).some((x) => x.step === 'refresh-launcher' && x.result === 'ok' && x.from === two && x.to === two));
  assert.equal(w.npmCalls().length, 2, 'no npm');
});

test('-RefreshLauncher refuses, changing nothing: not installed, the office port answering, not confirmed closed, no built launcher, a missing csc', opts, async (t) => {
  const bare = await world(t);
  const nothing = run(bare, refresh(bare), ['-RefreshLauncher', '-IcathosClosed']);
  assert.equal(nothing.code, 1, nothing.out);
  assert.match(nothing.out, /nothing is installed yet \(no current\.json\)/);

  const { w } = await updatedWorld(t);
  const all = () => snapshot(w.icHome);
  let before = all();

  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(w.port, '127.0.0.1', () => resolve()));
  try {
    const open = run(w, refresh(w), ['-RefreshLauncher', '-IcathosClosed']);
    assert.equal(open.code, 1, open.out);
    assert.ok(open.out.includes(`something is listening on port ${w.port}`), open.out);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.deepEqual(all(), before);

  const unconfirmed = run(w, refresh(w), ['-RefreshLauncher'], 'yes\n');
  assert.equal(unconfirmed.code, 1, unconfirmed.out);
  assert.match(unconfirmed.out, /not confirmed closed/);
  assert.deepEqual(all(), before);

  const noCsc = run(w, { ...refresh(w), Csc: path.join(w.root, 'tools', 'csc.exe') }, ['-RefreshLauncher', '-IcathosClosed']);
  assert.equal(noCsc.code, 1, noCsc.out);
  assert.match(noCsc.out, /The C# compiler \(-Csc\) .* was not found/);
  assert.deepEqual(all(), before);

  const wi = run(w, refresh(w), ['-RefreshLauncher', '-WhatIf']);
  assert.equal(wi.code, 0, wi.out);
  assert.match(wi.out, /kept .*launcher\.json.*current\.json, the releases and the store: not written/);
  assert.match(wi.out, /WhatIf: nothing was changed\./);
  assert.deepEqual(all(), before);

  const cur = current(w)!;
  const built = path.join(w.icHome, 'releases', cur.sha, 'icathos', 'dist', 'launcher', 'main.js');
  const text = readFileSync(built);
  unlinkSync(built);
  before = all();
  const unbuilt = run(w, refresh(w), ['-RefreshLauncher', '-IcathosClosed']);
  assert.equal(unbuilt.code, 1, unbuilt.out);
  assert.match(unbuilt.out, /The current release's built launcher .* was not found/);
  assert.deepEqual(all(), before);
  writeFileSync(built, text);
});

test('-RefreshLauncher with a failing compiler: stopped and recorded, and the launcher folder is exactly as it was', opts, async (t) => {
  const { w } = await updatedWorld(t);
  const ld = path.join(w.icHome, 'launcher');
  const before = snapshot(ld);
  writeFileSync(path.join(w.root, 'csc-fail'), '');
  const r = run(w, refresh(w), ['-RefreshLauncher', '-IcathosClosed']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the C# compiler could not build Icathos\.exe: error CS0000/);
  assert.deepEqual(snapshot(ld), before, 'compiled first: nothing copied, nothing swapped');
  assert.ok(records(w).some((x) => x.step === 'compile-launcher' && x.result === 'failed'));
});

// ── The Icathos icon Icathos.exe carries ────────────────────────────────────────────────────────────────────────

test('the brand icathos.ico csc embeds is a real icon with the standard sizes (16, 32, 48 and 256)', () => {
  const ico = readFileSync(path.join(LAUNCHER, '..', '..', ...ICON_REL.split('/')));
  assert.equal(ico.readUInt16LE(0), 0, 'reserved');
  assert.equal(ico.readUInt16LE(2), 1, 'an icon (type 1), not a cursor');
  const count = ico.readUInt16LE(4);
  const sizes = Array.from({ length: count }, (_, i) => ico[6 + 16 * i] || 256);
  for (const s of [16, 32, 48, 256]) assert.ok(sizes.includes(s), `holds ${s}x${s} (has ${sizes.join(', ')})`);
  for (let i = 0; i < count; i++) {
    const size = ico.readUInt32LE(6 + 16 * i + 8);
    const offset = ico.readUInt32LE(6 + 16 * i + 12);
    assert.ok(size > 0 && offset + size <= ico.length, `image ${i} lies inside the file`);
  }
});

test('a release without the icon: Icathos.exe is still built, without /win32icon:, and a warning says so', opts, async (t) => {
  const { w, two } = await updatedWorld(t);
  const ld = path.join(w.icHome, 'launcher');
  const rel = path.join(w.icHome, 'releases', two);
  unlinkSync(path.join(rel, ...ICON_REL.split('/')));
  const before = kept(w);
  const r = run(w, refresh(w), ['-RefreshLauncher', '-IcathosClosed']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /WARNING: the Icathos icon .*icathos\.ico was not found, so Icathos\.exe is built without it/);
  assert.match(r.out, /Done\./);
  assert.deepEqual(w.cscCalls().at(-1), cscArgs(path.join(ld, 'Icathos.new.exe'), rel, false));
  assert.equal(readFileSync(path.join(ld, 'main.js'), 'utf8'), NEW_MAIN, 'the launcher is still refreshed');
  assert.deepEqual(readdirSync(ld).sort(), ['Icathos.exe', 'launcher.json', 'main.js', 'stub.js']);
  assert.match(readFileSync(path.join(ld, 'Icathos.exe'), 'utf8'), /^MZ stand-in exe from .*IcathosLauncher\.cs$/);
  const after = kept(w);
  for (const k of ['launcherJson', 'current', 'modules', 'office'] as const) assert.deepEqual(after[k], before[k], `${k}: as it was`);
});
