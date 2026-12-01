// A tiny DOM builder. Text always goes in through textContent, never innerHTML, so nothing from the
// data (worker messages, task titles) can inject markup.

type Attrs = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** Set (or with null/false, remove) attributes. `class` and `text` are shortcuts. */
export function setAttrs(el: Element, attrs: Attrs): void {
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') {
      el.textContent = v === null || v === undefined ? '' : String(v);
    } else if (v === null || v === undefined || v === false) {
      el.removeAttribute(k);
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
}

/** Set text only when it changed, so screen readers and selection are not disturbed by no-op updates. */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

const SVG = 'http://www.w3.org/2000/svg';

/** The ICATHOS mark: the crystal diamond from the mockup's header. */
export function brandMark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'icp-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

let ids = 0;
/** A document-unique id for aria wiring. */
export function uid(prefix: string): string {
  ids += 1;
  return `${prefix}-${ids}`;
}

/**
 * Make a command button "not available yet" (the Chiefs' rule: a command known to be unavailable is
 * disabled, with its reason, and can't be clicked). The button gets the native `disabled` attribute,
 * so it takes no clicks, key presses or focus. Its reason goes in the tooltip and in `note`, which the
 * button points to with aria-describedby; panels with room show that note as visible text.
 */
export function markUnavailable(btn: HTMLButtonElement, reason: string | null, note: HTMLElement): void {
  if (reason) {
    btn.disabled = true;
    btn.title = reason;
    note.textContent = reason;
    btn.setAttribute('aria-describedby', note.id);
  } else {
    btn.disabled = false;
    btn.removeAttribute('title');
    btn.removeAttribute('aria-describedby');
    note.textContent = '';
  }
}

/** True when a button was marked unavailable; click handlers also return early on it. */
export function isUnavailable(btn: HTMLButtonElement): boolean {
  return btn.disabled;
}
