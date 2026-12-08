// Icathos's terminal view (terminals and hiring, PR-C; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197): the
// owner watches a worker's screen and types into it from the Icathos desktop app.
//
//   GET  /api/icathos/terminal?worker=<id>   Server-Sent Events: `state`, `frame` and `closed`.
//   POST /api/icathos/terminal/input         {workerId, data}: keystrokes for a terminal this account has open.
//
// Who may (every step, and again on every tick of an open stream):
//   - the session's account is the NAMED owner. No owner named, the owner's account gone, the shared password, or any
//     other account: refused (decision H(b) option (i), decision J; D3 makes agents' terminals the owner's here too);
//   - from the desktop app on the office's own machine (`fromDesktop`: no proxy, loopback, this run's desktop proof);
//   - a shell worker also passes `shellRefusal`, at the effect.
// An open stream asks all of it again every TICK_MS, with the session itself (`auth.fromRequest`: an account revoked
// or a cookie expired ends it), and ends after LIFETIME_MS whatever happens, so the app reconnects through the
// router's own sign-in check.
//
// What is sent: the office's own screen frames (`snapshotScreen`: rows of styled text, the cursor) and the input
// modes the program asked for. Never the raw PTY bytes: escape sequences (titles, links, clipboard writes) are
// interpreted by the office's headless terminal and never reach the app. Watching changes nothing for the worker:
// it is not an attach (no viewer entry, no acknowledgement).
//
// Typing: only into a terminal this account has a stream open on; at most MAX_INPUT characters a request; a token
// bucket per account (INPUT_PER_SECOND, burst INPUT_BURST) and at most INPUT_BYTES per INPUT_WINDOW_MS, apart from
// the command route's limit so typing never crowds out Talk or Pause. A paused worker that is idle or done takes no
// input: an Enter there would start the turn Pause holds (D5). Mid-turn or at a prompt it does.
//
// Logs: the account name, the step and a refusal code, at most once a minute for each. Never the input, the screen,
// a header or the desktop proof.
import type http from 'node:http';
import type { OwnerState } from './accounts.js';
import type { Session } from './auth.js';
import type { Config } from './config.js';
import type { Run, WorkerInfo } from '../shared/protocol.js';
import { fromDesktop, OWNER_MISSING } from './http/routes/icathos-owner.js';
import { shellRefusal } from './office/shell-access.js';
import { readBody, sameOrigin, send } from './http/util.js';

export const TERMINAL_PATH = '/api/icathos/terminal';
export const TERMINAL_INPUT_PATH = '/api/icathos/terminal/input';
/** The one literal URL a stream is opened with: exactly one `worker` key, an id needing no percent-encoding. */
export const TERMINAL_URL = /^\/api\/icathos\/terminal\?worker=([A-Za-z0-9][A-Za-z0-9._:-]{0,63})$/;
export const WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export const MAX_INPUT_BODY = 8 * 1024;
export const MAX_INPUT = 4096;
export const TICK_MS = 100;
export const KEYFRAME_MS = 8_000;
export const LIFETIME_MS = 5 * 60_000;
export const MAX_STREAMS = 4;
export const OPENS_PER_MINUTE = 6;
/** Past this much unsent output, frames are skipped and the next one is sent whole. */
export const SLOW_BYTES = 256 * 1024;
export const INPUT_PER_SECOND = 30;
export const INPUT_BURST = 60;
export const INPUT_BYTES = 64 * 1024;
export const INPUT_WINDOW_MS = 10_000;

export interface ScreenFrame { cols: number; rows: number; lines: Record<number, Run[]>; full: boolean; cursor: [number, number] }
export interface TerminalModes { applicationCursor: boolean; bracketedPaste: boolean }

/** What this module uses of a floor's workers (WorkerManager). */
export interface TerminalWorkers {
  get(id: string): WorkerInfo | undefined;
  screenFrame(id: string, last: string[]): { frame: ScreenFrame | null; modes: TerminalModes } | null;
  write(id: string, data: string, by: string): void;
}

/** What this module reads from the office: no more. */
export interface TerminalCtx {
  cfg: Config;
  accounts: { readonly owner: OwnerState };
  desktopProof: { matches(presented: unknown): boolean };
  auth: { fromRequest(req: http.IncomingMessage): Session | undefined };
  workerFloor(id: string): { workers: TerminalWorkers } | undefined;
}

export type ClosedCode = 'gone' | 'not-owner' | 'desktop-only' | 'expired' | 'replaced' | 'offline';
export type InputCode = 'invalid' | 'not-owner' | 'desktop-only' | 'unknown-worker' | 'no-terminal' | 'invalid-transition' | 'not-available' | 'rate-limited';
export type Refusal = { status: number; code: 'not-owner' | 'desktop-only'; message: string };

export const NO_OWNER = "No owner account is set, so nobody can use terminals from Icathos. On the office's own machine run: agent-office accounts owner <name>.";
export const NOT_OWNER = 'Only the owner can use terminals from Icathos.';
export const GUEST = 'Only the owner can use terminals from Icathos; the shared office password is not the owner. Sign in with the owner\'s own account.';
export const DESKTOP_ONLY = "Terminals are opened from the Icathos desktop app on the office's own machine only: not a browser, a phone, a proxy or a tunnel.";

/**
 * Why this request may not use worker `w`'s terminal; null when it may. The owner rule first (so nobody else learns
 * whether a worker exists), then the desktop rule, then the shell rule for a shell.
 */
export function terminalRefusal(ctx: TerminalCtx, accountId: string | undefined, req: http.IncomingMessage, w?: WorkerInfo): Refusal | null {
  const owner = ctx.accounts.owner;
  if (owner.kind === 'missing') return { status: 403, code: 'not-owner', message: OWNER_MISSING };
  if (owner.kind === 'none') return { status: 403, code: 'not-owner', message: NO_OWNER };
  if (accountId === undefined) return { status: 403, code: 'not-owner', message: GUEST };
  if (accountId !== owner.id) return { status: 403, code: 'not-owner', message: NOT_OWNER };
  if (!fromDesktop(req, ctx.cfg.trustProxy, ctx.desktopProof)) return { status: 403, code: 'desktop-only', message: DESKTOP_ONLY };
  if (w?.kind === 'shell') {
    const no = shellRefusal(owner, accountId);
    if (no) return { status: 403, code: 'not-owner', message: no };
  }
  return null;
}

/** A terminal-input body, exactly; null for anything else. */
export function parseTerminalInput(v: unknown): { workerId: string; data: string } | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 2 || !Object.hasOwn(o, 'workerId') || !Object.hasOwn(o, 'data')) return null;
  if (typeof o.workerId !== 'string' || !WORKER_ID.test(o.workerId)) return null;
  if (typeof o.data !== 'string' || o.data.length < 1 || o.data.length > MAX_INPUT) return null;
  // No lone surrogate: it isn't text, and would reach the terminal as a replacement character at best.
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(o.data)) return null;
  return { workerId: o.workerId, data: o.data };
}

/** One open stream, as the registry knows it. */
export interface OpenStream { close(code: ClosedCode): void }

/** The open streams, stream opens and input budget of each account. In memory; an office restart ends them all. */
export class TerminalStreams {
  #open = new Map<string, Map<string, OpenStream>>();
  #opens = new Map<string, number[]>();
  #tokens = new Map<string, { tokens: number; at: number }>();
  #bytes = new Map<string, { at: number; n: number }[]>();

  /** Whether `account` has a stream open on `worker`. */
  has(account: string, worker: string): boolean {
    return this.#open.get(account)?.has(worker) ?? false;
  }

  count(account: string): number {
    return this.#open.get(account)?.size ?? 0;
  }

  /** Why a new stream may not open now ('rate': too many opens this minute; 'full': too many open), or null. Counts the open. */
  admit(account: string, worker: string, now: number): 'rate' | 'full' | null {
    const opens = (this.#opens.get(account) ?? []).filter((t) => now - t < 60_000);
    this.#opens.set(account, opens);
    if (opens.length >= OPENS_PER_MINUTE) return 'rate';
    // A second stream on the same worker replaces the first, so it doesn't count against the cap.
    if (this.count(account) - (this.has(account, worker) ? 1 : 0) >= MAX_STREAMS) return 'full';
    opens.push(now);
    return null;
  }

  /** Registers a stream; one already open on the same worker for the same account is closed as replaced. */
  add(account: string, worker: string, s: OpenStream): void {
    const mine = this.#open.get(account) ?? new Map<string, OpenStream>();
    this.#open.set(account, mine);
    const old = mine.get(worker);
    mine.set(worker, s);
    if (old && old !== s) old.close('replaced');
  }

  /** Forgets a stream (only that one: a replacement registered since stays). */
  remove(account: string, worker: string, s: OpenStream): void {
    const mine = this.#open.get(account);
    if (mine?.get(worker) !== s) return;
    mine.delete(worker);
    if (!mine.size) this.#open.delete(account);
  }

  /** Whether `account` may send `bytes` more input now; takes it from the budget when it may. */
  inputAllowed(account: string, bytes: number, now: number): boolean {
    const b = this.#tokens.get(account) ?? { tokens: INPUT_BURST, at: now };
    b.tokens = Math.min(INPUT_BURST, b.tokens + (Math.max(0, now - b.at) * INPUT_PER_SECOND) / 1000);
    b.at = now;
    this.#tokens.set(account, b);
    const sent = (this.#bytes.get(account) ?? []).filter((x) => now - x.at < INPUT_WINDOW_MS);
    this.#bytes.set(account, sent);
    if (b.tokens < 1 || sent.reduce((n, x) => n + x.n, 0) + bytes > INPUT_BYTES) return false;
    b.tokens -= 1;
    sent.push({ at: now, n: bytes });
    return true;
  }
}

// ── Logs: the step and a code, at most once a minute each ─────────────────────────

const logged = new Map<string, number>();
function logOnce(by: string, step: string, code: string, now: number): void {
  const key = `${by}\u0000${step}\u0000${code}`;
  if (now - (logged.get(key) ?? -Infinity) < 60_000) return;
  logged.set(key, now);
  console.log(`  icathos: ${by} asked ${step}: ${code}`);
}

// ── The stream ─────────────────────────────────────────────────────────────────

export interface Clock {
  now(): number;
  /** Runs `fn` every `ms`; returns the stop. */
  every(ms: number, fn: () => void): () => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  every(ms, fn) {
    const t = setInterval(fn, ms);
    t.unref?.();
    return () => clearInterval(t);
  },
};

const hasBody = (req: http.IncomingMessage) =>
  (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'] !== undefined;

type Req = { req: http.IncomingMessage; res: http.ServerResponse; session: Session };

/** GET /api/icathos/terminal?worker=<id>: the screen of one worker, for the owner, from the desktop app. */
export function handleTerminalStream(ctx: TerminalCtx, streams: TerminalStreams, { req, res, session }: Req, clock: Clock = realClock): void {
  if (req.method !== 'GET') return send(res, 405, { error: 'GET only' });
  const m = TERMINAL_URL.exec(req.url ?? '');
  if (!m || hasBody(req)) return send(res, 400, { error: 'Open a terminal with exactly ?worker=<id>, and nothing else.' });
  if (!sameOrigin(req, ctx.cfg) || req.headers['x-icathos'] !== '1') return send(res, 403, { error: 'Forbidden' });
  const workerId = m[1];
  const account = session.account;
  const by = account?.name ?? 'Icathos';
  const floor = ctx.workerFloor(workerId);
  const w = floor?.workers.get(workerId);
  const no = terminalRefusal(ctx, account?.id, req, w);
  if (no) {
    logOnce(by, 'terminal.open', no.code, clock.now());
    return send(res, no.status, { ok: false, code: no.code, message: no.message });
  }
  if (!floor || !w || !account) return send(res, 404, { ok: false, code: 'unknown-worker', message: `No worker ${workerId}.` });
  const busy = streams.admit(account.id, workerId, clock.now());
  if (busy) {
    logOnce(by, 'terminal.open', busy, clock.now());
    return send(res, 429, { ok: false, code: 'busy', message: busy === 'rate' ? 'Too many terminals opened this minute; wait a moment.' : `At most ${MAX_STREAMS} terminals can be open at once; close one first.` });
  }
  const accountId = account.id;
  const started = clock.now();
  let keyAt = started;
  let last: string[] = [];
  let lastState = '';
  let skipped = false;
  let ended = false;
  let stop = () => {};

  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'keep-alive' });
  const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const me: OpenStream = { close: (code) => end(code) };
  function end(code?: ClosedCode): void {
    if (ended) return;
    ended = true;
    stop();
    streams.remove(accountId, workerId, me);
    if (code && !res.writableEnded) write('closed', { code });
    if (!res.writableEnded) res.end();
  }
  streams.add(accountId, workerId, me);
  logOnce(by, 'terminal.open', 'ok', started);

  const tick = () => {
    if (ended) return;
    const t = clock.now();
    const f = ctx.workerFloor(workerId);
    const now = f?.workers.get(workerId);
    if (!f || !now) return end('gone');
    // The session itself, again: an account revoked or a cookie expired since the stream opened ends it.
    if (ctx.auth.fromRequest(req)?.account?.id !== accountId) return end('not-owner');
    const still = terminalRefusal(ctx, accountId, req, now);
    if (still) return end(still.code);
    if (t - started >= LIFETIME_MS) return end('expired');
    // A slow reader: skip frames, and send the next one whole once it has caught up.
    if (res.writableLength > SLOW_BYTES) {
      skipped = true;
      return;
    }
    if (skipped || t - keyAt >= KEYFRAME_MS) {
      last = [];
      keyAt = t;
      skipped = false;
    }
    const shot = f.workers.screenFrame(workerId, last);
    if (!shot) return end('offline');
    const state = { name: now.name, kind: now.kind, status: now.status, paused: Boolean(now.paused), modes: shot.modes };
    const json = JSON.stringify(state);
    if (json !== lastState) {
      lastState = json;
      write('state', state);
    }
    // The keyframe (a whole screen every KEYFRAME_MS, changed or not) also keeps a quiet connection open.
    if (shot.frame) write('frame', shot.frame);
  };
  req.on('close', () => end());
  res.on('close', () => end());
  tick();
  if (!ended) stop = clock.every(TICK_MS, tick);
}

// ── Typing ─────────────────────────────────────────────────────────────────────

/** POST /api/icathos/terminal/input: keystrokes for a terminal the owner has open in the desktop app. */
export async function handleTerminalInput(ctx: TerminalCtx, streams: TerminalStreams, { req, res, session }: Req, now: () => number = Date.now): Promise<void> {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (req.url !== TERMINAL_INPUT_PATH) return send(res, 400, { error: 'Use the exact input URL, with no query.' });
  if (!sameOrigin(req, ctx.cfg)) return send(res, 403, { error: 'Forbidden' });
  if (!/^application\/json(\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'Send JSON' });
  if (req.headers['x-icathos'] !== '1') return send(res, 403, { error: 'Forbidden' });
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, MAX_INPUT_BODY));
  } catch (err) {
    return (err as Error).message === 'too large' ? send(res, 413, { error: 'Too large' }) : send(res, 400, { error: 'Send JSON' });
  }
  // From here to the write nothing waits, so every check below still holds at the write.
  const by = session.account?.name ?? 'Icathos';
  const refuse = (status: number, code: InputCode, message: string) => {
    logOnce(by, 'terminal.input', code, now());
    send(res, status, { ok: false, code, message });
  };
  const input = parseTerminalInput(body);
  if (!input) return refuse(400, 'invalid', `Send {"workerId", "data"} with 1 to ${MAX_INPUT} characters of text.`);
  const accountId = session.account?.id;
  const floor = ctx.workerFloor(input.workerId);
  const w = floor?.workers.get(input.workerId);
  const no = terminalRefusal(ctx, accountId, req, w);
  if (no) return refuse(no.status, no.code, no.message);
  if (!floor || !w || !accountId) return refuse(404, 'unknown-worker', `No worker ${input.workerId}.`);
  if (!streams.has(accountId, input.workerId)) return refuse(409, 'no-terminal', `Open ${w.name}'s terminal first; typing goes only to a terminal you can see.`);
  if (w.status === 'offline' || w.status === 'exited') return refuse(409, 'not-available', `${w.name} is not running; Icathos does not wake it.`);
  if (w.paused && w.status !== 'working' && w.status !== 'needs_input') return refuse(409, 'invalid-transition', `${w.name} is paused; resume it first. Nothing was typed.`);
  if (!streams.inputAllowed(accountId, Buffer.byteLength(input.data, 'utf8'), now())) return refuse(429, 'rate-limited', 'Typing too fast; nothing was typed. Wait a moment.');
  floor.workers.write(input.workerId, input.data, by);
  res.writeHead(204, { 'cache-control': 'no-store' });
  res.end();
}
