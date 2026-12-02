// Live Talk: the chat bar's Send, through the office's command route (POST /api/icathos/command,
// fuzyb/agent-office#49) with the contract's `talk.send` (icathos/api/track-protocol.ts).
//
// The request is exactly what the route accepts from a browser and nothing more: same origin
// (a path, never a URL), the existing session (the browser sends its own cookie; no credential is
// read, stored or added here), `content-type: application/json` and `x-icathos: 1`.
//
// The answer is untrusted JSON and is read defensively. Nothing counts as sent until the server
// says it was delivered: a refusal (busy, paused, an open prompt, an unknown worker), a rate limit,
// any other HTTP error or a network failure is said as such, with the server's own words when it
// gives them.
//
// Where it's available: in a browser on the office's origin. Inside the Electron shell (its
// preload exposes `window.icathos`), the shell doesn't forward this route yet, so Talk is
// unavailable there, with that reason.
import type { TalkRefusal, TrackCommand } from '../api/track-protocol.js';

export const COMMAND_PATH = '/api/icathos/command';
export const TALK_NOT_IN_SHELL = "Talk isn't available in the desktop app yet.";

/**
 * One worker the server didn't type the message to, and why (the server's own words): the contract's
 * `TalkRefusal`, read off the wire, so its `code` is kept as whatever string the server sent (only
 * the message is shown).
 */
export type Refusal = Pick<TalkRefusal, 'workerId' | 'message'> & { code: string };

export type TalkOutcome =
  /** Delivered to at least one worker; `refused` lists any the message didn't reach. */
  | { kind: 'sent'; delivered: string[]; refused: Refusal[] }
  /** Delivered to no one: each refusal says why. */
  | { kind: 'refused'; refused: Refusal[] }
  /** The whole command was refused, or the request failed: plain words, nothing was sent. */
  | { kind: 'error'; code: string | null; message: string };

export type FetchLike = (url: string, init: { method: string; credentials: 'same-origin'; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function refusals(v: unknown): Refusal[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r) => (isObj(r) && str(r.workerId, 64) && str(r.message) ? [{ workerId: str(r.workerId, 64)!, code: str(r.code, 40) ?? 'refused', message: str(r.message)! }] : []));
}

/** What an HTTP answer from the route means. Pure: the tests feed it the route's own answers. */
export function readAnswer(status: number, body: unknown): TalkOutcome {
  if (status === 429) return { kind: 'error', code: 'rate-limited', message: 'Too many messages in the last minute; wait a minute and try again.' };
  const said = isObj(body) ? str(body.error) : null;
  if (status !== 200) return { kind: 'error', code: `http-${status}`, message: `The office refused the request (HTTP ${status}${said ? `: ${said}` : ''}).` };
  if (!isObj(body)) return { kind: 'error', code: 'bad-answer', message: "The office's answer couldn't be read, so this can't say whether it was sent." };
  if (body.ok === false) return { kind: 'error', code: str(body.code, 40), message: str(body.message) ?? 'The office refused it.' };
  if (body.ok !== true || !Array.isArray(body.delivered)) return { kind: 'error', code: 'bad-answer', message: "The office's answer couldn't be read, so this can't say whether it was sent." };
  const delivered = body.delivered.filter((d): d is string => typeof d === 'string');
  const refused = refusals(body.refused);
  return delivered.length ? { kind: 'sent', delivered, refused } : { kind: 'refused', refused };
}

/** Send one `talk.send` to the office. Never throws: every failure comes back as an outcome. */
export async function sendTalk(command: Extract<TrackCommand, { type: 'talk.send' }>, fetchImpl: FetchLike): Promise<TalkOutcome> {
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await fetchImpl(COMMAND_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-icathos': '1' },
      body: JSON.stringify({ type: 'talk.send', target: command.target, text: command.text }),
    });
  } catch (e) {
    return { kind: 'error', code: 'network', message: `Couldn't reach the office (${e instanceof Error ? e.message : String(e)}).` };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return readAnswer(res.status, body);
}

/** Whether the page runs inside the Icathos desktop shell (its preload exposes `window.icathos`). */
export function inDesktopShell(w: unknown): boolean {
  return isObj(w) && isObj((w as Record<string, unknown>).icathos);
}
