// The Electron shell's security: a sandboxed, isolated renderer; serving only the bundle; one validated IPC;
// the backend on the host's Node, never in Electron; no native modules in the shell.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { planBackend } from '../../shell/backend.js';
import { COMMAND_KINDS, MAX_TEXT, NOT_AVAILABLE, handleCommand, parseCommand } from '../../shell/ipc.js';
import { contentType, resolveAppFile } from '../../shell/protocol.js';
import { APP_ENTRY, CSP, SCHEME_PRIVILEGES, isAppUrl, webPreferences } from '../../shell/security.js';

const shellDir = path.resolve(import.meta.dirname, '../../shell');
const root = path.resolve('/srv/icathos/dist/renderer');

test('the renderer is sandboxed and isolated, with Node off everywhere and no webviews', () => {
  const w = webPreferences('/x/preload.cjs');
  assert.equal(w.sandbox, true);
  assert.equal(w.contextIsolation, true);
  assert.equal(w.nodeIntegration, false);
  assert.equal(w.nodeIntegrationInWorker, false);
  assert.equal(w.nodeIntegrationInSubFrames, false);
  assert.equal(w.webSecurity, true);
  assert.equal(w.allowRunningInsecureContent, false);
  assert.equal(w.webviewTag, false);
  assert.equal(w.preload, '/x/preload.cjs');
});

test('the CSP allows only the app itself: no eval, no remote scripts, no plugins, no framing', () => {
  assert.match(CSP, /default-src 'self'/);
  assert.match(CSP, /script-src 'self'(;|$)/);
  assert.doesNotMatch(CSP, /unsafe-eval|https?:|\*/);
  assert.match(CSP, /object-src 'none'/);
  assert.match(CSP, /frame-ancestors 'none'/);
  assert.deepEqual(SCHEME_PRIVILEGES, { standard: true, secure: true, supportFetchAPI: true, stream: true });
});

test('only the app origin counts as the app', () => {
  assert.equal(isAppUrl(APP_ENTRY), true);
  assert.equal(isAppUrl('icathos://app/assets/x.js'), true);
  for (const bad of ['https://example.com', 'file:///C:/x/index.html', 'icathos://evil/index.html', 'icathos://user:pw@app/', 'devtools://devtools', '', null, undefined, 'not a url']) {
    assert.equal(isAppUrl(bad), false, String(bad));
  }
});

test('the protocol serves files inside the bundle and nothing outside it', () => {
  assert.equal(resolveAppFile(root, 'icathos://app/'), path.join(root, 'index.html'));
  assert.equal(resolveAppFile(root, 'icathos://app/index.html'), path.join(root, 'index.html'));
  assert.equal(resolveAppFile(root, 'icathos://app/assets/index-1.js'), path.join(root, 'assets', 'index-1.js'));
  assert.equal(resolveAppFile(root, 'icathos://app/assets/index-1.js?v=2#x'), path.join(root, 'assets', 'index-1.js'));
  // the URL parser already folds plain and %2e dot segments, so these stay inside the bundle
  for (const u of ['icathos://app/../../secret.js', 'icathos://app/%2e%2e/%2e%2e/secret.js']) {
    const r = resolveAppFile(root, u);
    assert.ok(r === null || r.startsWith(root + path.sep), u);
  }
  const escapes = [
    'icathos://app/assets/%2e%2e%2f%2e%2e%2fsecret.js',
    'icathos://app/..%5c..%5csecret.js',
    'icathos://app/%5c%5cserver%5cshare%5cx.js',
    'icathos://app/C:/Windows/win.ini',
    'icathos://app/c%3a/Windows/x.js',
    'icathos://app/x.js%00.png',
    'icathos://app/%E0%A4%A',
    'icathos://other/index.html',
    'file:///etc/passwd',
    'icathos://app/package.json.exe',
    'icathos://app/notes.txt',
  ];
  for (const u of escapes) assert.equal(resolveAppFile(root, u), null, u);
});

test('served files get a real content type; unknown types are not served', () => {
  assert.match(contentType('a.js')!, /javascript/);
  assert.match(contentType('a.css')!, /text\/css/);
  assert.match(contentType('a.html')!, /text\/html/);
  assert.equal(contentType('a.exe'), null);
});

test('IPC accepts exactly the four unit commands, with nothing extra', () => {
  assert.deepEqual([...COMMAND_KINDS], ['talk', 'assign', 'pause', 'send-home']);
  assert.deepEqual(parseCommand({ kind: 'pause', unitId: 'b2' }), { ok: true, value: { kind: 'pause', unitId: 'b2' } });
  assert.deepEqual(parseCommand({ kind: 'send-home', unitId: 'w-1.x' }), { ok: true, value: { kind: 'send-home', unitId: 'w-1.x' } });
  assert.equal(parseCommand({ kind: 'talk', unitId: 'b2', text: 'hello' }).ok, true);
  assert.equal(parseCommand({ kind: 'assign', unitId: 'b2', taskId: 't12' }).ok, true);
  const bad: unknown[] = [
    null,
    'pause',
    [],
    { kind: 'exec', unitId: 'b2' },
    { kind: 'pause' },
    { kind: 'pause', unitId: '../b2' },
    { kind: 'pause', unitId: 'b2', cmd: 'rm -rf /' },
    { kind: 'talk', unitId: 'b2', text: '' },
    { kind: 'talk', unitId: 'b2', text: 'x'.repeat(MAX_TEXT + 1) },
    { kind: 'talk', unitId: 'b2', text: 5 },
    { kind: 'assign', unitId: 'b2', taskId: 'a b' },
    Object.assign(Object.create({ inherited: 1 }), { kind: 'pause', unitId: 'b2' }),
  ];
  for (const b of bad) assert.equal(parseCommand(b).ok, false, JSON.stringify(b));
});

test('IPC trusts only the app window, and says plainly when commands are not available yet', async () => {
  assert.deepEqual(await handleCommand('https://example.com', { kind: 'pause', unitId: 'b2' }), { ok: false, reason: 'Refused: not from the Icathos window.' });
  assert.deepEqual(await handleCommand(APP_ENTRY, { kind: 'nope' }), { ok: false, reason: 'Refused: unknown command.' });
  assert.deepEqual(await handleCommand(APP_ENTRY, { kind: 'pause', unitId: 'b2' }), { ok: false, reason: NOT_AVAILABLE });
  let got: unknown;
  assert.deepEqual(
    await handleCommand(APP_ENTRY, { kind: 'pause', unitId: 'b2' }, async (c) => {
      got = c;
      return { ok: true };
    }),
    { ok: true },
  );
  assert.deepEqual(got, { kind: 'pause', unitId: 'b2' });
  assert.deepEqual(await handleCommand(APP_ENTRY, { kind: 'pause', unitId: 'b2' }, async () => Promise.reject(new Error('down'))), { ok: false, reason: "The backend didn't answer." });
});

test("the backend runs on the host's Node, never on Electron's executable, never as ELECTRON_RUN_AS_NODE", () => {
  const electron = path.resolve('/apps/icathos/node_modules/electron/dist/electron.exe');
  const app = path.resolve('/apps/icathos');
  assert.equal(planBackend({}, electron, app).start, false, 'nothing starts until the Backend desk names an entry');
  const p = planBackend({ ICATHOS_BACKEND_ENTRY: 'server/main.ts', ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ASAR: '1', PATH: '/bin' }, electron, app);
  assert.ok(p.start);
  if (!p.start) return;
  assert.equal(p.launch.command, 'node');
  assert.deepEqual(p.launch.args, ['--import', 'tsx', path.join(app, 'server', 'main.ts')]);
  assert.equal(p.launch.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(p.launch.env.ELECTRON_NO_ASAR, undefined);
  assert.equal(p.launch.env.PATH, '/bin');
  const js = planBackend({ ICATHOS_BACKEND_ENTRY: 'server/main.js', ICATHOS_NODE: '/opt/node/bin/node' }, electron, app);
  assert.ok(js.start && js.launch.command === '/opt/node/bin/node' && js.launch.args.length === 1);
  assert.equal(planBackend({ ICATHOS_BACKEND_ENTRY: 'x.js', ICATHOS_NODE: electron }, electron, app).start, false);
  assert.equal(planBackend({ ICATHOS_BACKEND_ENTRY: 'x.js', ICATHOS_NODE: 'electron' }, electron, app).start, false);
});

test('the shell loads no host-native module: it imports only electron, node: built-ins and its own files', () => {
  const files = readdirSync(shellDir).filter((f) => /\.(c|m)?ts$/.test(f));
  assert.ok(files.includes('main.ts') && files.includes('preload.cts'));
  for (const f of files) {
    const src = readFileSync(path.join(shellDir, f), 'utf8');
    const specs = [...src.matchAll(/(?:from\s*|import\(\s*|require\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const s of specs) assert.ok(s === 'electron' || s.startsWith('node:') || s.startsWith('./'), `${f} imports ${s}`);
    const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''); // comments may name what is banned
    assert.doesNotMatch(code, /node-pty|\.node['"]|electron-rebuild|@electron\/rebuild|process\.dlopen/, f);
  }
});

test('the preload exposes one object with two functions: command (the four command kinds) and appReady (no payload)', () => {
  const src = readFileSync(path.join(shellDir, 'preload.cts'), 'utf8');
  assert.equal([...src.matchAll(/exposeInMainWorld\(/g)].length, 1);
  assert.match(src, /ICATHOS_KINDS = \['talk', 'assign', 'pause', 'send-home'\]/);
  assert.doesNotMatch(src, /ipcRenderer\.(send|on|sendSync)\b|exposeInMainWorld\('ipcRenderer'/);
  assert.match(src, /ICATHOS_CHANNEL = 'icathos:command'/);
  // exactly two invokes: the command channel (validated payload) and app-ready (nothing)
  assert.deepEqual([...src.matchAll(/ipcRenderer\.invoke\(([^)]*)\)/g)].map((m) => m[1]), ['ICATHOS_CHANNEL, cmd', 'ICATHOS_READY_CHANNEL']);
});
