// The Sites panel's commands (S4-D3): Deploy, Deploy web only and Roll back, through the office's command route
// (POST /api/icathos/command), exactly as the tray sends its own: same origin (a path, never a URL), the page's own
// session (no credential is read, stored or added here), `content-type: application/json` and `x-icathos: 1`.
//
// The bodies are the owner route's own shapes (src/server/http/routes/icathos-owner.ts):
// - `site.deploy {siteId, scope, commit, confirm}`, plus `migrations: {confirm, password}` when migrations wait
//   (the shape of decision K's wiring, fuzyb/agent-office#81, not merged yet: until it is, the office answers that
//   body with HTTP 400, and a deploy without migrations "not built yet");
// - `site.rollback {siteId, confirm}` (the office answers "not built yet" until its wiring lands).
// The office decides everything: owner only, desktop only with this run's proof, both typed confirmations. NOTHING
// COUNTS AS DONE UNTIL IT SAYS `ok: true`. In the desktop app, the shell passes these commands on only once its
// follow-up allows `site.*`; until then the shell's refusal is what's shown.
//
// The database password (Decision 17 (a)): typed into the sheet's masked field, put into this one request body, and
// not kept anywhere here: not in the panel's state, the DOM, a record, an event or a log. The sheet clears its field
// as it sends.

export const COMMAND_PATH = '/api/icathos/command';

export type SiteCommand =
  | { type: 'site.deploy'; siteId: string; scope: 'all' | 'web'; commit: string; confirm: string; migrations: { confirm: string; password: string } | null }
  | { type: 'site.rollback'; siteId: string; confirm: string };

export type SiteOutcome =
  /** The office did it (`ok: true`), in its words. */
  | { kind: 'done'; code: string; message: string }
  /** Refused or failed: the office's code (or ours: http-NNN, rate-limited, network, bad-answer) and its words. */
  | { kind: 'refused'; code: string; message: string; rollbackOffered: boolean };

/** Where the panel's commands go, or why they can't (no channel given). */
export type SiteChannel = { send(command: SiteCommand): Promise<SiteOutcome> } | { unavailable: string };

export type FetchLike = (url: string, init: { method: string; credentials: 'same-origin'; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 600): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const CODE = /^[a-z][a-z0-9-]{0,39}$/;

/** What an HTTP answer to a site command means. Pure: the tests feed it the route's own answers. */
export function readSiteAnswer(status: number, body: unknown): SiteOutcome {
  if (status === 429) return { kind: 'refused', code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.', rollbackOffered: false };
  if (isObj(body) && body.ok === false) {
    const code = str(body.code, 40);
    const deploy = isObj(body.deploy) ? body.deploy : null;
    return { kind: 'refused', code: code && CODE.test(code) ? code : 'refused', message: str(body.message) ?? `The office refused it (HTTP ${status}).`, rollbackOffered: deploy?.rollbackOffered === true };
  }
  if (status !== 200) {
    const said = isObj(body) ? str(body.error) : null;
    return { kind: 'refused', code: `http-${status}`, message: `The office refused the request (HTTP ${status}${said ? `: ${said}` : ''}).`, rollbackOffered: false };
  }
  if (isObj(body) && body.ok === true) {
    const code = str(body.code, 40);
    return { kind: 'done', code: code && CODE.test(code) ? code : 'done', message: str(body.message) ?? 'Done.' };
  }
  return { kind: 'refused', code: 'bad-answer', message: "The office's answer couldn't be read, so this can't say whether anything happened. Look at the site before trying again.", rollbackOffered: false };
}

/** The exact body the route takes: its fields, nothing more. `migrations` only when it's there. */
export function commandBody(c: SiteCommand): Record<string, unknown> {
  if (c.type === 'site.rollback') return { type: c.type, siteId: c.siteId, confirm: c.confirm };
  return { type: c.type, siteId: c.siteId, scope: c.scope, commit: c.commit, confirm: c.confirm, ...(c.migrations ? { migrations: { confirm: c.migrations.confirm, password: c.migrations.password } } : {}) };
}

/** Send one site command. Never throws, and never keeps the command (or its password) after the request is made. */
export async function sendSite(c: SiteCommand, fetchImpl: FetchLike): Promise<SiteOutcome> {
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await fetchImpl(COMMAND_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(commandBody(c)) });
  } catch (e) {
    return { kind: 'refused', code: 'network', message: `Couldn't reach the office (${e instanceof Error ? e.name : 'error'}). Nothing was sent.`, rollbackOffered: false };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return readSiteAnswer(res.status, body);
}

/** The channel for this page: the office's route (in the desktop app, through its shell). */
export function siteChannel(fetchImpl: FetchLike): SiteChannel {
  return { send: (c) => sendSite(c, fetchImpl) };
}
