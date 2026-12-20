// The Icathos desktop shell (Electron main process). It only opens a window on the renderer bundle and
// guards it; every decision it makes is in a pure, tested module (security.ts, protocol.ts, ipc.ts,
// backend.ts, office.ts). It loads no host-native module: the backend, if configured, is a separate host-Node process.
//
// Live data (office.ts, owner 7329984854): with ICATHOS_OFFICE_URL set to a loopback office, the app reads that
// office's read-only observer on its own origin, and an office sign-in window shows the office's own /login page
// when the shell isn't signed in. The session cookie stays in this process's session store: never handed to the
// app, never logged.
//
// Commands (office.ts, Sky 7340653569 and 7340781547): the app's POST to /api/icathos/command goes to the office's
// command route with that session and this office run's desktop proof, which this process reads from the office's
// data folder for each command (desktopProofFile). The proof never reaches the app, IPC or a log.
//
// Build:  npm run build   (in icathos/: the renderer with Vite, this shell with tsc)
// Run:    npm start       (in icathos/, after the owner-run install of electron 45.5.0)
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, session, Tray } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createAppHandler } from './app-protocol.js';
import { planBackend } from './backend.js';
import {
  BACKGROUND_NOTICE,
  RESTART_DELAY_MS,
  TRAY_OPEN_LABEL,
  TRAY_QUIT_LABEL,
  TRAY_TOOLTIP,
  createBackgroundNotice,
  createOfficeWatch,
  officeDownText,
  officeLogLine,
  restartNotice,
  trayIconFile,
  whenAllWindowsClosed,
} from './background.js';
import { backendPidLine, consumeBanner, createLifecycleInput, createOfficeLog, openLifecycleInput } from './lifecycle.js';
import { APP_READY_CHANNEL, COMMAND_CHANNEL, createAppReady, handleCommand } from './ipc.js';
import { desktopProofFile, officeConfig, parseDesktopProof, signInNavigationAllowed, signInUrl, signInWebPreferences } from './office.js';
import { APP_ENTRY, APP_ORIGIN, APP_SCHEME, CSP, SCHEME_PRIVILEGES, isAppUrl, webPreferences } from './security.js';

const here = import.meta.dirname; // icathos/dist/shell
const appRoot = path.resolve(here, '../..'); // icathos/
const rendererRoot = path.join(appRoot, 'dist', 'renderer');

// The office to read live data from: a loopback one only, else none (the app then shows its labelled fixture).
const officeSetting = officeConfig(process.env.ICATHOS_OFFICE_URL);
const office = officeSetting.office;
if (officeSetting.office === null && officeSetting.refused) console.error(`[icathos] office refused (${officeSetting.refused}), showing the fixture`);
let signInContentsId: number | null = null;
// Where this office's desktop proof is (the path isn't secret; the contents are, and stay in this process).
const proofFile = desktopProofFile(process.env, homedir(), path.join, path.isAbsolute);

/**
 * This office run's desktop proof, read fresh for each command (the office writes a new one at every start): a
 * regular file of at most 1 KiB holding one key. Null when it can't be read; then the office refuses the
 * desktop-only commands, saying so. Nothing about it is logged.
 */
async function readDesktopProof(): Promise<string | null> {
  if (!proofFile) return null;
  try {
    const handle = await open(proofFile, 'r');
    try {
      if (!(await handle.stat()).isFile()) return null;
      const buf = Buffer.alloc(1025);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return bytesRead > 1024 ? null : parseDesktopProof(buf.subarray(0, bytesRead).toString('utf8'));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

app.enableSandbox(); // every renderer sandboxed, whatever a window asks for
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { ...SCHEME_PRIVILEGES } }]);

// Losing the lock must register no startup work or lifecycle listeners.
function startShell(): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  const launcherHome = process.env.ICATHOS_LAUNCHER_HOME;
  const officeLog = launcherHome ? createOfficeLog(launcherHome) : null;

  let backend: ChildProcess | null = null;
  // Closing the window keeps the office running behind a tray icon (background.ts): only an explicit quit stops it.
  let quitting = false;
  let tray: Tray | null = null;
  const noticeDue = createBackgroundNotice();
  // An office that stops by itself is started again a few times, else reported in a window (background.ts).
  const officeWatch = createOfficeWatch();
  let restartTimer: NodeJS.Timeout | null = null;

  function startBackend(): void {
    const plan = planBackend(process.env, process.execPath, appRoot);
    if (!plan.start) {
      console.error(`[icathos] backend: ${plan.reason}`);
      return;
    }
    const { command, args, env, cwd } = plan.launch;
    const child = spawn(command, args, { env, cwd, stdio: launcherHome ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'], windowsHide: true });
    backend = child;
    const pidLine = backendPidLine(backend.pid);
    if (pidLine) process.stdout.write(`${pidLine}\n`);
    if (officeLog) {
      for (const stream of [backend.stdout, backend.stderr]) {
        const sink = officeLog.stream();
        stream?.on('data', sink.write);
        stream?.on('end', sink.end);
      }
    }
    // A program that can't start says `error` and never `exit`; one that ran says `exit`. Either is handled once.
    let started = false;
    let ended = false;
    const ends = (code: number | null) => {
      if (ended) return;
      ended = true;
      if (backend === child) backend = null;
      officeStopped(code, started);
    };
    child.on('spawn', () => {
      started = true;
    });
    child.on('error', () => {
      if (started) return; // a failed kill or signal on a running office: its `exit` still comes
      console.error('[icathos] backend could not start');
      ends(null);
    });
    child.on('exit', (code) => {
      console.error(`[icathos] backend exited (${code})`);
      ends(code);
    });
  }

  /** The office ended by itself (or never started): start it again, or say it's down (background.ts). */
  function officeStopped(code: number | null, started: boolean): void {
    const next = officeWatch({ quitting, code, started }, Date.now());
    if (next.action === 'none') return;
    officeLog?.stream().write(Buffer.from(`${officeLogLine(next, code)}\n`));
    if (next.action === 'restart') {
      const notice = restartNotice(next.attempt);
      notify(notice.title, notice.text);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (!quitting) startBackend();
      }, RESTART_DELAY_MS);
      return;
    }
    // Down for good: the tray promised a running office, so it goes, and a window says so. Closing that window
    // quits, since there is no office left to keep (whenAllWindowsClosed).
    tray?.destroy();
    tray = null;
    const win = BrowserWindow.getAllWindows()[0] ?? (app.isReady() ? createWindow() : null);
    if (!win) {
      quitting = true;
      app.quit();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.focus();
    void dialog.showMessageBox(win, { type: 'warning', title: 'Icathos', message: officeDownText(next.reason) });
  }

  /**
   * The tray icon that keeps a way back to the window, and the one way to quit, while the office runs with no window.
   * Null if it can't be shown (no icon file, or the platform refuses): then closing the window quits, as before.
   */
  function createTray(): Tray | null {
    try {
      const icon = nativeImage.createFromPath(trayIconFile(appRoot));
      if (icon.isEmpty()) return null; // no icon file: closing the window quits, as before (nothing extra is logged)
      const t = new Tray(icon);
      t.setToolTip(TRAY_TOOLTIP);
      t.setContextMenu(
        Menu.buildFromTemplate([
          { label: TRAY_OPEN_LABEL, click: () => focusWindow() },
          { type: 'separator' },
          {
            label: TRAY_QUIT_LABEL,
            click: () => {
              quitting = true;
              app.quit();
            },
          },
        ]),
      );
      t.on('click', () => focusWindow());
      return t;
    } catch {
      return null; // the platform refused a tray: closing the window quits, as before
    }
  }

  /** A notice by the tray icon on Windows, else a system notification. */
  function notify(title: string, text: string): void {
    if (process.platform === 'win32' && tray) tray.displayBalloon({ title, content: text, iconType: 'info' });
    else if (Notification.isSupported()) new Notification({ title, body: text }).show();
  }

  /** Once per run, the first time the window closes while the office keeps working. */
  function sayStillRunning(): void {
    if (noticeDue()) notify(BACKGROUND_NOTICE.title, BACKGROUND_NOTICE.text);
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

  /** Whether this session is signed in to the office: its /api/whoami answers 200. Nothing about it is logged. */
  async function officeSignedIn(): Promise<boolean> {
    if (!office) return false;
    try {
      const answer = await session.defaultSession.fetch(`${office}/api/whoami`, { credentials: 'include', redirect: 'manual' });
      await answer.body?.cancel();
      return answer.status === 200;
    } catch {
      return false;
    }
  }

  /**
   * The office sign-in window (owner 7329984854, option (a)): the office's own /login page, sandboxed, no preload,
   * held to that page. It closes as soon as the session is signed in, and the app reloads to read the live feed.
   */
  function openSignIn(appWindow: BrowserWindow): void {
    if (!office || signInContentsId !== null) return;
    const win = new BrowserWindow({
      width: 460,
      height: 620,
      parent: appWindow,
      modal: true,
      title: 'Sign in to Agent Office',
      autoHideMenuBar: true,
      backgroundColor: '#080a14',
      webPreferences: signInWebPreferences(),
    });
    signInContentsId = win.webContents.id;
    const poll = setInterval(() => {
      void officeSignedIn().then((ok) => {
        if (ok && !win.isDestroyed()) win.close();
      });
    }, 1000);
    win.on('closed', () => {
      clearInterval(poll);
      signInContentsId = null;
      void officeSignedIn().then((ok) => {
        if (ok && !appWindow.isDestroyed()) appWindow.webContents.reload();
      });
    });
    void win.loadURL(signInUrl(office));
  }

  app.on('web-contents-created', (_e, contents) => {
    // the app may be only on the app; the sign-in window only on the office's sign-in page
    const allowed = (url: string) => (contents.id === signInContentsId ? signInNavigationAllowed(office, url) : isAppUrl(url));
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => {
      if (!allowed(event.url)) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (!allowed(event.url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  void app.whenReady().then(() => {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);

    // the app's scheme (app-protocol.ts): the bundle's files, the office's two read-only routes, and its command route
    // (office.ts, decided on the literal URL before anything is fetched), sent with this session's office sign-in,
    // which stays here, and for a command this run's desktop proof; the app gets the answer as it streams, with only
    // allowlisted headers
    protocol.handle(
      APP_SCHEME,
      createAppHandler({
        office,
        appOrigin: APP_ORIGIN,
        rendererRoot,
        csp: CSP,
        readFile: (file) => readFile(file),
        fetchOffice: (url, headers, signal) => ses.fetch(url, { credentials: 'include', redirect: 'manual', headers, signal }),
        postOffice: (url, headers, body) => ses.fetch(url, { method: 'POST', credentials: 'include', redirect: 'manual', headers, body }),
        desktopProof: readDesktopProof,
      }),
    );

    ipcMain.handle(COMMAND_CHANNEL, (event, payload: unknown) => handleCommand(event.senderFrame?.url, payload));
    // app.ready (ipc.ts): the renderer has shown its first live snapshot. The one line the launcher stub's health gate
    // reads (S4-U2), written once, for the app's own page only; nothing else is written to stdout.
    const appReady = createAppReady((line) => void process.stdout.write(`${line}\n`));
    ipcMain.handle(APP_READY_CHANNEL, (event) => appReady(event.senderFrame?.url));

    startBackend();
    // Only an office of our own needs keeping alive behind the tray (an attached one runs on its own).
    if (backend) tray = createTray();
    const appWindow = createWindow();
    if (launcherHome) consumeBanner(launcherHome, (banner) => {
      void dialog.showMessageBox(appWindow, { type: 'info', title: 'Icathos', message: banner.text });
    });
    // an office is set but this session isn't signed in to it: the office's sign-in page, in its own window
    if (office) {
      void officeSignedIn().then((ok) => {
        if (!ok) openSignIn(appWindow);
      });
    }
  });

  function focusWindow(): void {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      return;
    }
    // The window was closed while the office kept running (background.ts): open a new one on it.
    if (quitting || !app.isReady()) return;
    const fresh = createWindow();
    if (office) {
      void officeSignedIn().then((ok) => {
        if (!ok) openSignIn(fresh);
      });
    }
  }

  app.on('second-instance', focusWindow);
  const lifecycleInput = launcherHome ? openLifecycleInput(process.stdin) : null; // fd 0, even where process.stdin isn't it
  if (lifecycleInput) {
    const input = createLifecycleInput((command) => {
      if (command === 'ICATHOS_FOCUS') focusWindow();
      else {
        quitting = true; // quit-for-update: closing the windows must quit, not leave the office running
        for (const win of BrowserWindow.getAllWindows()) win.destroy();
        app.quit(); // will-quit stops only our backend
      }
    });
    lifecycleInput.on('data', input);
    lifecycleInput.on('error', () => {});
  }

  // Closing the window no longer stops the office and its workers: the app stays behind its tray icon while it
  // runs the office, and only an explicit quit (the tray's Quit, quit-for-update) stops it (background.ts).
  app.on('window-all-closed', () => {
    // An office being started again after a crash still counts: closing the window mustn't cancel that.
    const keepsOffice = backend !== null || restartTimer !== null;
    if (whenAllWindowsClosed({ quitting, keepsOffice, trayShown: tray !== null }) === 'quit') app.quit();
    else sayStillRunning();
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    if (restartTimer) clearTimeout(restartTimer);
    tray?.destroy();
    backend?.kill(); // the shell's own child only
  });

}
startShell();
