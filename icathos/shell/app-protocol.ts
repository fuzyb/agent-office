// The icathos://app protocol callback, as a pure factory so it is tested without Electron: main.ts hands it to
// `protocol.handle` with the real office fetches (Electron's session), the desktop-proof reader and the file reader.
//   - the office's command route (office.ts commandRoute, on the literal URL, before anything else): a POST at
//     exactly `icathos://app/api/icathos/command` with the app's JSON content type and `x-icathos: 1`, and a body
//     of at most 8 KiB whose `type` the app sends today (commandBodyProblem), goes to the injected `postOffice`
//     with the shell's own headers (commandRequestHeaders: JSON, the office's Origin, the desktop proof) and the
//     body's exact text; anything else at that URL is refused here, and nothing is sent;
//   - an office read (office.ts officeTarget decides, on the literal URL, before anything is fetched) goes to the
//     injected `fetchOffice` with only the app's Accept header;
//   - either answer reaches the app as it streams, with only the allowlisted headers of office.ts
//     (appResponseHeaders), none of the office's own (so never its cookie header);
//   - anything else is a file of the renderer bundle (protocol.ts), or 404. A refused office request is never
//     fetched: it falls through to the bundle, which has no such file.
import {
  MAX_COMMAND_BODY, NO_OFFICE_COMMAND, appResponseHeaders, commandBodyProblem, commandRequestHeaders, commandRoute, forwardedRequestHeaders, officeTarget,
} from './office.js';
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
  /** GET an office URL with the shell's own office sign-in (main.ts: the Electron session). */
  fetchOffice(url: string, headers: Record<string, string>): Promise<Response>;
  /** POST a command to the office with the shell's own office sign-in (main.ts: the Electron session). */
  postOffice(url: string, headers: Record<string, string>, body: string): Promise<Response>;
  /** This office run's desktop proof, read fresh in the main process; null when it can't be read. */
  desktopProof(): Promise<string | null>;
  readFile(file: string): Promise<Uint8Array<ArrayBuffer>>;
}

/** A local JSON answer (nothing was sent to the office). */
const local = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

/** The request's body as UTF-8 text; `too-large` past `max` bytes (read no further); `not-utf8` when it isn't UTF-8. */
async function boundedText(request: Request, max: number): Promise<{ text: string } | 'too-large' | 'not-utf8'> {
  if (!request.body) return { text: '' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(all) };
  } catch {
    return 'not-utf8';
  }
}

/** Hand an office answer to the app: its status (502 for anything odd) and body, with only the allowlisted headers. */
const handOn = (answer: Response) =>
  new Response(answer.body, { status: answer.status >= 200 && answer.status <= 599 ? answer.status : 502, headers: appResponseHeaders(answer.headers.get('content-type')) });

export function createAppHandler(deps: AppHandlerDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const command = commandRoute(deps.office, deps.appOrigin, request.url, request.method, request.headers.get('content-type'), request.headers.get('x-icathos'));
    if (command) {
      if (command.kind === 'refused') return local(command.status, { error: command.error });
      const read = await boundedText(request, MAX_COMMAND_BODY);
      if (read === 'too-large') return local(413, { error: 'Too large' });
      if (read === 'not-utf8') return local(400, { error: 'Send JSON' });
      const text = read.text;
      const problem = commandBodyProblem(text);
      if (problem) return local(400, { error: problem });
      if (command.kind === 'no-office') return local(200, { ok: false, code: 'not-available', message: NO_OFFICE_COMMAND });
      try {
        return handOn(await deps.postOffice(command.url, commandRequestHeaders(deps.office!, await deps.desktopProof()), text));
      } catch {
        return new Response('The office is not reachable', { status: 502 });
      }
    }
    const target = officeTarget(deps.office, deps.appOrigin, request.url, request.method);
    if (target) {
      try {
        return handOn(await deps.fetchOffice(target, forwardedRequestHeaders(request.headers.get('accept'))));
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
