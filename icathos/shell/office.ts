// The office the shell reads live data from, how the app reaches it, and the office sign-in window: the rules,
// as plain data and pure functions so they are tested without Electron (owner 7329984854, option (a)).
//
//   - The office is ICATHOS_OFFICE_URL, and only a LOOPBACK one: http(s)://127.0.0.1 or http(s)://localhost,
//     with an optional port and nothing else (no credentials, path, query or fragment). Anything else is refused,
//     and the app shows its labelled fixture.
//   - The app reads GET /api/observer (resume only), /api/whoami and /api/icathos/sites (no query).
//     Sky approved exactly the Sites GET forward in fuzyb/ai-operations-hq#26 7360053785.
//   - The office session cookie stays in the main process's session store: the shell fetches with that session,
//     and the answer handed to the app carries only an allowlisted set of headers (never Set-Cookie). The app's
//     request passes on only its Accept header (never a Cookie or Authorization of its own). Nothing here logs.
//   - The sign-in window shows the office's own /login page, sandboxed, with no preload, and may navigate only to
//     that page; it closes as soon as /api/whoami answers 200.
//   - One write passes through (Sky, fuzyb/ai-operations-hq#26 7340653569 and 7340781547): POST
//     /api/icathos/command, the office's command route, at that exact literal URL, with a JSON body of at most
//     8 KiB whose `type` is one the app may send (Talk, Pause, Resume, the Approvals tray's four, app.update, and the
//     Sites panel's site.deploy and site.rollback), and
//     the app's `content-type: application/json` and `x-icathos: 1`. The shell sends it with this session's
//     sign-in, the office's own Origin, and this office run's desktop proof (read from the office's data folder
//     in the main process, fuzyb/agent-office#63). The app never sees the cookie or the proof.

/** The only office routes the app may read through the shell, each with the query parameters it may carry. */
export const OFFICE_ROUTES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '/api/observer': Object.freeze(['resume']),
  '/api/whoami': Object.freeze([]),
  '/api/icathos/sites': Object.freeze([]),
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

/** A resume position as the office reads it (`<epoch>:<seq>`, its observer route's own format), once decoded. */
const RESUME_VALUE = /^[0-9a-z-]{1,64}:\d{1,15}$/i;
/** The literal characters a resume value may be sent with: its own, and percent-encoding (the app sends `e%3A12`). */
const RESUME_LITERAL = /^(?:[0-9A-Za-z:-]|%[0-9A-Fa-f]{2}){1,240}$/;

/**
 * Where an app request goes in the office, or null when the shell doesn't pass it through. Decided on the LITERAL
 * URL the protocol handler sees, before any decoding or normalising, so nothing that isn't exactly allowed is ever
 * fetched:
 *   - GET only, and the literal app origin (`icathos://app`) followed by exactly `/api/observer`, `/api/whoami` or `/api/icathos/sites`
 *     (no other spelling: no dot segments, no encoded characters in the path, no trailing slash, no fragment);
 *   - /api/whoami: no query at all (not even an empty one);
 *   - /api/observer: no query, or exactly one literal `resume=<value>` pair: no other key, no encoded key, no
 *     duplicate, no empty or malformed value; the value may be percent-encoded, and decodes to the office's
 *     `<epoch>:<seq>` form.
 * The office is then asked for exactly that literal path and query.
 */
export function officeTarget(office: string | null, appOrigin: string, requestUrl: string, method: string): string | null {
  if (!office || method !== 'GET' || typeof requestUrl !== 'string') return null;
  const prefix = `${appOrigin}/`;
  if (!requestUrl.startsWith(prefix) || requestUrl.includes('#')) return null;
  const rest = requestUrl.slice(appOrigin.length); // "/api/..." with its literal query
  const q = rest.indexOf('?');
  const path = q < 0 ? rest : rest.slice(0, q);
  const query = q < 0 ? null : rest.slice(q + 1);
  if (!Object.prototype.hasOwnProperty.call(OFFICE_ROUTES, path)) return null;
  if (query === null) return `${office}${path}`;
  if (path !== '/api/observer') return null; // whoami and Sites take no query, not even an empty one
  if (!query.startsWith('resume=')) return null; // the one key, literally (no %72esume, no other key first)
  const value = query.slice('resume='.length);
  if (!RESUME_LITERAL.test(value)) return null; // non-empty, bounded, no '&' (so no duplicate or second key), well-formed
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (!RESUME_VALUE.test(decoded)) return null;
  return `${office}${path}?${query}`;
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

// ── The one write: POST /api/icathos/command ────────────────────────────────────────────────────────────────

/** The office's command route (src/server/http/routes/icathos.ts): the only path the app may POST to. */
export const COMMAND_PATH = '/api/icathos/command';
/**
 * The command types the app may send: Talk, Pause and Resume (the panels), the Approvals tray's four
 * (icathos/api/approvals-protocol.ts), `app.update` (S4-U2: the owner's update), and the Sites panel's `site.deploy`
 * and `site.rollback` (S4-D2, S4-D3). Each is owner only, desktop only, with its typed confirmation, and the office
 * decides. A `site.deploy` may carry the database password for that one deploy (Decision 17 (a)): it travels only in
 * the body's exact text, which the shell forwards as it came and never logs, keeps or echoes.
 */
export const COMMAND_TYPES: readonly string[] = Object.freeze([
  'talk.send', 'worker.talk', 'worker.pause', 'worker.resume',
  'approval.merge', 'approval.ask-changes', 'approval.hold', 'approval.release',
  'app.update',
  'site.deploy', 'site.rollback',
]);
/** The office reads at most 8 KiB of a command body (its MAX_BODY); the shell refuses more before sending anything. */
export const MAX_COMMAND_BODY = 8 * 1024;
/** The header the office reads this run's desktop proof from, and the file it writes it to (src/server/desktop-proof.ts). */
export const DESKTOP_PROOF_HEADER = 'x-icathos-desktop-proof';
export const DESKTOP_PROOF_FILE = 'desktop-proof.key';

/** What the app is told when the shell has no office to send a command to (the route's own refusal shape). */
export const NO_OFFICE_COMMAND = "This desktop app isn't connected to an office (ICATHOS_OFFICE_URL isn't set), so nothing was sent.";

const JSON_TYPE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

export type CommandRoute =
  /** Send it to this office URL (after the body is checked: commandBodyProblem). */
  | { kind: 'forward'; url: string }
  /** No office is configured: answered locally, nothing sent. */
  | { kind: 'no-office' }
  /** Refused locally, nothing sent. */
  | { kind: 'refused'; status: number; error: string };

/**
 * Whether an app request is the command route, decided on the LITERAL URL before anything else: null when the URL
 * isn't exactly `<app origin>/api/icathos/command` (no query, not even an empty one, no fragment, no other spelling;
 * such a request falls through to the bundle, which has no such file). At that exact URL: POST only, the app's
 * `content-type: application/json` (optionally with `charset=utf-8`) and `x-icathos: 1`, else refused locally.
 */
export function commandRoute(office: string | null, appOrigin: string, requestUrl: string, method: string, contentType: string | null, xIcathos: string | null): CommandRoute | null {
  if (typeof requestUrl !== 'string' || requestUrl !== `${appOrigin}${COMMAND_PATH}`) return null;
  if (method !== 'POST') return { kind: 'refused', status: 405, error: 'POST only' };
  if (!contentType || !JSON_TYPE.test(contentType.trim())) return { kind: 'refused', status: 415, error: 'Send JSON' };
  if (xIcathos !== '1') return { kind: 'refused', status: 403, error: 'Forbidden' };
  if (!office) return { kind: 'no-office' };
  return { kind: 'forward', url: `${office}${COMMAND_PATH}` };
}

/**
 * Why a command body isn't one the shell sends, or null when it is: JSON, a plain object, and a `type` the app
 * sends today (COMMAND_TYPES). The office checks the rest of the shape itself; the shell forwards the exact text.
 */
export function commandBodyProblem(text: string): string | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return 'Send JSON';
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Send a JSON object';
  const type = (v as { type?: unknown }).type;
  if (typeof type !== 'string' || !COMMAND_TYPES.includes(type)) return `The desktop app sends only ${COMMAND_TYPES.join(', ')} to the office`;
  return null;
}

/**
 * The headers the shell sends a command with: JSON, `x-icathos: 1`, the office's own Origin (the route's
 * same-origin check), and this run's desktop proof when the shell could read it. Nothing from the app's request
 * (no Cookie, no Authorization, no Origin of its own). The session's sign-in is added by Electron's session.
 */
export function commandRequestHeaders(office: string, proof: string | null): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: office };
  if (proof) headers[DESKTOP_PROOF_HEADER] = proof;
  return headers;
}

/**
 * Where the office's desktop proof is: `<office data folder>/desktop-proof.key`. The data folder is
 * ICATHOS_OFFICE_DATA_DIR when set (an absolute path), else the office's own default, `<AGENT_OFFICE_HOME or
 * ~/agent-office>/.agent-office`. Null when the setting isn't an absolute path. The path is not secret; the
 * file's contents are, and only the main process reads them.
 */
export function desktopProofFile(env: Record<string, string | undefined>, home: string, join: (...p: string[]) => string, isAbsolute: (p: string) => boolean): string | null {
  const set = env.ICATHOS_OFFICE_DATA_DIR;
  if (set !== undefined && set !== '') return isAbsolute(set) ? join(set, DESKTOP_PROOF_FILE) : null;
  const officeHome = env.AGENT_OFFICE_HOME && isAbsolute(env.AGENT_OFFICE_HOME) ? env.AGENT_OFFICE_HOME : join(home, 'agent-office');
  return join(officeHome, '.agent-office', DESKTOP_PROOF_FILE);
}

/** The proof from the file's text, or null when it isn't one (the office writes 32 random bytes, base64url). */
export function parseDesktopProof(text: string): string | null {
  const key = text.trim();
  return /^[A-Za-z0-9_-]{16,256}$/.test(key) ? key : null;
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
