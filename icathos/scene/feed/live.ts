// The map's LIVE feed: Agent Office's read-only observer (`GET /api/observer`, Server-Sent Events, same origin and
// session), turned into the Icathos read model by the Backend desk's LiveAdapter (icathos/server/live-adapter.ts),
// and read by one ClientStore exactly as the fixture feed is (feed/source.ts). Nothing here decides a state: the
// office's hooks do, and the adapter maps them. Unknowns stay unknown (the adapter has no titles, progress,
// messages or unread limits to give).
//
// The link to the office:
//   - every SSE frame goes to `adapter.ingest(event, data)`;
//   - 'resync' (a gap, or another observer epoch): reconnect at once WITHOUT resuming, for a fresh snapshot;
//   - 'invalid' (malformed): dropped and counted; a later gap brings a resync anyway;
//   - the stream ends or fails: reconnect after a capped backoff, resuming at `adapter.observerResume()`.
// The browser's EventSource isn't used: it reconnects on its own with the first URL (a stale ?resume=), and it
// can't read the shell's icathos:// scheme. A fetch with a streamed body does both.
//
// The status shown is never 'live' while the link is down: 'connecting' until the office first answers,
// 'resyncing' while reconnecting; with the link up, it is the ClientStore's own.
//
// The same frames also go to the Backend desk's LiveApprovalsAdapter (icathos/server/live-approvals.ts, S4-M5): the
// API v2 approvals stream the panels' Approvals tray reads. Its cursor follows the same observer seq; a resync it
// asks for reconnects the link for a fresh snapshot, as the v1 adapter's does.
//
// And to the LiveUpdateAdapter (icathos/server/live-update.ts, the one-click launcher's L7): Update & restart's state,
// which the panels' Update screen reads. The same: same seq, and a resync it asks for reconnects the link.
import { ClientStore, type SyncStatus } from '../../api/client.js';
import type { ReadonlyEnvelope, ReadonlySnapshot } from '../../api/events.js';
import type { ClientMessage, ServerMessage } from '../../api/protocol.js';
import { handleClientMessage } from '../../server/adapter.js';
import { LiveAdapter } from '../../server/live-adapter.js';
import { LiveApprovalsAdapter } from '../../server/live-approvals.js';
import { LiveUpdateAdapter } from '../../server/live-update.js';
import type { ObsUpdate } from '../../server/observer-wire.js';
import type { ReadonlyApprovalsSnapshot } from '../../api/approvals.js';
import type { ChangeKind, FeedSource } from './source.js';
import { createSseParser } from './sse.js';

export const OBSERVER_PATH = '/api/observer';

export interface LiveFeedOptions {
  /** Where the office is: '' (the default) is this page's own origin (the shell and the dev proxy serve it there). */
  base?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** The owner's time zone, for "today" (defaults to this machine's). */
  timeZone?: string;
  retryMinMs?: number;
  retryMaxMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export type LinkState = 'connecting' | 'open' | 'down';

export interface LiveFeedSource extends FeedSource {
  readonly mode: 'live';
  readonly adapter: LiveAdapter;
  /** The approvals stream's adapter, fed the same frames. */
  readonly approvalsAdapter: LiveApprovalsAdapter;
  /** Update & restart's adapter, fed the same frames. */
  readonly updateAdapter: LiveUpdateAdapter;
  /**
   * Update & restart's state: `known` once a snapshot has arrived; `update` null when this office has no update
   * service (it wasn't started by the Icathos launcher). Only the live feed has this.
   */
  readonly update: { state(): { known: boolean; update: ObsUpdate | null }; subscribe(fn: () => void): () => void };
  readonly link: LinkState;
  /** Counters for tests and the evidence log: connections made, frames read, malformed frames, resyncs asked. */
  readonly stats: { connects: number; frames: number; invalid: number; resyncs: number };
}

class Resync extends Error {}

export function createLiveFeedSource(opts: LiveFeedOptions = {}): LiveFeedSource {
  const base = opts.base ?? '';
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const now = opts.now ?? (() => Date.now());
  const timeZone = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const retryMin = opts.retryMinMs ?? 1000;
  const retryMax = opts.retryMaxMs ?? 15_000;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));

  const adapter = new LiveAdapter({ now, timeZone });
  const approvalsAdapter = new LiveApprovalsAdapter({ epoch: `renderer-approvals-${now()}`, now });
  const approvalsListeners = new Set<(s: ReadonlyApprovalsSnapshot) => void>();
  const notifyApprovals = () => {
    if (disposed) return;
    const s = approvalsAdapter.approvalsSnapshot();
    for (const fn of [...approvalsListeners]) fn(s);
  };
  approvalsAdapter.subscribeApprovals(notifyApprovals, notifyApprovals);
  const updateAdapter = new LiveUpdateAdapter();
  const stats = { connects: 0, frames: 0, invalid: 0, resyncs: 0 };
  const listeners = new Set<(s: ReadonlySnapshot | null, st: SyncStatus, k: ChangeKind) => void>();
  let link: LinkState = 'connecting';
  let everOpen = false;
  let disposed = false;
  let started = false;
  let forceSnapshot = true;
  let backoff = retryMin;
  let ctl: AbortController | null = null;
  let timer: unknown = null;
  let lastAdapterTick = 0;
  let delivering: ChangeKind = 'status';

  const status = (): SyncStatus => (link !== 'open' ? (everOpen ? 'resyncing' : 'connecting') : store.status);
  // nothing to show until the office first answers (the adapter's own blank start is not the office's state)
  const state = (): ReadonlySnapshot | null => (everOpen ? store.state : null);
  const notify = (kind: ChangeKind) => {
    for (const fn of [...listeners]) fn(state(), status(), kind);
  };
  const deliver = (msg: ServerMessage) => {
    if (disposed) return;
    delivering = msg.type === 'snapshot' ? 'snapshot' : msg.type === 'resumed' || msg.type === 'events' ? 'events' : 'status';
    store.receive(msg);
    delivering = 'status';
  };
  const store: ClientStore = new ClientStore({
    send: (msg: ClientMessage) => {
      // snapshot-only recovery on the store's side too, keeping its hello id (as the fixture feed does)
      const out: ClientMessage = msg.type === 'hello' ? { ...msg, resume: null } : msg;
      const replies = handleClientMessage(adapter, out);
      queueMicrotask(() => replies.forEach(deliver));
    },
    onChange: () => notify(delivering),
  });
  adapter.subscribe((env: ReadonlyEnvelope) => deliver({ type: 'events', events: [env] }));

  const setLink = (next: LinkState) => {
    if (link === next) return;
    link = next;
    if (next === 'open') {
      everOpen = true;
      backoff = retryMin;
    }
    notify('status');
  };

  const reconnect = (delay: number) => {
    if (disposed) return;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void open();
    }, delay);
  };

  const open = async (): Promise<void> => {
    if (disposed) return;
    const resume = forceSnapshot ? null : adapter.observerResume();
    forceSnapshot = false;
    const c = new AbortController();
    ctl = c;
    stats.connects++;
    let resync = false;
    try {
      const url = `${base}${OBSERVER_PATH}${resume ? `?resume=${encodeURIComponent(resume)}` : ''}`;
      const res = await doFetch(url, { signal: c.signal, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'text/event-stream' } });
      if (!res.ok || !res.body) throw new Error(`the observer answered ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parse = createSseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done || disposed) break;
        for (const frame of parse(decoder.decode(value, { stream: true }))) {
          stats.frames++;
          let data: unknown;
          try {
            data = JSON.parse(frame.data);
          } catch {
            stats.invalid++;
            continue;
          }
          const result = adapter.ingest(frame.event, data);
          if (result === 'invalid') {
            stats.invalid++;
            continue;
          }
          if (result === 'resync') throw new Resync();
          // the approvals stream reads the same frame; a gap it sees asks for a fresh snapshot too
          if (approvalsAdapter.ingest(frame.event, data) === 'resync') throw new Resync();
          // and so does Update & restart's
          if (updateAdapter.ingest(frame.event, data) === 'resync') throw new Resync();
          setLink('open');
        }
      }
    } catch (err) {
      resync = err instanceof Resync;
    } finally {
      c.abort();
    }
    if (disposed || ctl !== c) return;
    ctl = null;
    if (resync) {
      // a gap or a new observer: a fresh snapshot, now
      stats.resyncs++;
      forceSnapshot = true;
      setLink('down');
      reconnect(0);
      return;
    }
    setLink('down');
    reconnect(backoff);
    backoff = Math.min(backoff * 2, retryMax);
  };

  const source: LiveFeedSource = {
    mode: 'live',
    store,
    adapter,
    approvalsAdapter,
    approvals: {
      get state() {
        return approvalsAdapter.approvalsSnapshot();
      },
      subscribe(fn) {
        approvalsListeners.add(fn);
        return () => void approvalsListeners.delete(fn);
      },
    },
    updateAdapter,
    update: {
      state: () => ({ known: updateAdapter.known(), update: updateAdapter.state() }),
      subscribe(fn) {
        return updateAdapter.subscribe(() => {
          if (!disposed) fn();
        });
      },
    },
    stats,
    get link() {
      return link;
    },
    get status() {
      return status();
    },
    get state() {
      return state();
    },
    tick(ms) {
      if (disposed) return;
      if (!started) {
        started = true;
        store.connect();
        void open();
      }
      // today's share after midnight: the adapter emits only on a change
      if (ms - lastAdapterTick >= 60_000) {
        lastAdapterTick = ms;
        adapter.tick();
      }
    },
    now,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    injectGap(ahead = 2) {
      const s = store.state;
      if (!s || !s.usage[0]) return;
      deliver({ type: 'events', events: [{ epoch: s.epoch, seq: s.seq + ahead, at: new Date(now()).toISOString(), event: { type: 'usage.updated', usage: s.usage[0] } }] });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      ctl?.abort();
      ctl = null;
      listeners.clear();
      approvalsListeners.clear();
      updateAdapter.clear();
    },
  };
  return source;
}
