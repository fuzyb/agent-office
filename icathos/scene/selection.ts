// The selection seam between the map and the panels. The map owns which unit is selected; anyone may read it
// or ask for a change, without importing Scene code, through two DOM events on the element the scene is
// mounted in (they bubble, so listening on `document` works too):
//
//   icathos:selection       map → everyone   detail { unitId: string | null, source }
//                           fired whenever the selection changes: a click on a unit or its label, a request
//                           below, the opening default, or the selected unit leaving (unitId becomes null)
//   icathos:select-request  anyone → map     detail { unitId: string | null }
//                           ask the map to select a unit (or clear it); it does so only if the unit is on the
//                           map and not leaving, and then fires icathos:selection
//
// Units are identified by the feed's worker id. Pure apart from EventTarget, so it is tested in Node.

export const SELECTION_EVENT = 'icathos:selection';
export const SELECT_REQUEST_EVENT = 'icathos:select-request';

export type SelectionSource = 'map' | 'label' | 'request' | 'opening' | 'left';

export interface SelectionDetail {
  unitId: string | null;
  source: SelectionSource;
}

export interface SelectRequestDetail {
  unitId: string | null;
}

/** Ask the map to select a unit (or clear it with null): what a panel does, with no Scene import needed. */
export function requestSelection(target: EventTarget, unitId: string | null): void {
  target.dispatchEvent(new CustomEvent<SelectRequestDetail>(SELECT_REQUEST_EVENT, { detail: { unitId }, bubbles: true }));
}

export interface Selection {
  readonly current: string | null;
  /** Change the selection (after the map has validated it) and announce it if it changed. */
  set(unitId: string | null, source: SelectionSource): void;
  /** In-process listener (the map's own labels and rings); returns an unsubscribe function. */
  subscribe(fn: (d: SelectionDetail) => void): () => void;
  /**
   * Teardown: stop listening for requests, release every in-process listener, and make the selection inert:
   * afterwards `set` (including clearing with null) changes nothing and announces nothing, on the target or
   * to anyone, and `subscribe` adds no listener. Safe to call more than once.
   */
  dispose(): void;
}

/**
 * The selection, announced on `target`. `accept` is the map's check that a requested unit can be selected
 * (present and not leaving); a refused request changes nothing and fires nothing.
 */
export function createSelection(target: EventTarget, accept: (unitId: string) => boolean): Selection {
  let current: string | null = null;
  const listeners = new Set<(d: SelectionDetail) => void>();
  let disposed = false;
  const set = (unitId: string | null, source: SelectionSource) => {
    if (disposed || unitId === current) return;
    current = unitId;
    const detail: SelectionDetail = { unitId, source };
    for (const fn of listeners) fn(detail);
    target.dispatchEvent(new CustomEvent<SelectionDetail>(SELECTION_EVENT, { detail, bubbles: true }));
  };
  const onRequest = (e: Event) => {
    const id = (e as CustomEvent<SelectRequestDetail>).detail?.unitId;
    if (id === null) set(null, 'request');
    else if (typeof id === 'string' && accept(id)) set(id, 'request');
  };
  target.addEventListener(SELECT_REQUEST_EVENT, onRequest);
  return {
    get current() {
      return current;
    },
    set,
    subscribe(fn) {
      if (disposed) return () => false;
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      target.removeEventListener(SELECT_REQUEST_EVENT, onRequest);
      listeners.clear();
    },
  };
}
