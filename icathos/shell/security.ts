// The Electron shell's security settings, as plain data so they are tested without Electron.
//
// The renderer is a sandboxed web page: context isolation on, Node integration off everywhere, no
// webviews, no new windows, no navigation away from the app, every permission denied, and a strict
// content security policy. It reaches the main process only through the preload's one validated IPC
// channel (ipc.ts), which exposes no shell, filesystem or network access.

/** The app's own scheme and host: the renderer bundle is served as icathos://app/... (see protocol.ts). */
export const APP_SCHEME = 'icathos';
export const APP_HOST = 'app';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_ENTRY = `${APP_ORIGIN}/index.html`;

/**
 * The privileges the app scheme is registered with: a standard, secure origin that can fetch its own files, and
 * read an answer as it arrives (`stream`: the office's live observer feed, passed through by office.ts, is an
 * open-ended event stream; without it the answer would be held until it ends, which it never does). Nothing more.
 */
export const SCHEME_PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true, stream: true } as const;

/** BrowserWindow webPreferences for the app window (the preload path is filled in by main.ts). */
export function webPreferences(preload: string) {
  return {
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false,
  } as const;
}

/** The content security policy sent with every app response: only the app's own origin, no eval, no plugins, no framing. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // the HUD sets element styles (bar widths) from data
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Whether a URL belongs to the app (the only place the window may be, and the only sender IPC trusts). */
export function isAppUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST && !u.username && !u.password;
  } catch {
    return false;
  }
}
