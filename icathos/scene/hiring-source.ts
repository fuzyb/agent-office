// The Hire sheet's source for the app page (terminals and hiring PR-E): the labelled fixture, or the live office's
// GET /api/icathos/hiring (owner only), read through the page's own session (in the desktop app, the shell's literal
// GET forward). The read itself is the panels' (worker-client.ts `readHiring`), handed in by app.ts, so this module
// imports nothing from the panels (the scene uses them only through app.ts and connect.ts).
//
// Only the live source says `live: true`, and only that one is given a command channel (panels.ts, the
// fuzyb/agent-office#93 rule). The fixture source never reads anything and never sends anything.

/** What the panels take (panels.ts `HiringSource`), for any read shape `T`. */
export interface HiringSourceOf<T> {
  state(): T;
  subscribe(fn: () => void): () => void;
  refresh(): void;
  live: boolean;
}

export interface LiveHiringSource<T> extends HiringSourceOf<T> {
  live: true;
  start(): void;
  dispose(): void;
}

type Delay = (fn: () => void, ms: number) => () => void;
const timer: Delay = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/** How often the live read is repeated while the app is open (seats and the worker count change). */
export const HIRING_REFRESH_MS = 60_000;

/** The live source: reads now, then every minute, and again whenever asked; one read at a time; aborted on dispose. */
export function createHiringSource<T>(read: (signal: AbortSignal) => Promise<T>, initial: T, delay: Delay = timer): LiveHiringSource<T> {
  let state = initial;
  let running = false;
  let disposed = false;
  let pending = false;
  let again = false;
  let cancel = () => {};
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();
  const refresh = async (): Promise<void> => {
    if (disposed) return;
    if (pending) {
      again = true; // asked while reading: read once more after this one, for the newest seats
      return;
    }
    pending = true;
    cancel();
    controller = new AbortController();
    let next: T;
    try {
      next = await read(controller.signal);
    } finally {
      pending = false;
      controller = null;
    }
    if (disposed) return;
    state = next;
    for (const fn of listeners) fn();
    if (again) {
      again = false;
      void refresh();
    } else if (running) cancel = delay(() => void refresh(), HIRING_REFRESH_MS);
  };
  return {
    live: true,
    state: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    refresh: () => void refresh(),
    start() {
      if (running || disposed) return;
      running = true;
      void refresh();
    },
    dispose() {
      disposed = true;
      running = false;
      cancel();
      controller?.abort();
      listeners.clear();
    },
  };
}

/** The labelled fixture's source: a fixed state, never read again, and `live: false` (nothing is sent). */
export function fixtureHiringSource<T>(state: T): HiringSourceOf<T> {
  return { live: false, state: () => state, subscribe: () => () => {}, refresh: () => {} };
}

/** One app mount owns the live source's refresh loop and its cancellation. */
export function connectHiringSource(source: HiringSourceOf<unknown> | LiveHiringSource<unknown>): () => void {
  if (!('start' in source)) return () => {};
  source.start();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    source.dispose();
  };
}
