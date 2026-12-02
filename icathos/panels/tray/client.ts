// The Approvals tray's commands, through the office's command route (POST /api/icathos/command), exactly as the
// panels' Talk does (talk-client.ts): same origin (a path, never a URL), the browser's own session (no credential
// is read, stored or added here), `content-type: application/json` and `x-icathos: 1`.
//
// The command bodies are the contract's (icathos/api/approvals-protocol.ts): `approval.merge`,
// `approval.ask-changes`, `approval.hold` and `approval.release`. The answer is untrusted JSON, read defensively.
// NOTHING COUNTS AS DONE UNTIL THE OFFICE SAYS `ok: true`. Today it never does:
// - the office as on main doesn't take approval commands at all (HTTP 400, "Not an allowed command");
// - with the owner's route (S4-M4) a command that passes every check is answered `not-available` ("isn't built
//   yet"), and a merge from a browser is refused as desktop only.
// Each of those, a rate limit, any other HTTP error or a network failure is shown as such, in the office's words.
//
// Where it's available: a browser on the office's origin. In the desktop app the shell doesn't send these with the
// desktop proof yet (S4-M6), so the tray gets `{ unavailable }` there and keeps its buttons off, with the reason.
import type { ApprovalCommand } from '../../api/approvals-protocol.js';
import { DESKTOP_NOT_YET } from './labels.js';

export const COMMAND_PATH = '/api/icathos/command';

export type ApprovalOutcome =
  /** The office did it (`ok: true`); `seq` when it said where. */
  | { kind: 'done'; seq: number | null }
  /** Refused or failed: the office's code (or ours: http-NNN, rate-limited, network, bad-answer) and its words. */
  | { kind: 'refused'; code: string; message: string };

/** Where the tray's commands go, or why they can't (the desktop app, until its shell sends the desktop proof). */
export type ApprovalChannel = { send(command: ApprovalCommand): Promise<ApprovalOutcome> } | { unavailable: string };

export type FetchLike = (url: string, init: { method: string; credentials: 'same-origin'; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const CODE = /^[a-z][a-z0-9-]{0,39}$/;

/** What an HTTP answer to an approval command means. Pure: the tests feed it the route's own answers. */
export function readApprovalAnswer(status: number, body: unknown): ApprovalOutcome {
  if (status === 429) return { kind: 'refused', code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.' };
  if (isObj(body) && body.ok === false) {
    const code = str(body.code, 40);
    return { kind: 'refused', code: code && CODE.test(code) ? code : 'refused', message: str(body.message) ?? `The office refused it (HTTP ${status}).` };
  }
  if (status !== 200) {
    const said = isObj(body) ? str(body.error) : null;
    return { kind: 'refused', code: `http-${status}`, message: `The office refused the request (HTTP ${status}${said ? `: ${said}` : ''}).` };
  }
  if (isObj(body) && body.ok === true) return { kind: 'done', seq: Number.isSafeInteger(body.seq) ? (body.seq as number) : null };
  return { kind: 'refused', code: 'bad-answer', message: "The office's answer couldn't be read, so this can't say whether anything happened. Treat it as not done." };
}

/** The exact body the route takes: the contract's fields, nothing more. */
export function commandBody(c: ApprovalCommand): Record<string, unknown> {
  switch (c.type) {
    case 'approval.merge':
      return { type: c.type, repo: c.repo, pr: c.pr, headSha: c.headSha, method: c.method, confirm: c.confirm, ...(c.ownerOnlyConfirm !== null ? { ownerOnlyConfirm: c.ownerOnlyConfirm } : {}) };
    case 'approval.ask-changes':
      return { type: c.type, approvalId: c.approvalId, text: c.text };
    case 'approval.hold':
      return { type: c.type, approvalId: c.approvalId, ...(c.reason !== null ? { reason: c.reason } : {}) };
    case 'approval.release':
      return { type: c.type, approvalId: c.approvalId };
  }
}

/** Send one approval command to the office. Never throws: every failure comes back as an outcome. */
export async function sendApproval(c: ApprovalCommand, fetchImpl: FetchLike): Promise<ApprovalOutcome> {
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await fetchImpl(COMMAND_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(commandBody(c)) });
  } catch (e) {
    return { kind: 'refused', code: 'network', message: `Couldn't reach the office (${e instanceof Error ? e.message : String(e)}). Nothing was sent.` };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return readApprovalAnswer(res.status, body);
}

/** Whether the page runs inside the Icathos desktop shell (its preload exposes `window.icathos`). */
export function inDesktopShell(w: unknown): boolean {
  return isObj(w) && isObj((w as Record<string, unknown>).icathos);
}

/** The channel for this page: the office's route in a browser; unavailable in the desktop app (until S4-M6). */
export function approvalChannel(w: unknown, fetchImpl: FetchLike): ApprovalChannel {
  if (inDesktopShell(w)) return { unavailable: DESKTOP_NOT_YET };
  return { send: (c) => sendApproval(c, fetchImpl) };
}
