/** How workers look, which U goes round (see index.ts): pure, so the tests can use it. */

/** The classic little Claude workers, Icathos units, or Icathos units in lite mode. */
export type Look = 'classic' | 'units' | 'lite';
export const LOOKS: readonly Look[] = ['classic', 'units', 'lite'];

/** The look after `look`, as U goes round them. */
export function nextLook(look: Look): Look {
  return LOOKS[(LOOKS.indexOf(look) + 1) % LOOKS.length];
}

/** A look read back from storage, or the classic one for anything else (nothing stored, or an old value). */
export function parseLook(v: string | null): Look {
  return LOOKS.includes(v as Look) ? (v as Look) : 'classic';
}

/** A look chosen in this browser, or null when none is (nothing stored, or an old value): then it follows the map. */
export function savedLook(v: string | null): Look | null {
  return LOOKS.includes(v as Look) ? (v as Look) : null;
}

/** How workers look: as chosen here, else Icathos units on the Icathos map and the classic workers elsewhere. */
export function lookFor(saved: Look | null, onIcathos: boolean): Look {
  return saved ?? (onIcathos ? 'units' : 'classic');
}
