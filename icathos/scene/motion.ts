// Reduced motion and the clock.
//
// Reduced motion follows the system setting (prefers-reduced-motion), or ?motion=reduced / ?motion=full.
// With it: units appear at their destination instead of walking, nothing bobs or hovers, and the
// needs-you pulse becomes a steady, brighter glow. States still change, because they are true.
//
// The clock is real time, or, with ?clock=manual, advanced only by the test hook, so headless
// screenshots are the same on every run.

export interface MotionPreference {
  readonly reduced: boolean;
  /** Follow changes of the system setting; returns a function that stops following. */
  onChange(fn: (reduced: boolean) => void): () => void;
  /** Stop listening to the system setting at all (teardown). */
  dispose(): void;
}

type MotionMedia = Pick<MediaQueryList, 'matches' | 'addEventListener'> & Partial<Pick<MediaQueryList, 'removeEventListener'>>;

export function motionPreference(search: string, media?: MotionMedia): MotionPreference {
  const forced = new URLSearchParams(search).get('motion');
  let reduced = forced === 'reduced' ? true : forced === 'full' ? false : Boolean(media?.matches);
  const listeners = new Set<(r: boolean) => void>();
  const onMedia = (e: MediaQueryListEvent) => {
    reduced = e.matches;
    for (const fn of listeners) fn(reduced);
  };
  const following = Boolean(!forced && media);
  if (following) media!.addEventListener('change', onMedia);
  return {
    get reduced() {
      return reduced;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    dispose() {
      listeners.clear();
      if (following) media!.removeEventListener?.('change', onMedia);
    },
  };
}

export interface Clock {
  readonly manual: boolean;
  /** Seconds since the app started. */
  now(): number;
  /** Move a manual clock on (ignored by the real one). */
  advance(ms: number): void;
}

export function createClock(manual: boolean, realNow: () => number = () => performance.now()): Clock {
  const start = realNow();
  let t = 0;
  return {
    manual,
    now: () => (manual ? t : (realNow() - start) / 1000),
    advance(ms) {
      if (manual) t += ms / 1000;
    },
  };
}
