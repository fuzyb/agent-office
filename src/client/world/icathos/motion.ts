/*
 * Icathos's two switches for lighter drawing, read where the map moves things (world/icathos/index.ts):
 *
 * - Reduced motion: the system's "reduce motion" setting (prefers-reduced-motion). Nothing on the map
 *   bobs, spins or pulses; things stand still where they'd rest.
 * - Lite: this browser's own switch, `localStorage['agent-office.icathos.lite'] = '1'` (or `?icathos=lite`
 *   in the address). Everything reduced motion stops, stops, and nothing on the map casts a shadow.
 *
 * The ambient effects follow both too (effectsMode). Both are looked at again every second or so, so flipping either takes effect without a reload
 * (shadows on the next time the map is built).
 */

export const LITE_KEY = 'agent-office.icathos.lite';

const reduce = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

/** Whether this browser asked for Icathos lite. */
export function icathosLite(): boolean {
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('icathos') === 'lite') return true;
    return localStorage.getItem(LITE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Turns Icathos lite on or off in this browser (for a settings toggle, or the console). */
export function setIcathosLite(on: boolean) {
  try {
    if (on) localStorage.setItem(LITE_KEY, '1');
    else localStorage.removeItem(LITE_KEY);
  } catch {
    // storage blocked: it stays as it was
  }
}

let checkedAt = -Infinity;
let still = false;

/** Whether the map should hold still (reduced motion, or lite): checked at most once a second. */
export function holdStill(now = performance.now()): boolean {
  if (now - checkedAt > 1000) {
    checkedAt = now;
    still = !!reduce?.matches || icathosLite();
  }
  return still;
}

let liteAt = -Infinity;
let liteNow = false;

/** Whether Icathos lite is on (see icathosLite): checked at most once a second, for what asks every frame. */
export function icathosLiteNow(now = performance.now()): boolean {
  if (now - liteAt > 1000) {
    liteAt = now;
    liteNow = icathosLite();
  }
  return liteNow;
}

/**
 * How much of the map's ambient effects to show (world/icathos/effects.ts): all of them, moving; in lite,
 * only the still ones (the sky and the islands' rim light); with reduced motion, none.
 */
export type EffectsMode = 'full' | 'lite' | 'off';

let effectsAt = -Infinity;
let effects: EffectsMode = 'full';

/** The effects' mode now: checked at most once a second, like holdStill. */
export function effectsMode(now = performance.now()): EffectsMode {
  if (now - effectsAt > 1000) {
    effectsAt = now;
    effects = reduce?.matches ? 'off' : icathosLite() ? 'lite' : 'full';
  }
  return effects;
}
