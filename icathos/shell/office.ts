// The office the shell reads live data from, how the app reaches it, and the office sign-in window: the rules,
// as plain data and pure functions so they are tested without Electron (owner 7329984854, option (a)).
//
//   - The office is ICATHOS_OFFICE_URL, and only a LOOPBACK one: http(s)://127.0.0.1 or http(s)://localhost,
//     with an optional port and nothing else (no credentials, path, query or fragment). Anything else is refused,
//     and the app shows its labelled fixture.
//   - The app (icathos://app) reads exactly two office routes through the shell, GET only: /api/observer (the
//     live feed, with at most a `resume` parameter) and /api/whoami. No other route, method or parameter.
//   - The office session cookie stays in the main process's session store: the shell fetches with that session,
//     and the answer handed to the app carries only an allowlisted set of headers (never Set-Cookie). The app's
//     request passes on only its Accept header (never a Cookie or Authorization of its own). Nothing here logs.
//   - The sign-in window shows the office's own /login page, sandboxed, with no preload, and may navigate only to
//     that page; it closes as soon as /api/whoami answers 200.

/** The only office routes the app may read through the shell, each with the query parameters it may carry. */
export const OFFICE_ROUTES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '/api/observer': Object.freeze(['resume']),
  '/api/whoami': Object.freeze([]),
});

/** The office's sign-in page (the office's own; the shell only shows it). */
export const SIGN_IN_PATH = '/login';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

export type OfficeConfig = { office: string } | { office: null; refused: string | null };

/**
 * The office from ICATHOS_OFFICE_URL: its origin when it is an http(s) loopback origin, else refused (with a reason
 * that names no secret). Not set at all: no office, nothing refused.
 */
export function officeConfig(value: string | undefined): OfficeConfig {
  if (!value) return { office: null, refused: null };
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return { office: null, refused: 'ICATHOS_OFFICE_URL is not a URL' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { office: null, refused: 'ICATHOS_OFFICE_URL must be http(s)' };
  if (!LOOPBACK_HOSTS.has(u.hostname)) return { office: null, refused: 'ICATHOS_OFFICE_URL must be on this machine (127.0.0.1 or localhost)' };
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    return { office: null, refused: 'ICATHOS_OFFICE_URL must be just an origin, like http://127.0.0.1:4600' };
  }
  return { office: u.origin };
}

/**
 * Where an app request goes in the office, or null when the shell doesn't pass it through: only GET, only from
 * the app's own origin, only the two routes, only their parameters.
 */
export function officeTarget(office: string | null, appOrigin: string, requestUrl: string, method: string): string | null {
  if (!office || method !== 'GET') return null;
  let u: URL;
  try {
    u = new URL(requestUrl);
  } catch {
    return null;
  }
  if (`${u.protocol}//${u.host}` !== appOrigin || u.username || u.password) return null;
  const allowed = Object.prototype.hasOwnProperty.call(OFFICE_ROUTES, u.pathname) ? OFFICE_ROUTES[u.pathname] : undefined;
  if (!allowed) return null;
  for (const key of u.searchParams.keys()) if (!allowed.includes(key)) return null;
  return `${office}${u.pathname}${u.search}`;
}

/** The headers the app's request may pass on to the office: its Accept, nothing else. */
export function forwardedRequestHeaders(accept: string | null): Record<string, string> {
  return { accept: accept && accept.length <= 200 ? accept : '*/*' };
}

/** The headers of the office's answer the app gets: its content type, and the shell's own. Never Set-Cookie. */
export function appResponseHeaders(contentType: string | null): Record<string, string> {
  return {
    'content-type': contentType && contentType.length <= 200 ? contentType : 'application/octet-stream',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
}

/** The sign-in page's URL. */
export function signInUrl(office: string): string {
  return `${office}${SIGN_IN_PATH}`;
}

/** Whether the sign-in window may be at a URL: the office's own sign-in page only. */
export function signInNavigationAllowed(office: string | null, url: string): boolean {
  if (!office) return false;
  try {
    const u = new URL(url);
    return u.origin === office && u.pathname === SIGN_IN_PATH && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The sign-in window's webPreferences: sandboxed and isolated, no preload, so it can reach nothing of the shell. */
export function signInWebPreferences() {
  return {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false,
  } as const;
}
