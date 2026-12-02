// The renderer's `app.ready` (icathos/docs/stage4-plan.md §3.2: "the renderer sends `app.ready` over IPC after its
// first live snapshot"). The launcher stub's health gate waits for it (S4-U2): the shell writes ICATHOS_APP_READY on
// its stdout when it arrives (icathos/shell/ipc.ts).
//
// Sent once, when the feed is the office's (live mode), its status is exactly `live`, and it has a snapshot: the map
// and the panels are showing the office's own state. The fixture feed never sends it (sample data isn't the office
// answering). Outside the desktop shell there is no `window.icathos.appReady`, and nothing is sent.
import type { FeedSource } from './feed/source.js';

/** What `watchAppReady` reads of the feed. */
export type ReadyFeed = Pick<FeedSource, 'mode' | 'status' | 'state' | 'subscribe'>;

/**
 * Call `send` once, the first time the feed shows a live snapshot of the office. Returns a function that stops
 * watching (it stops by itself once sent).
 */
export function watchAppReady(feed: ReadyFeed, send: () => void): () => void {
  let done = false;
  let stop: () => void = () => undefined;
  const check = () => {
    if (done || feed.mode !== 'live' || feed.status !== 'live' || feed.state === null) return;
    done = true;
    stop();
    send();
  };
  stop = feed.subscribe(() => check());
  check();
  return () => {
    done = true;
    stop();
  };
}

/** The desktop shell's `app.ready` door (its preload), or null in a browser. */
export function shellAppReady(w: unknown): (() => void) | null {
  const icathos = w && typeof w === 'object' ? (w as { icathos?: { appReady?: unknown } }).icathos : undefined;
  const f = icathos && typeof icathos === 'object' ? icathos.appReady : undefined;
  return typeof f === 'function' ? () => void (f as () => Promise<unknown>).call(icathos) : null;
}
