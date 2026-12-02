// Inline media and the media viewer (Stage 3, handoff item 6).
//
// - The strip: a unit's screenshots and recordings as small tiles on its card, oldest first. A file
//   the office serves (a same-origin /api/icathos/media/<id> path) shows as a thumbnail; a reference
//   without a file shows its kind and title and says the file isn't served yet. Each tile opens the
//   viewer.
// - The viewer: a dialog over the map with the file at Fit, zoom out / Fit / 100% / zoom in (buttons,
//   +, -, 0 and the mouse wheel with Ctrl), previous / next through the unit's media, and Close (or
//   Escape), which returns focus to the tile that opened it. Zoom needs a screenshot the office serves;
//   otherwise the zoom buttons are disabled with that reason. Nothing is ever loaded from anywhere
//   but the app's own origin (media-view.ts `servedUrl`).
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { NOT_SERVED, nextZoom, type MediaItemView } from './media-view.js';

export interface MediaStrip {
  el: HTMLElement;
  /** `null`: media references aren't in the feed (no source), so the strip says so. */
  update(items: MediaItemView[] | null): void;
}

export const NO_MEDIA = 'No screenshot or recording reported yet';
export const MEDIA_NOT_IN_FEED = 'Screenshots and recordings are not in the feed yet';
export const ZOOM_NEEDS_FILE = "Nothing to zoom: the office doesn't serve this file yet.";
export const ZOOM_IMAGES_ONLY = 'Zoom is for screenshots; a recording plays at its own size.';

export function createMediaStrip(open: (items: MediaItemView[], index: number, opener: HTMLElement) => void): MediaStrip {
  const el = h('div', { class: 'icp-media', 'data-media': 'none' }, NO_MEDIA);
  let key = '';
  return {
    el,
    update(items) {
      const k = items === null ? 'null' : JSON.stringify(items);
      if (k === key) return;
      // Keep focus on the same tile across an update.
      const focused = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement.dataset.mediaId : undefined;
      key = k;
      if (!items || items.length === 0) {
        setAttrs(el, { 'data-media': items === null ? 'not-in-feed' : 'none', role: null, 'aria-label': null });
        el.replaceChildren(items === null ? MEDIA_NOT_IN_FEED : NO_MEDIA);
        return;
      }
      setAttrs(el, { 'data-media': 'tiles', role: 'group', 'aria-label': 'Screenshots and recordings' });
      el.replaceChildren(
        ...items.map((m, i) => {
          const thumb = m.url && m.kind === 'image' ? h('img', { class: 'icp-thumb', src: m.url, alt: '', loading: 'lazy' }) : h('span', { class: 'icp-thumb icp-thumb-none', 'aria-hidden': 'true' }, m.kind === 'video' ? '▶' : '▣');
          const tile = h(
            'button',
            { type: 'button', class: 'icp-tile', 'data-media-id': m.id, 'aria-label': `${m.title}: ${m.caption}${m.url ? '' : ', file not served yet'}. Open the viewer.` },
            thumb,
            h('span', { class: 'icp-tile-text' }, h('span', { class: 'icp-tile-title' }, m.title), h('span', { class: 'icp-tile-cap' }, m.url ? m.caption : `${m.caption} · not served yet`)),
          );
          tile.addEventListener('click', () => open(items, i, tile));
          return tile;
        }),
      );
      if (focused) (el.querySelector(`[data-media-id="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus();
    },
  };
}

export interface MediaViewer {
  el: HTMLElement;
  open(items: MediaItemView[], index: number, opener: HTMLElement | null): void;
  close(): void;
  readonly isOpen: boolean;
}

export function createMediaViewer(): MediaViewer {
  const titleId = uid('icp-viewer-title');
  const title = h('h2', { class: 'icp-viewer-title', id: titleId });
  const caption = h('div', { class: 'icp-viewer-cap' });
  const zoomText = h('span', { class: 'icp-zoom-text', 'aria-live': 'polite' });
  const why = h('span', { class: 'icp-why-item', id: uid('icp-zoom-why') });
  const btn = (label: string, aria: string, cls = '') => h('button', { type: 'button', class: `icp-btn icp-vbtn ${cls}`, 'aria-label': aria }, label);
  const prev = btn('‹', 'Previous file', 'icp-vprev');
  const next = btn('›', 'Next file', 'icp-vnext');
  const out = btn('−', 'Zoom out', 'icp-zoom-out');
  const fit = btn('Fit', 'Fit to the viewer', 'icp-zoom-fit');
  const actual = btn('100%', 'Actual size', 'icp-zoom-100');
  const inn = btn('+', 'Zoom in', 'icp-zoom-in');
  const close = btn('Close', 'Close the viewer', 'icp-vclose');
  const stage = h('div', { class: 'icp-viewer-stage', tabindex: 0, 'aria-label': 'The file' });
  const dialog = h(
    'div',
    { class: 'icp-viewer icp-interactive', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, hidden: true, 'data-icathos-viewer': '' },
    h(
      'div',
      { class: 'icp-viewer-box icp-glass' },
      h('div', { class: 'icp-viewer-head' }, h('div', {}, title, caption), close),
      stage,
      h('div', { class: 'icp-viewer-bar' }, prev, next, h('span', { class: 'icp-spacer' }), out, fit, actual, inn, zoomText),
      h('div', { class: 'icp-why' }, why),
    ),
  );

  let items: MediaItemView[] = [];
  let index = 0;
  let opener: HTMLElement | null = null;
  let zoom = 1;
  let fitZoom = 1;
  let img: HTMLImageElement | null = null;

  function applyZoom(z: number): void {
    if (!img || !img.naturalWidth) return;
    zoom = z;
    img.style.width = `${Math.round(img.naturalWidth * z)}px`;
    img.style.height = `${Math.round(img.naturalHeight * z)}px`;
    setText(zoomText, `${Math.round(z * 100)}%${Math.abs(z - fitZoom) < 1e-6 ? ' (fit)' : ''}`);
    stage.dataset.zoom = String(Math.round(z * 100));
  }

  function fitNow(): void {
    if (!img || !img.naturalWidth) return;
    const r = stage.getBoundingClientRect();
    fitZoom = Math.min(1, (r.width - 16) / img.naturalWidth, (r.height - 16) / img.naturalHeight);
    applyZoom(fitZoom);
  }

  function zoomable(reason: string | null): void {
    for (const b of [out, fit, actual, inn]) markUnavailable(b, reason, why);
    if (reason) setText(zoomText, '');
  }

  function show(): void {
    const m = items[index];
    setText(title, m.title);
    setText(caption, items.length > 1 ? `${m.caption} · ${index + 1} of ${items.length}` : m.caption);
    markUnavailable(prev, items.length > 1 ? null : 'Only one file.', why);
    markUnavailable(next, items.length > 1 ? null : 'Only one file.', why);
    img = null;
    delete stage.dataset.zoom;
    if (!m.url) {
      stage.replaceChildren(h('div', { class: 'icp-viewer-none' }, h('div', { class: 'icp-viewer-kind' }, m.kind === 'video' ? '▶' : '▣'), h('p', {}, NOT_SERVED)));
      zoomable(ZOOM_NEEDS_FILE);
      return;
    }
    if (m.kind === 'video') {
      stage.replaceChildren(h('video', { class: 'icp-viewer-video', src: m.url, controls: true, preload: 'metadata' }));
      zoomable(ZOOM_IMAGES_ONLY);
      return;
    }
    const el = h('img', { class: 'icp-viewer-img', src: m.url, alt: m.title });
    img = el;
    zoomable('Loading the file…');
    el.addEventListener('load', () => {
      if (img !== el) return;
      zoomable(null);
      fitNow();
    });
    el.addEventListener('error', () => {
      if (img !== el) return;
      img = null;
      stage.replaceChildren(h('div', { class: 'icp-viewer-none' }, h('p', {}, "The file couldn't be loaded from the office.")));
      zoomable("Nothing to zoom: the file couldn't be loaded.");
    });
    stage.replaceChildren(el);
  }

  function step(d: 1 | -1): void {
    if (items.length < 2) return;
    index = (index + d + items.length) % items.length;
    show();
  }

  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  out.addEventListener('click', () => applyZoom(nextZoom(zoom, -1)));
  inn.addEventListener('click', () => applyZoom(nextZoom(zoom, 1)));
  fit.addEventListener('click', fitNow);
  actual.addEventListener('click', () => applyZoom(1));
  close.addEventListener('click', () => api.close());
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey || !img) return;
      e.preventDefault();
      applyZoom(nextZoom(zoom, e.deltaY < 0 ? 1 : -1));
    },
    { passive: false },
  );
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      api.close();
    } else if ((e.key === '+' || e.key === '=') && img) applyZoom(nextZoom(zoom, 1));
    else if (e.key === '-' && img) applyZoom(nextZoom(zoom, -1));
    else if (e.key === '0' && img) fitNow();
    else if (e.key === 'ArrowLeft' && e.target === stage) step(-1);
    else if (e.key === 'ArrowRight' && e.target === stage) step(1);
    else if (e.key === 'Tab') {
      // Keep Tab inside the dialog.
      const f = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"], video')];
      if (f.length === 0) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      const j = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : i === f.length - 1 ? 0 : i + 1;
      e.preventDefault();
      f[j].focus();
    }
  });

  const api: MediaViewer = {
    el: dialog,
    open(list, i, from) {
      items = list;
      index = Math.max(0, Math.min(i, list.length - 1));
      opener = from;
      dialog.hidden = false;
      show();
      close.focus();
    },
    close() {
      if (dialog.hidden) return;
      dialog.hidden = true;
      stage.replaceChildren();
      img = null;
      const back = opener;
      opener = null;
      // The tile may have been rebuilt meanwhile: find the same one by id.
      const same = back?.dataset.mediaId ? (document.querySelector(`[data-media-id="${CSS.escape(back.dataset.mediaId)}"]`) as HTMLElement | null) : null;
      (same ?? back)?.focus();
    },
    get isOpen() {
      return !dialog.hidden;
    },
  };
  return api;
}
