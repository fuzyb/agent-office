// The renderer's dev/preview proxy to an Agent Office (the browser path for live data), and its rules. Used only by
// vite.config.ts on the dev and preview servers; never part of the built bundle.
//   - The office (ICATHOS_OFFICE) must be a loopback origin: http(s) on 127.0.0.1, localhost or [::1], with an
//     optional port and nothing else. Anything else is refused when the server starts.
//   - Exactly four reads pass, matched on the raw request URL, GET only: /api/whoami (no query) and /api/observer
//     (no query, or a single `resume`), plus /api/icathos/sites and /api/icathos/hiring (no query). No prefix or suffix (/api/observerx, /api/observer/x, /api/whoami/..,
//     encoded slashes), no other route, no other method: those never reach the office.
//   - Nothing is added: the browser's own request (and its own sign-in to that office on the same host) is passed on
//     as it is; no session value is set or read here.
import type { ProxyOptions } from 'vite';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The office origin from ICATHOS_OFFICE, or null when unset. Throws (at start-up) for anything but a loopback origin. */
export function officeProxyOrigin(value: string | undefined): string | null {
  if (!value) return null;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error('ICATHOS_OFFICE must be a URL, like http://127.0.0.1:4600');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('ICATHOS_OFFICE must be http(s)');
  if (!LOOPBACK_HOSTS.has(u.hostname)) throw new Error('ICATHOS_OFFICE must be on this machine (127.0.0.1, localhost or ::1)');
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    throw new Error('ICATHOS_OFFICE must be just an origin, like http://127.0.0.1:4600');
  }
  return u.origin;
}

/** The two routes, as anchored patterns on the raw request URL (Vite treats a key starting with ^ as a RegExp). */
export const OFFICE_PROXY_ROUTES = {
  observer: '^/api/observer(?:\\?resume=[A-Za-z0-9._~%:-]{1,200})?$',
  whoami: '^/api/whoami$',
  sites: '^/api/icathos/sites$',
  hiring: '^/api/icathos/hiring$',
} as const;

/** Whether a raw request (method and URL) is one the proxy passes on. */
export function officeProxyAllows(method: string | undefined, url: string | undefined): boolean {
  if (method !== 'GET' || !url) return false;
  return Object.values(OFFICE_PROXY_ROUTES).some((p) => new RegExp(p).test(url));
}

/** The Vite proxy table for an office origin: the two routes, GET only (anything else answers 404 here). */
export function officeProxy(origin: string | null): Record<string, ProxyOptions> | undefined {
  if (!origin) return undefined;
  const route: ProxyOptions = {
    target: origin,
    changeOrigin: true,
    // GET only: anything else is answered here (404) and never forwarded
    bypass: (req) => (officeProxyAllows(req.method, req.url) ? undefined : false),
  };
  return { [OFFICE_PROXY_ROUTES.observer]: route, [OFFICE_PROXY_ROUTES.whoami]: route, [OFFICE_PROXY_ROUTES.sites]: route, [OFFICE_PROXY_ROUTES.hiring]: route };
}
