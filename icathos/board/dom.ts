// A tiny DOM builder for the board. Text always goes in through textContent, never innerHTML, so
// nothing from the feed (task titles, blocker text) can inject markup.

type Attrs = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** Set (or with null/false, remove) attributes. */
export function setAttrs(el: Element, attrs: Attrs): void {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) el.removeAttribute(k);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

/** Set text only when it changed. */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/**
 * A command known to be unavailable is disabled, with its reason, and can't be clicked (the Chiefs'
 * rule): the native `disabled` attribute, the reason in the tooltip and in `note` (described-by).
 */
export function markUnavailable(btn: HTMLButtonElement, reason: string | null, note: HTMLElement): void {
  btn.disabled = reason !== null;
  if (reason) {
    btn.title = reason;
    btn.setAttribute('aria-describedby', note.id);
  } else {
    btn.removeAttribute('title');
    btn.removeAttribute('aria-describedby');
  }
  note.textContent = reason ?? '';
}

let ids = 0;
export function uid(prefix: string): string {
  ids += 1;
  return `${prefix}-${ids}`;
}
