// The Task board screen, laid out as in the approved mockup's Board screen: a header (the ICATHOS
// mark, "Task board", district tabs, the selected district's task completion, Back to map) and five
// columns: To do, In progress, In review, Ready to merge, Done. Each card is a task from the feed with
// its owner unit, steps done out of planned, its PR and its checks.
//
//   const board = mountBoard(host, { onBack, onSelectWorker });
//   store = new ClientStore({ send, onChange: (state, status) => board.update(state, status) });
//
// - Clicking a card asks the host to highlight its owner unit (onSelectWorker); no command is sent.
//   In the app, the panels mount the board and answer by going back to the map with that unit selected.
// - Moving cards and reprioritising have no command in the API yet, so cards don't drag; the board
//   says so.
// - Never "live" during a gap (sync.ts); fixture data says so on screen.
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot } from '../api/events.js';
import type { WorkerId } from '../api/model.js';
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { BACK_UNAVAILABLE, MOVE_UNAVAILABLE } from './labels.js';
import { createSyncGuard } from './sync.js';
import { boardView, type CardView, type ColumnView } from './view.js';

export interface BoardOptions {
  /** Back to the command map; without it the button is disabled, with its reason. */
  onBack?(): void;
  /** Highlight a task's owner unit on the map (a click on its card); without it cards aren't clickable. */
  onSelectWorker?(id: WorkerId): void;
  /** The district tab to open on; defaults to the district with the most tasks. */
  tab?: string;
  reducedMotion?: boolean;
}

export interface Board {
  readonly root: HTMLElement;
  update(state: ReadonlySnapshot | null, status: SyncStatus): void;
  readonly tab: string | null;
  /** Move keyboard focus into the board (its selected district tab), e.g. when the host opens it. */
  focus(): void;
  setReducedMotion(reduced: boolean): void;
  destroy(): void;
}

const SVG = 'http://www.w3.org/2000/svg';

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'icb-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

export function mountBoard(host: HTMLElement, opts: BoardOptions = {}): Board {
  const guard = createSyncGuard();
  let state: ReadonlySnapshot | null = null;
  let status: SyncStatus = 'connecting';
  let tab: string | null = opts.tab ?? null;

  const tabs = h('div', { class: 'icb-tabs', role: 'group', 'aria-label': 'District' });
  const conn = h('span', { class: 'icb-conn', role: 'status' });
  const scope = h('span', {});
  const scopeValue = h('span', { class: 'icb-scope-value' });
  const fill = h('div', { class: 'icb-bar-fill' });
  const scopeBar = h('div', { class: 'icb-bar icb-scope-bar', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  const backNote = h('span', { class: 'icb-sr', id: uid('icb-back-why') });
  const back = h('button', { type: 'button', class: 'icb-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => {
    if (!back.disabled) opts.onBack?.();
  });

  const header = h(
    'header',
    { class: 'icb-head' },
    h('div', { class: 'icb-brand' }, mark(), h('span', { class: 'icb-wordmark' }, 'ICATHOS')),
    h('h1', { class: 'icb-h1' }, 'Task board'),
    tabs,
    h('div', { class: 'icb-spacer' }),
    conn,
    h('div', { class: 'icb-scope' }, h('div', { class: 'icb-row' }, scope, scopeValue), scopeBar),
    back,
    backNote,
  );
  const columns = h('div', { class: 'icb-columns' });
  const said = h('div', { class: 'icb-said', role: 'status' });
  const origin = h('span', { class: 'icb-origin' });
  const foot = h('p', { class: 'icb-foot' }, origin, h('span', { class: 'icb-move' }, MOVE_UNAVAILABLE));
  const root = h('section', { class: 'icb-board', 'aria-label': 'Task board', 'data-icathos-board': '' }, header, columns, said, foot);
  root.classList.toggle('icb-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  let tabKey = '';

  function cardEl(c: CardView): HTMLElement {
    const cardFill = h('div', { class: 'icb-bar-fill' });
    cardFill.style.width = `${c.pct ?? 0}%`;
    // Clicking a card highlights its owner unit on the map (the mockup's rule). The card's title is the
    // button, stretched over the whole card, so the card is one click target and one Tab stop with a
    // plain accessible name. A card with no owner in the snapshot has nothing to highlight: no button.
    const owner = c.owner;
    const showable = owner !== null && opts.onSelectWorker !== undefined;
    const title = showable
      ? h('button', { type: 'button', class: 'icb-title icb-hit', 'data-show': c.id, 'aria-label': `${c.title}: show ${owner.name} on the map` }, c.title)
      : h('div', { class: 'icb-title' }, c.title);
    if (showable) {
      title.addEventListener('click', () => {
        setText(said, `Highlighted ${owner.name} on the map.`);
        opts.onSelectWorker?.(owner.id);
      });
    }
    return h(
      'article',
      { class: showable ? 'icb-card icb-card-link' : 'icb-card', 'data-task': c.id },
      title,
      h('div', { class: 'icb-owner' }, h('span', { class: 'icb-cloak', 'data-provider': c.owner?.provider ?? null, 'aria-hidden': 'true' }), h('span', { class: c.owner ? '' : 'icb-faint' }, c.ownerText)),
      c.blocker ? h('div', { class: 'icb-blocker' }, c.blocker) : null,
      h('div', { class: 'icb-row icb-steps' }, h('span', { class: c.pct === null ? 'icb-faint' : '' }, c.steps), h('span', {}, c.pct === null ? '' : `${c.pct}%`)),
      h('div', { class: 'icb-bar', role: 'meter', 'aria-label': `${c.title}: progress`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': c.pct, 'aria-valuetext': c.steps, 'data-status': c.pct === null ? 'unknown' : 'fresh' }, cardFill),
      h('div', { class: 'icb-row icb-meta' }, h('span', { class: c.pr === 'No PR yet' ? 'icb-faint' : '' }, c.pr), h('span', { class: 'icb-checks', 'data-tone': c.checks.tone }, c.checks.text)),
    );
  }

  function columnEl(col: ColumnView): HTMLElement {
    return h(
      'section',
      { class: 'icb-col', 'data-column': col.id, 'aria-labelledby': `icb-col-${col.id}` },
      h('div', { class: 'icb-col-head' }, h('h2', { id: `icb-col-${col.id}`, class: 'icb-col-name' }, col.name), h('span', { class: 'icb-count', 'aria-label': `${col.cards.length} tasks` }, String(col.cards.length))),
      ...(col.cards.length ? col.cards.map(cardEl) : [h('p', { class: 'icb-empty' }, 'No tasks')]),
    );
  }

  function render(): void {
    const shown = guard.shown(state, status);
    root.dataset.status = shown;
    setText(conn, shown === 'live' ? '' : shown === 'connecting' ? 'Connecting… · not live' : 'Resyncing · not live');
    if (!state) {
      tabs.replaceChildren();
      tabKey = '';
      setText(scope, '…');
      setText(scopeValue, '');
      columns.replaceChildren(h('p', { class: 'icb-empty' }, 'Waiting for the first snapshot.'));
      setText(origin, '');
      return;
    }
    const v = boardView(state, tab);
    tab = v.selected;

    const key = v.tabs.map((t) => `${t.id}:${t.name}`).join('|');
    if (key !== tabKey) {
      tabKey = key;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tab : undefined;
      tabs.replaceChildren(
        ...v.tabs.map((t) => {
          const b = h('button', { type: 'button', class: 'icb-tab', 'data-tab': t.id }, t.name);
          b.addEventListener('click', () => {
            tab = t.id;
            render();
          });
          return b;
        }),
      );
      if (focused) (tabs.querySelector(`[data-tab="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus();
    }
    for (const b of tabs.querySelectorAll<HTMLButtonElement>('.icb-tab')) setAttrs(b, { 'aria-pressed': b.dataset.tab === v.selected ? 'true' : 'false' });

    setText(scope, `${v.scopeName} · ${v.progress.label}`);
    setText(scopeValue, v.progress.value);
    fill.style.width = `${v.progress.pct ?? 0}%`;
    setAttrs(scopeBar, { 'aria-label': `${v.scopeName}: ${v.progress.label}`, 'aria-valuenow': v.progress.pct, 'aria-valuetext': `${v.progress.value} ${v.progress.label}`, 'data-status': v.progress.pct === null ? 'unknown' : 'fresh' });

    // Rebuild the columns; keep keyboard focus on the same card's button.
    const focusedCard = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.show : undefined;
    columns.replaceChildren(...v.columns.map(columnEl));
    if (focusedCard) (columns.querySelector(`[data-show="${CSS.escape(focusedCard)}"]`) as HTMLElement | null)?.focus();

    // Fixture data must say so on screen.
    setText(origin, state.origin.kind === 'fixture' ? state.origin.label : '');
  }

  render();

  return {
    root,
    update(s, st) {
      state = s;
      status = st;
      render();
    },
    get tab() {
      return tab;
    },
    focus() {
      const pick = tabs.querySelector<HTMLElement>('.icb-tab[aria-pressed="true"]') ?? (back.disabled ? null : back);
      pick?.focus();
    },
    setReducedMotion(reduced) {
      root.classList.toggle('icb-reduced', reduced);
    },
    destroy() {
      root.remove();
    },
  };
}
