// The Ledger panel (Stage 4, S4-L3 part 2; icathos/docs/stage4-plan.md §2.3): Today, Session and Weekly tabs,
// one card per provider, and the per-task rows, from the server's `ledger-view` answers (icathos/api/usage.ts).
// It is laid out in the Approvals screen's language: a header (the ICATHOS mark, "Ledger · …", Back to map), then
// the tabs and the two provider cards.
//
//   const panel = mountLedger(host, { onBack, onPeriod: (p) => ask(p), names });
//   panel.update('today', { kind: 'view', view });      // a LedgerView from `ledger-view`
//   panel.update('session', { kind: 'unavailable', reason });
//
// READ-ONLY: nothing here sends a command or reads anything itself. `onPeriod` tells the host which period the
// owner opened, so it can ask the office (`ledger-get`); until the answer comes, the tab says so.
import type { LedgerPeriod } from '../../api/usage.js';
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { BACK_UNAVAILABLE, ledgerPanelView, PERIODS, type Cell, type LedgerNames, type LedgerState, type ProviderCardView, type RowView } from './view.js';

export interface LedgerOptions {
  /** Back to the command map; without it the button is disabled, with its reason. */
  onBack?(): void;
  /** The owner opened a period's tab: ask the office for it. */
  onPeriod?(period: LedgerPeriod): void;
  /** Task titles and unit names from the host's v1 snapshot. */
  names?: LedgerNames;
  period?: LedgerPeriod;
  reducedMotion?: boolean;
}

export interface LedgerPanel {
  readonly root: HTMLElement;
  readonly period: LedgerPeriod;
  update(period: LedgerPeriod, state: LedgerState): void;
  setNames(names: LedgerNames): void;
  select(period: LedgerPeriod): void;
  destroy(): void;
}

const SVG = 'http://www.w3.org/2000/svg';

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'icl-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

const cell = (tag: 'td' | 'th', c: Cell, cls: string) => h(tag, { class: cls, title: c.title, 'data-tone': c.tone }, c.text);

function rowEl(r: RowView): HTMLTableRowElement {
  const label = h('th', { scope: 'row', class: 'icl-task' }, h('span', { class: 'icl-task-name' }, r.label), r.sub ? h('span', { class: 'icl-task-sub' }, r.sub) : null);
  return h(
    'tr',
    { class: 'icl-row', 'data-kind': r.kind, 'data-nested': r.nested ? 'true' : null, 'data-row': r.key },
    label,
    cell('td', r.turns, 'icl-num'),
    cell('td', r.tokensIn, 'icl-num'),
    cell('td', r.tokensOut, 'icl-num'),
    cell('td', r.cost, 'icl-num icl-cost'),
  );
}

function cardEl(c: ProviderCardView): HTMLElement {
  const head = h(
    'div',
    { class: 'icl-card-head' },
    h('div', {}, h('h2', { class: 'icl-provider' }, h('span', { class: 'icl-cloak', 'aria-hidden': 'true' }), c.name), h('div', { class: 'icl-window', 'data-unknown': c.windowUnknown ? 'true' : null }, c.window)),
    h(
      'div',
      { class: 'icl-plan' },
      h('div', { class: 'icl-plan-label' }, c.plan.label),
      h('div', { class: 'icl-plan-value', title: c.plan.value.title, 'data-tone': c.plan.value.tone }, c.plan.value.text),
      c.plan.note ? h('div', { class: 'icl-plan-note' }, c.plan.note) : null,
    ),
  );
  const parts: (Node | null)[] = [head];
  if (c.tiles) {
    parts.push(
      h(
        'div',
        { class: 'icl-tiles' },
        ...c.tiles.map((t) => h('div', { class: 'icl-tile' }, h('div', { class: 'icl-tile-label' }, t.label), h('div', { class: 'icl-tile-value', title: t.value.title, 'data-tone': t.value.tone }, t.value.text), t.note ? h('div', { class: 'icl-tile-note' }, t.note) : null)),
      ),
    );
  }
  for (const n of c.notes) parts.push(h('p', { class: 'icl-note', 'data-role': 'lower-bound' }, n));
  if (c.rows && c.rows.length) {
    parts.push(
      h(
        'table',
        { class: 'icl-table' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Task'), h('th', { scope: 'col', class: 'icl-num' }, 'Turns'), h('th', { scope: 'col', class: 'icl-num' }, 'Tokens in'), h('th', { scope: 'col', class: 'icl-num' }, 'Tokens out'), h('th', { scope: 'col', class: 'icl-num' }, 'Cost'))),
        h('tbody', {}, ...c.rows.map(rowEl)),
      ),
    );
  }
  if (c.empty) parts.push(h('p', { class: 'icl-empty-rows' }, c.empty));
  if (c.rowsUnknown) parts.push(h('div', { class: 'icl-unknown', 'data-role': 'rows-unknown' }, h('span', { class: 'icl-dash', 'aria-hidden': 'true' }, '—'), h('span', {}, c.rowsUnknown)));
  return h('article', { class: 'icl-card', 'data-provider': c.provider, 'aria-label': `${c.name} ledger` }, ...parts);
}

export function mountLedger(host: HTMLElement, opts: LedgerOptions = {}): LedgerPanel {
  const states = new Map<LedgerPeriod, LedgerState>();
  let names: LedgerNames = opts.names ?? {};
  let period: LedgerPeriod = opts.period ?? 'today';

  const h1 = h('h1', { class: 'icl-h1' });
  const asOf = h('span', { class: 'icl-asof' });
  const backNote = h('span', { class: 'icl-sr', id: uid('icl-back-why') });
  const back = h('button', { type: 'button', class: 'icl-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => {
    if (!back.disabled) opts.onBack?.();
  });
  const header = h('header', { class: 'icl-head' }, h('div', { class: 'icl-brand' }, mark(), h('span', { class: 'icl-wordmark' }, 'ICATHOS')), h1, h('div', { class: 'icl-spacer' }), asOf, back, backNote);

  const tablist = h('div', { class: 'icl-tabs', role: 'tablist', 'aria-label': 'Ledger period' });
  const tabs = PERIODS.map((p) => {
    const b = h('button', { type: 'button', role: 'tab', class: 'icl-tab', 'data-period': p, id: `icl-tab-${p}`, 'aria-controls': 'icl-tabpanel' });
    b.addEventListener('click', () => select(p));
    b.addEventListener('keydown', (e) => {
      const i = PERIODS.indexOf(p);
      const next = e.key === 'ArrowRight' ? PERIODS[(i + 1) % PERIODS.length] : e.key === 'ArrowLeft' ? PERIODS[(i + PERIODS.length - 1) % PERIODS.length] : null;
      if (next) {
        e.preventDefault();
        select(next);
        tabs[PERIODS.indexOf(next)].focus();
      }
    });
    tablist.append(b);
    return b;
  });
  const hint = h('p', { class: 'icl-hint' }, 'Per-turn usage, by provider and by task. Plan percentages are per account and sampled: they are shown beside the rows, never split per task.');

  const message = h('section', { class: 'icl-message', hidden: true }, h('h2', { class: 'icl-message-title' }), h('p', { class: 'icl-message-text' }));
  const cards = h('div', { class: 'icl-cards' });
  const panel = h('div', { class: 'icl-tabpanel', id: 'icl-tabpanel', role: 'tabpanel' }, message, cards);
  const origin = h('span', { class: 'icl-origin' });
  const foot = h('p', { class: 'icl-foot' }, origin, h('span', {}, 'Read-only: the office’s per-turn records and plan readings. Nothing here sends a command. Claude costs are API-equivalent estimates; Codex reports none.'));
  const root = h('section', { class: 'icl-ledger', 'aria-label': 'Ledger', 'data-icathos-ledger': '' }, header, h('div', { class: 'icl-bar' }, tablist, hint), panel, foot);
  root.classList.toggle('icl-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  function render(): void {
    const v = ledgerPanelView(period, states.get(period), names);
    setText(h1, v.title);
    setText(asOf, v.asOf);
    for (const [i, t] of v.tabs.entries()) {
      const b = tabs[i];
      setText(b, t.label);
      setAttrs(b, { 'aria-selected': t.selected ? 'true' : 'false', tabindex: t.selected ? 0 : -1 });
    }
    setAttrs(panel, { 'aria-labelledby': `icl-tab-${period}` });
    message.hidden = v.message === null;
    cards.hidden = v.message !== null;
    if (v.message) {
      setText(message.querySelector('.icl-message-title')!, v.message.title);
      setText(message.querySelector('.icl-message-text')!, v.message.text);
    }
    cards.replaceChildren(...v.providers.map(cardEl));
    setText(origin, v.fixture ?? '');
  }

  function select(p: LedgerPeriod): void {
    if (p === period && states.has(p)) return;
    period = p;
    if (!states.has(p)) states.set(p, { kind: 'loading' });
    render();
    opts.onPeriod?.(p);
  }

  render();
  // The opening period is asked for too, so the host never has to remember to.
  if (!states.has(period)) opts.onPeriod?.(period);

  return {
    root,
    get period() {
      return period;
    },
    update(p, state) {
      states.set(p, state);
      if (p === period) render();
    },
    setNames(next) {
      names = next;
      render();
    },
    select,
    destroy() {
      root.remove();
    },
  };
}
