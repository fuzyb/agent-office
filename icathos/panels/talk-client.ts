// Live commands through the office's command route (POST /api/icathos/command, fuzyb/agent-office#49):
// the chat bar's Send (the contract's `talk.send`, icathos/api/track-protocol.ts) and the unit card's
// Pause and Resume (the v1 `worker.pause` / `worker.resume`, icathos/api/protocol.ts; the office's
// pause is fuzyb/agent-office#47).
//
// The request is exactly what the route accepts from a browser and nothing more: same origin
// (a path, never a URL), the existing session (the browser sends its own cookie; no credential is
// read, stored or added here), `content-type: application/json` and `x-icathos: 1`.
//
// The answer is untrusted JSON and is read defensively. Nothing counts as done until the server
// says so: a refusal (busy, paused, an open prompt, an unknown worker, already paused), a rate limit,
// any other HTTP error or a network failure is said as such, with the server's own words when it
// gives them.
//
// Where it's available: in a browser on the office's origin. Inside the Electron shell (its
// preload exposes `window.icathos`), the shell doesn't forward this route yet, so Talk, Pause and
// Resume are unavailable there, with that reason.
import type { Command } from '../api/protocol.js';
import type { TalkRefusal, TrackCommand } from '../api/track-protocol.js';

export const COMMAND_PATH = '/api/icathos/command';
export const TALK_NOT_IN_SHELL = "Talk isn't available in the desktop app yet.";
export const PAUSE_NOT_IN_SHELL = "Pause and Resume aren't available in the desktop app yet.";
export const NO_OFFICE = "This page can't reach the office.";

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

/** The unit card's Pause and Resume: the contract's v1 commands, as the route takes them. */
export type ControlCommand = Extract<Command, { type: 'worker.pause' | 'worker.resume' }>;

export type ControlOutcome =
  /** The office did it. */
  | { kind: 'done' }
  /** The office refused it (e.g. already paused, not paused, a shell), or the request failed. */
  | { kind: 'error'; code: string | null; message: string };

/** Where the unit card's Pause and Resume go, or why they can't. */
export type ControlChannel = { send(command: ControlCommand): Promise<ControlOutcome> } | { unavailable: string };

export type FetchLike = (url: string, init: { method: string; credentials: 'same-origin'; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const unreadable = (what: string) => `The office's answer couldn't be read, so this can't say whether it was ${what}.`;

function refusals(v: unknown): Refusal[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r) => (isObj(r) && str(r.workerId, 64) && str(r.message) ? [{ workerId: str(r.workerId, 64)!, code: str(r.code, 40) ?? 'refused', message: str(r.message)! }] : []));
}

/** The HTTP-level answers both readers share: a rate limit, any other status, an unreadable body. */
function httpError(status: number, body: unknown, what: string): { kind: 'error'; code: string | null; message: string } | null {
  if (status === 429) return { kind: 'error', code: 'rate-limited', message: `Too many ${what} in the last minute; wait a minute and try again.` };
  const said = isObj(body) ? str(body.error) : null;
  if (status !== 200) return { kind: 'error', code: `http-${status}`, message: `The office refused the request (HTTP ${status}${said ? `: ${said}` : ''}).` };
  if (!isObj(body)) return { kind: 'error', code: 'bad-answer', message: unreadable(what === 'messages' ? 'sent' : 'done') };
  if (body.ok === false) return { kind: 'error', code: str(body.code, 40), message: str(body.message) ?? 'The office refused it.' };
  return null;
}

/** What an HTTP answer to `talk.send` means. Pure: the tests feed it the route's own answers. */
export function readAnswer(status: number, body: unknown): TalkOutcome {
  const err = httpError(status, body, 'messages');
  if (err) return err;
  const b = body as Record<string, unknown>;
  if (b.ok !== true || !Array.isArray(b.delivered)) return { kind: 'error', code: 'bad-answer', message: unreadable('sent') };
  const delivered = b.delivered.filter((d): d is string => typeof d === 'string');
  const refused = refusals(b.refused);
  return delivered.length ? { kind: 'sent', delivered, refused } : { kind: 'refused', refused };
}

/** What an HTTP answer to `worker.pause` / `worker.resume` means: only `ok: true` is done. */
export function readControlAnswer(status: number, body: unknown): ControlOutcome {
  const err = httpError(status, body, 'commands');
  if (err) return err;
  return (body as Record<string, unknown>).ok === true ? { kind: 'done' } : { kind: 'error', code: 'bad-answer', message: unreadable('done') };
}

/** POST one command body; `failed` on a network failure (said by the caller). */
async function post(body: object, fetchImpl: FetchLike): Promise<{ status: number; body: unknown } | { failed: string }> {
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await fetchImpl(COMMAND_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-icathos': '1' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return { failed: `Couldn't reach the office (${e instanceof Error ? e.message : String(e)}).` };
  }
  try {
    return { status: res.status, body: await res.json() };
  } catch {
    return { status: res.status, body: null };
  }
}

/** Send one `talk.send` to the office. Never throws: every failure comes back as an outcome. */
export async function sendTalk(command: Extract<TrackCommand, { type: 'talk.send' }>, fetchImpl: FetchLike): Promise<TalkOutcome> {
  const r = await post({ type: 'talk.send', target: command.target, text: command.text }, fetchImpl);
  return 'failed' in r ? { kind: 'error', code: 'network', message: r.failed } : readAnswer(r.status, r.body);
}

/** Send one `worker.pause` or `worker.resume` to the office. Never throws. */
export async function sendControl(command: ControlCommand, fetchImpl: FetchLike): Promise<ControlOutcome> {
  const r = await post({ type: command.type, workerId: command.workerId }, fetchImpl);
  return 'failed' in r ? { kind: 'error', code: 'network', message: r.failed } : readControlAnswer(r.status, r.body);
}

/** Whether the page runs inside the Icathos desktop shell (its preload exposes `window.icathos`). */
export function inDesktopShell(w: unknown): boolean {
  return isObj(w) && isObj((w as Record<string, unknown>).icathos);
}
