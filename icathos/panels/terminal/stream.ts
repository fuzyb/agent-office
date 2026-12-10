// The Terminal view's way to the office (terminals and hiring PR-F; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197):
//   - the screen: GET /api/icathos/terminal?worker=<id>, an SSE stream of `frame`, `state` and `closed` events plus
//     keepalive comments (the office's src/server/icathos-terminal.ts, fuzyb/agent-office#98). It is read with `fetch`
//     streaming, not EventSource, so `x-icathos: 1` can be sent and the request aborted when the view closes;
//   - the typing: POST /api/icathos/terminal/input `{workerId, data}`, batched for 30 ms or 1 KiB, one POST in flight,
//     at most 16 KiB queued ("typing too fast" past that), a paste in a POST of its own.
// Same origin (a path, never a URL), the page's own session; no credential is read, stored or added here. In the
// desktop app the shell forwards exactly these two routes and adds this run's desktop proof (icathos/shell/office.ts,
// fuzyb/agent-office#103). EVERY GATE IS ON THE OFFICE (owner, desktop proof, open stream, the paused rule, its own
// rate limits): what this module refuses is only what the office would refuse anyway, caught before sending.
// Every event is checked by the contract's rules (icathos/api/terminal.ts, fuzyb/agent-office#106) before the view sees
// it; frames are cells for textContent (grid.ts), never bytes to replay. Nothing is logged or kept.
import type { Run, TerminalClosed, TerminalEvent, TerminalFrame, TerminalState } from '../../api/terminal.js';

export const TERMINAL_PATH = '/api/icathos/terminal';
export const TERMINAL_INPUT_PATH = '/api/icathos/terminal/input';
/** A worker id as the stream URL carries it: literally, nothing to percent-encode (the shell's and the office's rule). */
export const WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

// ── The contract's event rules ──────────────────────────────────────────────────────────────────────────────────
// The panels take only types from the API (tests/panels/shim.test.ts), so icathos/api/terminal.ts's parseTerminalEvent
// is applied here rule for rule, and tests/panels/terminal-stream.test.ts holds the two equal on the same inputs.

/** The contract's bound (MAX_TERMINAL_EVENT): checked before any JSON is parsed. */
export const MAX_EVENT = 16 * 1024 * 1024;
const CLOSED_CODES: readonly string[] = ['gone', 'not-owner', 'desktop-only', 'expired', 'replaced', 'offline'];
const STATUSES: readonly string[] = ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const colour = (v: unknown): v is number => int(v, -1, 255) || int(v, 0x1000000, 0x1ffffff);

function frameOf(v: unknown): TerminalFrame | null {
  if (!isObj(v) || !exact(v, ['cols', 'rows', 'lines', 'full', 'cursor'])) return null;
  if (!int(v.cols, 1, 400) || !int(v.rows, 1, 200) || typeof v.full !== 'boolean' || !isObj(v.lines)) return null;
  if (!Array.isArray(v.cursor) || v.cursor.length !== 2 || !int(v.cursor[0], 0, v.cols) || !int(v.cursor[1], 0, v.rows - 1)) return null;
  const keys = Object.keys(v.lines);
  if (keys.length > v.rows || (v.full && keys.length !== v.rows)) return null;
  const lines: Record<number, Run[]> = {};
  for (const key of keys) {
    if (!/^(0|[1-9]\d{0,2})$/.test(key) || Number(key) >= v.rows) return null;
    const raw = v.lines[key];
    if (!Array.isArray(raw) || raw.length > v.cols) return null;
    const runs: Run[] = [];
    let units = 0;
    for (const r of raw) {
      if (!Array.isArray(r) || r.length !== 4 || typeof r[0] !== 'string' || !r[0].length) return null;
      units += r[0].length;
      if (units > v.cols * 32 || /[\x00-\x1f\x7f-\x9f]/.test(r[0])) return null;
      if (!colour(r[1]) || !colour(r[2]) || !int(r[3], 0, 7)) return null;
      runs.push([r[0], r[1], r[2], r[3]]);
    }
    lines[Number(key)] = runs;
  }
  return { cols: v.cols, rows: v.rows, lines, full: v.full, cursor: [v.cursor[0], v.cursor[1]] };
}

function stateOf(v: unknown): TerminalState | null {
  if (!isObj(v) || !exact(v, ['status', 'kind', 'paused', 'name', 'modes'])) return null;
  if (!STATUSES.includes(v.status as string)) return null;
  if (v.kind !== 'agent' && v.kind !== 'shell') return null;
  if (typeof v.paused !== 'boolean' || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 512 || /[\x00-\x1f\x7f]/.test(v.name)) return null;
  if (!isObj(v.modes) || !exact(v.modes, ['applicationCursor', 'bracketedPaste']) || typeof v.modes.applicationCursor !== 'boolean' || typeof v.modes.bracketedPaste !== 'boolean') return null;
  return { status: v.status as TerminalState['status'], kind: v.kind, paused: v.paused, name: v.name,
    modes: { applicationCursor: v.modes.applicationCursor, bracketedPaste: v.modes.bracketedPaste } };
}

/** An SSE event as the contract reads it (parseTerminalEvent), or null: unknown events and keepalives are ignored. */
export function readTerminalEvent(event: string, data: string): TerminalEvent | null {
  if (!['frame', 'state', 'closed'].includes(event) || typeof data !== 'string' || data.length > MAX_EVENT) return null;
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (event === 'frame') {
    const frame = frameOf(v);
    return frame ? { type: 'frame', frame } : null;
  }
  if (event === 'state') {
    const state = stateOf(v);
    return state ? { type: 'state', state } : null;
  }
  return isObj(v) && exact(v, ['code']) && CLOSED_CODES.includes(v.code as string) ? { type: 'closed', closed: { code: v.code as TerminalClosed['code'] } } : null;
}

// ── SSE parsing ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface SseParser {
  /** The next piece of the body, as text (split anywhere: mid-line, mid-CRLF). */
  push(chunk: string): void;
}

/**
 * An SSE parser (the WHATWG event-stream rules this stream needs): lines end in CRLF, LF or CR, even when a CRLF is
 * split across chunks; `:` lines are comments (the office's keepalives); `event:` names the event and `data:` lines
 * are joined with LF; a blank line dispatches. An event bigger than `max` UTF-16 units (its data and the line being
 * read) is dropped whole, without being kept, and parsing picks up at the next one.
 */
export function createSseParser(onEvent: (event: string, data: string) => void, max = MAX_EVENT): SseParser {
  let line = '';
  let lineLen = 0; // counted even while dropping, so a blank line (an event's end) is still seen
  let event = '';
  let data: string[] = [];
  let size = 0;
  let dropping = false;
  let afterCr = false;
  const reset = () => {
    event = '';
    data = [];
    size = 0;
  };
  const endLine = () => {
    const l = line;
    const blank = lineLen === 0;
    line = '';
    lineLen = 0;
    if (blank) {
      if (!dropping && data.length) onEvent(event || 'message', data.join('\n'));
      dropping = false;
      reset();
      return;
    }
    if (dropping || l.startsWith(':')) return;
    const colon = l.indexOf(':');
    const field = colon < 0 ? l : l.slice(0, colon);
    let value = colon < 0 ? '' : l.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') {
      size += value.length + 1;
      if (size > max) {
        dropping = true;
        reset();
      } else data.push(value);
    }
    // `id` and `retry` mean nothing here: the view reconnects only on `expired`, on its own terms.
  };
  return {
    push(chunk) {
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk.charCodeAt(i);
        if (c === 10 && afterCr) {
          // the LF of a CRLF whose CR ended the line already (maybe in the last chunk)
          afterCr = false;
          start = i + 1;
          continue;
        }
        afterCr = false;
        if (c !== 10 && c !== 13) continue;
        if (!dropping) line += chunk.slice(start, i);
        lineLen += i - start;
        start = i + 1;
        afterCr = c === 13;
        endLine();
      }
      if (start < chunk.length) {
        if (!dropping) line += chunk.slice(start);
        lineLen += chunk.length - start;
      }
      // A line that alone is over the cap: drop the event it belongs to, keep nothing of it.
      if (!dropping && line.length + size > max) {
        dropping = true;
        line = '';
        reset();
      }
    },
  };
}

// ── The stream ──────────────────────────────────────────────────────────────────────────────────────────────────

export type StreamFetch = (url: string, init: {
  method: 'GET'; credentials: 'same-origin'; cache: 'no-store'; signal: AbortSignal; headers: Record<string, string>;
}) => Promise<{ status: number; body: ReadableStream<Uint8Array> | null; text(): Promise<string> }>;

/** Why the stream stopped, for the view to say. */
export type StreamEnd =
  /** The office's own `closed` event (an `expired` one only when reconnecting didn't help). */
  | { kind: 'closed'; code: TerminalClosed['code'] }
  /** The office refused to open it, in its own words. */
  | { kind: 'refused'; message: string }
  /** The connection ended without a `closed` event, or couldn't be made. */
  | { kind: 'lost'; message: string };

export interface StreamOptions {
  workerId: string;
  fetch: StreamFetch;
  onEvent(e: TerminalEvent): void;
  onEnd(end: StreamEnd): void;
  /** An `expired` stream reopened by itself (the view says "reconnecting"). */
  onReconnect?(): void;
  /** The clock, for the reconnect guard. */
  now?: () => number;
}

export interface TerminalStream {
  /** Stop: abort the fetch (the office then ends the stream and unregisters it). Nothing more is reported. */
  close(): void;
}

export const LOST = 'The office stopped sending this terminal. Close it and open it again.';
export const NO_OFFICE_TERMINAL = "Couldn't reach the office, so there is no screen to show.";
/** An `expired` stream reconnects by itself, unless it had been open less than this (then something's wrong). */
export const RECONNECT_MIN_MS = 5_000;

/** The office's words from a refusal body, or a plain description of the status. */
export function refusalMessage(status: number, text: string): string {
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const o = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const said = typeof o.message === 'string' && o.message.trim() ? o.message : typeof o.error === 'string' && o.error.trim() ? o.error : null;
  if (status === 502 || status === 503) return NO_OFFICE_TERMINAL;
  return said ? said.trim().replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500) : `The office refused to open this terminal (HTTP ${status}).`;
}

/** Open the stream. An `expired` closing reopens it by itself, re-running every gate on the office. */
export function openTerminalStream(opts: StreamOptions): TerminalStream {
  const now = opts.now ?? (() => Date.now());
  let controller: AbortController | null = null;
  let stopped = false;
  const finish = (end: StreamEnd) => {
    if (stopped) return;
    stopped = true;
    controller?.abort();
    opts.onEnd(end);
  };
  if (!WORKER_ID.test(opts.workerId)) {
    finish({ kind: 'refused', message: 'That worker id cannot open a terminal.' });
    return { close() {} };
  }

  async function connect(): Promise<void> {
    const c = new AbortController();
    controller = c;
    const opened = now();
    let res: Awaited<ReturnType<StreamFetch>>;
    try {
      res = await opts.fetch(`${TERMINAL_PATH}?worker=${opts.workerId}`, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: c.signal,
        headers: { accept: 'text/event-stream', 'x-icathos': '1' },
      });
    } catch {
      return finish({ kind: 'lost', message: NO_OFFICE_TERMINAL });
    }
    if (stopped || c.signal.aborted) return;
    if (res.status !== 200 || !res.body) {
      let text = '';
      try {
        text = (await res.text()).slice(0, 8192);
      } catch {
        text = '';
      }
      return finish({ kind: 'refused', message: refusalMessage(res.status, text) });
    }
    let closed: TerminalClosed['code'] | null = null;
    const parser = createSseParser((event, data) => {
      if (closed || stopped) return;
      const e = readTerminalEvent(event, data);
      if (!e) return; // keepalives, unknown events and anything malformed are ignored
      if (e.type === 'closed') closed = e.closed.code;
      else opts.onEvent(e);
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (!closed && !stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch {
      // aborted, or the connection dropped: said below
    }
    try {
      await reader.cancel();
    } catch {
      // already done
    }
    if (stopped) return;
    if (closed === 'expired' && now() - opened >= RECONNECT_MIN_MS) {
      opts.onReconnect?.();
      return connect();
    }
    finish(closed ? { kind: 'closed', code: closed } : { kind: 'lost', message: LOST });
  }
  void connect();
  return {
    close() {
      stopped = true;
      controller?.abort();
    },
  };
}

// ── Typing ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const BATCH_MS = 30;
export const BATCH_MAX = 1024;
export const QUEUE_MAX = 16 * 1024;
export const TYPING_TOO_FAST = 'Typing too fast: the office has not caught up, so the last keys were dropped.';

export type InputFetch = (url: string, init: {
  method: 'POST'; credentials: 'same-origin'; headers: Record<string, string>; body: string; signal: AbortSignal;
}) => Promise<{ status: number; text(): Promise<string> }>;

type Delay = (fn: () => void, ms: number) => () => void;
const timer: Delay = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

export interface InputOptions {
  workerId: string;
  fetch: InputFetch;
  /** Something wasn't typed: the office's refusal in its own words, or "typing too fast". */
  onProblem(message: string): void;
  delay?: Delay;
}

export interface TerminalInput {
  /** Queue keys (batched). False when they were dropped (the queue is full). */
  type(data: string): boolean;
  /** Queue an already-encoded paste (keys.ts `encodePaste`): sent in one POST of its own, never split or merged. */
  paste(data: string): boolean;
  /** Send what's queued now (Stop turn). */
  flush(): void;
  /** Units queued and not yet sent. */
  readonly queued: number;
  /** Abort the POST in flight and drop the queue. */
  close(): void;
}

/** Batched typing: 30 ms or 1 KiB per POST, one POST in flight, at most 16 KiB queued. */
export function createTerminalInput(opts: InputOptions): TerminalInput {
  const delay = opts.delay ?? timer;
  const queue: { data: string; solid: boolean }[] = [];
  let queued = 0;
  let inFlight: AbortController | null = null;
  let cancel: (() => void) | null = null;
  let closed = false;

  const add = (data: string, solid: boolean): boolean => {
    if (closed || !data) return false;
    if (queued + data.length > QUEUE_MAX) {
      opts.onProblem(TYPING_TOO_FAST);
      return false;
    }
    queue.push({ data, solid });
    queued += data.length;
    if (solid || queued >= BATCH_MAX) send();
    else if (!cancel && !inFlight) cancel = delay(send, BATCH_MS);
    return true;
  };

  /** The next POST's data: a paste alone, or keys up to 1 KiB (a key's sequence is never split). */
  const take = (): string => {
    const first = queue[0];
    if (first.solid) {
      queue.shift();
      queued -= first.data.length;
      return first.data;
    }
    let out = '';
    while (queue.length && !queue[0].solid && (out === '' || out.length + queue[0].data.length <= BATCH_MAX)) {
      const k = queue.shift()!;
      queued -= k.data.length;
      out += k.data;
    }
    return out;
  };

  function send(): void {
    cancel?.();
    cancel = null;
    if (closed || inFlight || !queue.length) return;
    const data = take();
    const c = new AbortController();
    inFlight = c;
    void (async () => {
      let problem: string | null = null;
      try {
        const res = await opts.fetch(TERMINAL_INPUT_PATH, {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' },
          body: JSON.stringify({ workerId: opts.workerId, data }), signal: c.signal,
        });
        if (res.status !== 204 && res.status !== 200) {
          let text = '';
          try {
            text = (await res.text()).slice(0, 8192);
          } catch {
            text = '';
          }
          problem = `Not typed: ${inputRefusal(res.status, text)}`;
        }
      } catch {
        problem = c.signal.aborted ? null : "Not typed: couldn't reach the office.";
      }
      if (inFlight === c) inFlight = null;
      if (closed) return;
      if (problem) {
        // What follows was typed after something the office refused: drop it rather than type it out of order.
        queue.length = 0;
        queued = 0;
        opts.onProblem(problem);
        return;
      }
      if (queue.length) send();
    })();
  }

  return {
    type: (data) => add(data, false),
    paste: (data) => add(data, true),
    flush: send,
    get queued() {
      return queued;
    },
    close() {
      closed = true;
      cancel?.();
      cancel = null;
      inFlight?.abort();
      inFlight = null;
      queue.length = 0;
      queued = 0;
    },
  };
}

/** The office's words for a refused POST. */
export function inputRefusal(status: number, text: string): string {
  if (status === 413) return 'too much at once.';
  if (status === 502 || status === 503) return "couldn't reach the office.";
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const o = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const said = typeof o.message === 'string' && o.message.trim() ? o.message : typeof o.error === 'string' && o.error.trim() ? o.error : null;
  return said ? said.trim().replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500) : `the office refused it (HTTP ${status}).`;
}
