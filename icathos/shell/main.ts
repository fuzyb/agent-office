// The Icathos desktop shell (Electron main process). It only opens a window on the renderer bundle and
// guards it; every decision it makes is in a pure, tested module (security.ts, protocol.ts, ipc.ts,
// backend.ts). It loads no host-native module: the backend, if configured, is a separate host-Node process.
//
// Build:  npm run build   (in icathos/: the renderer with Vite, this shell with tsc)
// Run:    npm start       (in icathos/, after the owner-run install of electron 45.5.0)
import { app, BrowserWindow, ipcMain, protocol, session } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { planBackend } from './backend.js';
import { COMMAND_CHANNEL, handleCommand } from './ipc.js';
import { contentType, resolveAppFile } from './protocol.js';
import { APP_ENTRY, APP_SCHEME, CSP, SCHEME_PRIVILEGES, isAppUrl, webPreferences } from './security.js';

const here = import.meta.dirname; // icathos/dist/shell
const appRoot = path.resolve(here, '../..'); // icathos/
const rendererRoot = path.join(appRoot, 'dist', 'renderer');

app.enableSandbox(); // every renderer sandboxed, whatever a window asks for
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { ...SCHEME_PRIVILEGES } }]);

if (!app.requestSingleInstanceLock()) app.quit();

let backend: ChildProcess | null = null;

function startBackend(): void {
  const plan = planBackend(process.env, process.execPath, appRoot);
  if (!plan.start) {
    console.log(`[icathos] backend: ${plan.reason}`);
    return;
  }
  const { command, args, env, cwd } = plan.launch;
  backend = spawn(command, args, { env, cwd, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  backend.on('exit', (code) => {
    console.log(`[icathos] backend exited (${code})`);
    backend = null;
  });
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#080a14',
    title: 'Icathos',
    autoHideMenuBar: true,
    webPreferences: webPreferences(path.join(here, 'preload.cjs')),
  });
  void win.loadURL(APP_ENTRY);
  return win;
}

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => {
    if (!isAppUrl(event.url)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (!isAppUrl(event.url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

void app.whenReady().then(() => {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);

  protocol.handle(APP_SCHEME, async (request) => {
    const file = resolveAppFile(rendererRoot, request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const body = await readFile(file);
      return new Response(body, {
        headers: { 'content-type': contentType(file) ?? 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  ipcMain.handle(COMMAND_CHANNEL, (event, payload: unknown) => handleCommand(event.senderFrame?.url, payload));

  startBackend();
  createWindow();
});

app.on('second-instance', () => {
  const [win] = BrowserWindow.getAllWindows();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  backend?.kill(); // the shell's own child only
});
