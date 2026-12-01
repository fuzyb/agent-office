/*
 * Which worker the Icathos HUD's selected-desk panel shows, picked in its desks list. It's the HUD's
 * own choice, for looking: picking a desk does nothing in the office. The Commander view's
 * click-to-select (I1) can pick one here too (selectWorker), and the panel follows.
 */

let picked: string | null = null;
const listeners = new Set<() => void>();

/** The worker picked, if one was (it may have gone since: see selectedOf). */
export function pickedWorker(): string | null {
  return picked;
}

/** Shows `id`'s desk in the selected-desk panel (null: back to the default, see selectedOf). */
export function selectWorker(id: string | null) {
  if (id === picked) return;
  picked = id;
  for (const f of listeners) f();
}

/** Calls `f` whenever the pick changes; returns how to stop. */
export function onSelect(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
