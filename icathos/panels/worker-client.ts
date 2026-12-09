// Hiring and sending home through the office (terminals and hiring PR-E; Sky's D1–D6, fuzyb/ai-operations-hq#26
// 7525944197), in the talk-client.ts pattern:
//   - the hiring read: GET /api/icathos/hiring (owner only; no desktop proof for this read), at its exact URL;
//   - `worker.hire` and `worker.send-home` on POST /api/icathos/command (owner only, desktop only).
// Same origin (a path, never a URL), the page's own session (no credential is read, stored or added here),
// `content-type: application/json` and `x-icathos: 1`. In the desktop app the shell forwards exactly these routes and
// adds this run's desktop proof (icathos/shell/office.ts, PR-D). EVERY GATE IS ON THE OFFICE: nothing here decides who
// may hire. Answers are untrusted JSON, read defensively; a refusal is always kept in the office's own words.
//
// Hiring is agents only (D1): no `kind` is ever sent, and the office picks the desk. Send home keeps the worktree and
// branch (D4): the body is exactly `{type, workerId}`. Nothing counts as hired until the office says `ok: true`, and
// even then the map shows the worker only once the feed does.
import type { Command, CommandResult, HireCommand, HireEffort, HireProvider } from '../api/protocol.js';
import type { FetchLike } from './talk-client.js';

export const COMMAND_PATH = '/api/icathos/command';
export const HIRING_PATH = '/api/icathos/hiring';
export const NO_OFFICE_HIRING = 'Not connected to an office, so there is nothing to hire into.';
export const NOT_OWNER_HIRING = 'Only the owner can hire from Icathos.';

// ── The hiring read ─────────────────────────────────────────────────────────────────────────────────────────────

export interface HiringProviderView { id: HireProvider; label: string; isDefault: boolean; efforts: HireEffort[]; models: { id: string; name: string | null }[] | null }
export interface HiringFloorView { id: string; name: string; worktreeDefault: boolean; seatsFree: number; providers: HiringProviderView[] }
/** What the office offers for hiring (src/server/http/routes/icathos-hiring.ts), with every unknown key dropped. */
export interface HiringAnswer {
  floors: HiringFloorView[];
  workers: { active: number; limit: number | null };
  claudeSignIn: 'ready' | 'needed';
  roles: { id: string; label: string }[];
}

/** The read as the Hire sheet and the top bar use it. */
export type HiringRead = { kind: 'waiting' } | { kind: 'read'; answer: HiringAnswer } | { kind: 'unavailable'; reason: string };
export const HIRING_WAITING: HiringRead = Object.freeze({ kind: 'waiting' });

const PROVIDERS: readonly string[] = ['claude', 'opencode', 'codex', 'grok', 'muse', 'dsh', 'pi', 'cursor', 'custom'];
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const FLOOR_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A short display string: trimmed, no control characters, bounded. */
const label = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() && v.length <= max && !/[\x00-\x1f\x7f]/.test(v) ? v.trim() : null);
const count = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

function provider(v: unknown): HiringProviderView | null {
  if (!isObj(v) || typeof v.id !== 'string' || !PROVIDERS.includes(v.id)) return null;
  const name = label(v.label, 80);
  if (!name || typeof v.isDefault !== 'boolean') return null;
  const efforts = list(v.efforts, 8).filter((e): e is HireEffort => typeof e === 'string' && EFFORTS.includes(e));
  const models = v.models === null ? null : Array.isArray(v.models)
    ? list(v.models, 50).flatMap((m) => {
      if (!isObj(m)) return [];
      const id = label(m.id);
      return id ? [{ id, name: m.name === null ? null : label(m.name) }] : [];
    })
    : null;
  return { id: v.id as HireProvider, label: name, isDefault: v.isDefault, efforts, models };
}

function floor(v: unknown): HiringFloorView | null {
  if (!isObj(v) || typeof v.id !== 'string' || !FLOOR_ID.test(v.id) || v.id.includes('..')) return null;
  const name = label(v.name);
  const seats = count(v.seatsFree);
  if (!name || seats === null || typeof v.worktreeDefault !== 'boolean') return null;
  return { id: v.id, name, worktreeDefault: v.worktreeDefault, seatsFree: seats, providers: list(v.providers, 16).map(provider).filter((p): p is HiringProviderView => p !== null) };
}

/** The office's hiring answer, field by field; null when it isn't one. Keys it doesn't know are dropped. */
export function parseHiring(v: unknown): HiringAnswer | null {
  if (!isObj(v) || !Array.isArray(v.floors) || !isObj(v.workers)) return null;
  const active = count(v.workers.active);
  const limit = v.workers.limit === null ? null : count(v.workers.limit);
  if (active === null || (v.workers.limit !== null && limit === null)) return null;
  if (v.claudeSignIn !== 'ready' && v.claudeSignIn !== 'needed') return null;
  const roles = list(v.roles, 64).flatMap((r) => {
    if (!isObj(r)) return [];
    const id = label(r.id, 80);
    const name = label(r.label, 80);
    return id && name ? [{ id, label: name }] : [];
  });
  return { floors: list(v.floors, 32).map(floor).filter((f): f is HiringFloorView => f !== null), workers: { active, limit }, claudeSignIn: v.claudeSignIn, roles };
}

/** What an HTTP answer to the hiring read means. Pure: the tests feed it the route's own answers. */
export function readHiringAnswer(status: number, body: unknown): HiringRead {
  if (status === 403) return { kind: 'unavailable', reason: NOT_OWNER_HIRING };
  if (status === 502 || status === 503) return { kind: 'unavailable', reason: NO_OFFICE_HIRING };
  if (status !== 200) return { kind: 'unavailable', reason: `The office didn't answer what hiring offers (HTTP ${status}).` };
  const answer = parseHiring(body);
  return answer ? { kind: 'read', answer } : { kind: 'unavailable', reason: "The office's hiring answer couldn't be read." };
}

export type ReadFetch = (url: string, init: { method: 'GET'; credentials: 'same-origin'; cache: 'no-store'; signal?: AbortSignal; headers: { accept: string } }) => Promise<{ status: number; text(): Promise<string> }>;

/** Read what the office offers for hiring. Never throws. */
export async function readHiring(fetchImpl: ReadFetch, signal?: AbortSignal): Promise<HiringRead> {
  let status: number;
  let text: string;
  try {
    const res = await fetchImpl(HIRING_PATH, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal, headers: { accept: 'application/json' } });
    status = res.status;
    text = await res.text();
  } catch {
    return { kind: 'unavailable', reason: NO_OFFICE_HIRING };
  }
  if (text.length > 64 * 1024) return { kind: 'unavailable', reason: "The office's hiring answer was too large to read." };
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return readHiringAnswer(status, body);
}

// ── Commands ────────────────────────────────────────────────────────────────────────────────────────────────────

export type HireOutcome =
  /** The office accepted it: who it is hiring. Not on the map until the feed shows it. */
  | { kind: 'hired'; worker: { id: string; name: string } }
  /** Refused or failed: the office's code (or ours: http-NNN, rate-limited, network, bad-answer) and its own words. */
  | { kind: 'refused'; code: string; message: string };

/** Where the Hire sheet's command goes, or why it can't (no channel given: the fixture, a preview). */
export type HireChannel = { send(command: HireCommand): Promise<HireOutcome> } | { unavailable: string };

const CODE = /^[a-z][a-z0-9-]{0,39}$/;
/** The office's own words, kept as they are (only trimmed and bounded). */
const words = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 4000) : null);
const codeOf = (v: unknown, fallback: string): string => (typeof v === 'string' && CODE.test(v) ? v : fallback);

/** The HTTP-level answers every command shares, or null for a 200 that isn't a refusal. */
function refusal(status: number, body: unknown): { code: string; message: string } | null {
  if (status === 429) return { code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.' };
  if (isObj(body) && body.ok === false && words(body.message)) return { code: codeOf(body.code, 'refused'), message: words(body.message)! };
  if (status !== 200) {
    const said = isObj(body) ? words(body.error) : null;
    return { code: `http-${status}`, message: `The office refused the request (HTTP ${status}${said ? `: ${said}` : ''}).` };
  }
  return null;
}

/** The exact body the route takes: its own keys, only those given. No `kind`, desk or cleanup, ever. */
export function hireBody(c: HireCommand): Record<string, unknown> {
  const body: Record<string, unknown> = { type: 'worker.hire', floorId: c.floorId, brief: c.brief };
  for (const k of ['provider', 'model', 'effort', 'role', 'name', 'worktree'] as const) if (c[k] !== undefined) body[k] = c[k];
  return body;
}

/**
 * The accepted hire, read with the contract's own rules (icathos/api/protocol.ts `parseHireResult`: exact keys, a
 * bounded id, a nonblank name without control characters). The panels take only types from the API
 * (tests/panels/api-usage.test.ts), so the rules are applied here, and a test holds them equal to the contract's.
 */
export function acceptedWorker(v: unknown): { id: string; name: string } | null {
  const exact = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
  if (!isObj(v) || v.ok !== true || !exact(v, ['ok', 'worker']) || !isObj(v.worker) || !exact(v.worker, ['id', 'name'])) return null;
  const { id, name } = v.worker;
  if (typeof id !== 'string' || !/^[\w.:-]{1,64}$/.test(id)) return null;
  if (typeof name !== 'string' || !name.trim() || name.length > 512 || /[\x00-\x1f\x7f]/.test(name)) return null;
  return { id, name };
}

/** What an HTTP answer to `worker.hire` means. Pure. */
export function readHireAnswer(status: number, body: unknown): HireOutcome {
  const no = refusal(status, body);
  if (no) return { kind: 'refused', ...no };
  const worker = acceptedWorker(body);
  if (worker) return { kind: 'hired', worker };
  return { kind: 'refused', code: 'bad-answer', message: "The office's answer couldn't be read, so this can't say whether anyone was hired. Watch the map before trying again." };
}

/** What an HTTP answer to `worker.send-home` means, as the unit card's CommandResult. Pure. */
export function readSendHomeAnswer(status: number, body: unknown): CommandResult {
  const no = refusal(status, body);
  // The card shows the message, in the office's words; only the contract's own codes are kept as codes.
  if (no) return { ok: false, code: no.code === 'unknown-worker' || no.code === 'invalid' ? no.code : 'not-available', message: no.message };
  // The office's command route has no stream position: the card waits for the feed to remove the unit.
  if (isObj(body) && body.ok === true) return { ok: true, seq: 0 };
  return { ok: false, code: 'not-available', message: "The office's answer couldn't be read, so this can't say whether it was sent home. Watch the map before trying again." };
}

async function post(body: Record<string, unknown>, fetchImpl: FetchLike): Promise<{ status: number; body: unknown } | { failed: string }> {
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await fetchImpl(COMMAND_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(body) });
  } catch (e) {
    return { failed: `Couldn't reach the office (${e instanceof Error ? e.name : 'error'}). Nothing was sent.` };
  }
  try {
    return { status: res.status, body: await res.json() };
  } catch {
    return { status: res.status, body: null };
  }
}

/** Send one `worker.hire`. Never throws. */
export async function sendHire(c: HireCommand, fetchImpl: FetchLike): Promise<HireOutcome> {
  const r = await post(hireBody(c), fetchImpl);
  return 'failed' in r ? { kind: 'refused', code: 'network', message: r.failed } : readHireAnswer(r.status, r.body);
}

/** Send one `worker.send-home`: exactly `{type, workerId}` (the office keeps the worktree and branch). Never throws. */
export async function sendHome(c: Extract<Command, { type: 'worker.send-home' }>, fetchImpl: FetchLike): Promise<CommandResult> {
  const r = await post({ type: 'worker.send-home', workerId: c.workerId }, fetchImpl);
  return 'failed' in r ? { ok: false, code: 'not-available', message: r.failed } : readSendHomeAnswer(r.status, r.body);
}

/** The Hire sheet's channel for this page: the office's route (in the desktop app, through its shell). */
export function hireChannel(fetchImpl: FetchLike): HireChannel {
  return { send: (c) => sendHire(c, fetchImpl) };
}

/** The unit card's `onCommand` for the live feed: Send home goes to the office; nothing else is sent from here. */
export function commandChannel(fetchImpl: FetchLike): (c: Command) => Promise<CommandResult> {
  return async (c) =>
    c.type === 'worker.send-home'
      ? sendHome(c, fetchImpl)
      : { ok: false, code: 'not-available', message: `${c.type} isn't sent from here.` };
}
