// The icathos://app protocol callback, as a pure factory so it is tested without Electron: main.ts hands it to
// `protocol.handle` with the real office fetch (Electron's session) and the real file reader.
//   - an office request (office.ts decides, on the literal URL, before anything is fetched) goes to the injected
//     `fetchOffice` with only the app's Accept header; its answer reaches the app as it streams, with only the
//     allowlisted headers of office.ts (appResponseHeaders), none of the office's own;
//   - anything else is a file of the renderer bundle (protocol.ts), or 404. A refused office request is never
//     fetched: it falls through to the bundle, which has no such file.
import { appResponseHeaders, forwardedRequestHeaders, officeTarget } from './office.js';
import { contentType, resolveAppFile } from './protocol.js';

export interface AppHandlerDeps {
  /** The loopback office's origin (office.ts), or null for none. */
  office: string | null;
  /** The app's own origin, `icathos://app`. */
  appOrigin: string;
  /** The renderer bundle's folder. */
  rendererRoot: string;
  /** The CSP sent with every bundle file. */
  csp: string;
  /** Fetch an office URL with the shell's own office sign-in (main.ts: the Electron session). */
  fetchOffice(url: string, headers: Record<string, string>): Promise<Response>;
  readFile(file: string): Promise<Uint8Array<ArrayBuffer>>;
}

export function createAppHandler(deps: AppHandlerDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const target = officeTarget(deps.office, deps.appOrigin, request.url, request.method);
    if (target) {
      try {
        const answer = await deps.fetchOffice(target, forwardedRequestHeaders(request.headers.get('accept')));
        const status = answer.status >= 200 && answer.status <= 599 ? answer.status : 502;
        return new Response(answer.body, { status, headers: appResponseHeaders(answer.headers.get('content-type')) });
      } catch {
        return new Response('The office is not reachable', { status: 502 });
      }
    }
    const file = resolveAppFile(deps.rendererRoot, request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const body = await deps.readFile(file);
      return new Response(body, {
        headers: { 'content-type': contentType(file) ?? 'application/octet-stream', 'content-security-policy': deps.csp, 'x-content-type-options': 'nosniff' },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  };
}
