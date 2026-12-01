// The Approvals tray screen, laid out as in the approved mockup's Approvals screen: a header (the
// ICATHOS mark, "Approvals · …", Back to map), a list of waiting items, and the selected item's card
// with its plain-language summary, the review verdict, checks and risk, and the Approve and merge,
// Ask for changes and Hold buttons.
//
//   const tray = mountTray(host, { onBack });
//   tray.update({ cards: null, fixture: null }, status);   // the feed has no approvals yet
//
// UI only: nothing here merges or sends anything. Merging is Stage 4, and approvals aren't in the
// feed yet, so the three buttons are disabled, with the reason shown. Owner-only items say so.
import type { ApprovalCard } from './cards.js';
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { ACTIONS_UNAVAILABLE, BACK_UNAVAILABLE, MEDIA_NOT_IN_FEED, NOT_IN_FEED, OWNER_ONLY } from './labels.js';
import { trayView, type ItemView } from './view.js';

export type SyncStatus = 'connecting' | 'live' | 'resyncing';

export interface TrayInput {
  /** The items waiting for the owner, or null when the feed has none (no approvals model yet). */
  cards: readonly ApprovalCard[] | null;
  /** A label to show when the items are fixture samples; null for real data. */
  fixture: string | null;
}

export interface TrayOptions {
  /** Back to the command map; without it the button is disabled, with its reason. */
  onBack?(): void;
  reducedMotion?: boolean;
}

export interface Tray {
  readonly root: HTMLElement;
  update(input: TrayInput, status: SyncStatus): void;
  readonly selected: string | null;
  destroy(): void;
}

const SVG = 'http://www.w3.org/2000/svg';

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'ict-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

export function mountTray(host: HTMLElement, opts: TrayOptions = {}): Tray {
  let input: TrayInput = { cards: null, fixture: null };
  let status: SyncStatus = 'connecting';
  let selected: string | null = null;

  const h1 = h('h1', { class: 'ict-h1' });
  const conn = h('span', { class: 'ict-conn', role: 'status' });
  const backNote = h('span', { class: 'ict-sr', id: uid('ict-back-why') });
  const back = h('button', { type: 'button', class: 'ict-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => {
    if (!back.disabled) opts.onBack?.();
  });
  const header = h(
    'header',
    { class: 'ict-head' },
    h('div', { class: 'ict-brand' }, mark(), h('span', { class: 'ict-wordmark' }, 'ICATHOS')),
    h1,
    h('div', { class: 'ict-spacer' }),
    conn,
    back,
    backNote,
  );

  const list = h('nav', { class: 'ict-list', 'aria-label': 'Waiting items' });

  // The detail card, built once and updated in place.
  const kind = h('div', { class: 'ict-kind' });
  const title = h('h2', { class: 'ict-title' });
  const summary = h('p', { class: 'ict-summary' });
  const chips = h('div', { class: 'ict-chips' });
  const owner = h('div', { class: 'ict-owner-only', hidden: true }, OWNER_ONLY);
  const media = h(
    'div',
    { class: 'ict-media' },
    h('div', { class: 'ict-shot' }, h('span', {}, 'Before · screenshot'), h('span', { class: 'ict-shot-note' }, MEDIA_NOT_IN_FEED)),
    h('div', { class: 'ict-shot' }, h('span', {}, 'After · screenshot or recording'), h('span', { class: 'ict-shot-note' }, MEDIA_NOT_IN_FEED)),
  );
  const head = h('div', { class: 'ict-detail' });
  const why = h('p', { class: 'ict-why', id: uid('ict-actions-why') });
  const approve = h('button', { type: 'button', class: 'ict-btn ict-btn-gold', 'data-action': 'approve' }, 'Approve and merge');
  const changes = h('button', { type: 'button', class: 'ict-btn', 'data-action': 'changes' }, 'Ask for changes');
  const hold = h('button', { type: 'button', class: 'ict-btn', 'data-action': 'hold' }, 'Hold');
  // One shared reason note: markUnavailable writes it, and all three point to it.
  for (const b of [approve, changes, hold]) markUnavailable(b, ACTIONS_UNAVAILABLE, why);
  const card = h(
    'article',
    { class: 'ict-card', 'aria-labelledby': 'ict-card-title' },
    kind,
    title,
    summary,
    chips,
    owner,
    media,
    head,
    h('div', { class: 'ict-actions' }, approve, changes, hold),
    why,
  );
  title.id = 'ict-card-title';

  const empty = h(
    'section',
    { class: 'ict-empty', hidden: true },
    h('h2', { class: 'ict-title' }, `Approvals are ${NOT_IN_FEED}`),
    h('p', { class: 'ict-summary' }, 'When Backend adds approvals to the feed, everything waiting for you appears here: what changed in plain words, the review verdict, the checks and the risk, with Approve and merge, Ask for changes and Hold.'),
    h('p', { class: 'ict-why' }, 'Merging itself comes in Stage 4. Nothing on this screen merges or sends anything.'),
  );

  const body = h('div', { class: 'ict-body' }, list, card, empty);
  const origin = h('span', { class: 'ict-origin' });
  const foot = h('p', { class: 'ict-foot' }, origin, h('span', {}, 'Merges will still check the exact approved head, the required checks and the merged tree before anything lands (Stage 4).'));
  const root = h('section', { class: 'ict-tray', 'aria-label': 'Approvals', 'data-icathos-tray': '' }, header, body, foot);
  root.classList.toggle('ict-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  let listKey = '';

  function itemEl(i: ItemView): HTMLButtonElement {
    const b = h(
      'button',
      { type: 'button', class: 'ict-item', 'data-item': i.id },
      h('div', { class: 'ict-item-top' }, h('span', { 'data-tone': i.kind.tone, class: 'ict-tone' }, i.kind.text), h('span', { class: 'ict-owner-tag' }, i.ownerOnly ? 'Owner only · waiting' : 'Waiting')),
      h('div', { class: 'ict-item-title' }, i.title),
      h('div', { class: 'ict-item-from' }, i.from),
    );
    b.addEventListener('click', () => {
      selected = i.id;
      render();
    });
    return b;
  }

  function render(): void {
    // Fail closed: only exactly `live` drops the badge.
    setText(conn, status === 'live' ? '' : status === 'connecting' ? 'Connecting… · not live' : 'Resyncing · not live');
    root.dataset.status = status === 'live' ? 'live' : status === 'connecting' ? 'connecting' : 'resyncing';
    const v = trayView(input.cards, selected);
    selected = v.selected;
    setText(h1, `Approvals · ${v.waiting}`);
    root.dataset.feed = v.inFeed ? 'yes' : 'no';
    list.hidden = !v.inFeed || v.items.length === 0;
    card.hidden = v.current === null;
    empty.hidden = v.inFeed;

    const key = v.items.map((i) => i.id).join('|');
    if (key !== listKey) {
      listKey = key;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.item : undefined;
      list.replaceChildren(...v.items.map(itemEl));
      if (focused) (list.querySelector(`[data-item="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus();
    }
    for (const b of list.querySelectorAll<HTMLButtonElement>('.ict-item')) setAttrs(b, { 'aria-pressed': b.dataset.item === v.selected ? 'true' : 'false' });

    const c = v.current;
    if (c) {
      setText(kind, `${c.kind.text} · ${c.from}`);
      setAttrs(kind, { 'data-tone': c.kind.tone });
      setText(title, c.title);
      setText(summary, c.summary);
      summary.classList.toggle('ict-faint', !c.hasSummary);
      chips.replaceChildren(...c.chips.map((x) => h('span', { class: 'ict-chip', 'data-tone': x.tone, 'data-role': x.role }, x.text)));
      owner.hidden = !c.ownerOnly;
      setText(head, c.head);
    }
    setText(origin, input.fixture ?? '');
    // The media slots are shown for merges only, as in the mockup.
    media.hidden = !c || c.kind.text !== 'Merge';
  }

  render();

  return {
    root,
    update(i, s) {
      input = i;
      status = s;
      render();
    },
    get selected() {
      return selected;
    },
    destroy() {
      root.remove();
    },
  };
}
