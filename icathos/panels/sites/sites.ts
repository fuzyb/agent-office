// The Sites panel (Stage 4, S4-D1): one card per website, read-only. It is laid out in the Approvals
// screen's language: a header (the ICATHOS mark, "Sites · …", Back to map), a list of sites, and the
// selected site's card. The card shows the live version, what is waiting on main, the live checks,
// and how a deploy runs.
//
//   const panel = mountSites(host, { onBack });
//   panel.update(statuses);   // SiteStatus[] from icathos/sites (read.ts), or null when none was read
//
// READ-ONLY: nothing here deploys, rolls back or runs anything. Deploy and Deploy web only are
// natively disabled, with the reason shown. Roll back isn't shown, because no rollback point is
// recorded yet (the runner records them, S4-D2).
import type { SiteStatus } from '../../sites/status.js';
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { BACK_UNAVAILABLE, DEPLOY_UNAVAILABLE, sitesView, type CardView, type Row } from './view.js';

export interface SitesOptions {
  /** Back to the command map; without it the button is disabled, with its reason. */
  onBack?(): void;
  reducedMotion?: boolean;
}

export interface SitesPanel {
  readonly root: HTMLElement;
  update(sites: readonly SiteStatus[] | null): void;
  readonly selected: string | null;
  destroy(): void;
}

const SVG = 'http://www.w3.org/2000/svg';

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'ics-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

const chip = (text: string, tone: string, role: string) => h('span', { class: 'ics-chip', 'data-tone': tone, 'data-role': role }, text);

function rowEl(r: Row): HTMLElement {
  return h(
    'div',
    { class: 'ics-row' },
    h('span', { class: 'ics-row-label' }, r.label),
    h('span', { class: 'ics-row-value', 'data-tone': r.tone }, r.value),
    r.note ? h('span', { class: 'ics-row-note' }, r.note) : null,
  );
}

function section(title: string, ...children: (Node | null)[]): HTMLElement {
  return h('section', { class: 'ics-sec' }, h('h3', { class: 'ics-sec-title' }, title), ...children);
}

export function mountSites(host: HTMLElement, opts: SitesOptions = {}): SitesPanel {
  let sites: readonly SiteStatus[] | null = null;
  let selected: string | null = null;

  const h1 = h('h1', { class: 'ics-h1' });
  const readAt = h('span', { class: 'ics-read' });
  const backNote = h('span', { class: 'ics-sr', id: uid('ics-back-why') });
  const back = h('button', { type: 'button', class: 'ics-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => {
    if (!back.disabled) opts.onBack?.();
  });
  const header = h(
    'header',
    { class: 'ics-head' },
    h('div', { class: 'ics-brand' }, mark(), h('span', { class: 'ics-wordmark' }, 'ICATHOS')),
    h1,
    h('div', { class: 'ics-spacer' }),
    readAt,
    back,
    backNote,
  );

  const list = h('nav', { class: 'ics-list', 'aria-label': 'Sites' });

  const name = h('h2', { class: 'ics-title', id: 'ics-card-title' });
  const sub = h('div', { class: 'ics-sub' });
  const chips = h('div', { class: 'ics-chips' });
  const liveRows = h('div', { class: 'ics-rows' });
  const versionNote = h('p', { class: 'ics-note' });
  const mainNote = h('p', { class: 'ics-main' });
  const waitingBox = h('div', { class: 'ics-waiting' });
  const flagRows = h('div', { class: 'ics-rows ics-flags' });
  const healthRows = h('ul', { class: 'ics-health' });
  const stepList = h('ol', { class: 'ics-steps' });
  const stepsBox = h('details', { class: 'ics-how' }, h('summary', {}, 'How a deploy runs'), stepList);
  const why = h('p', { class: 'ics-why', id: uid('ics-actions-why') });
  const deploy = h('button', { type: 'button', class: 'ics-btn ics-btn-gold', 'data-action': 'deploy' }, 'Deploy');
  const webOnly = h('button', { type: 'button', class: 'ics-btn', 'data-action': 'deploy-web' }, 'Deploy web only');
  for (const b of [deploy, webOnly]) markUnavailable(b, DEPLOY_UNAVAILABLE, why);

  const card = h(
    'article',
    { class: 'ics-card', 'aria-labelledby': 'ics-card-title' },
    h('div', { class: 'ics-card-head' }, h('div', {}, name, sub), chips),
    h(
      'div',
      { class: 'ics-grid' },
      section('Live version', liveRows, versionNote),
      section('Waiting on main', mainNote, waitingBox, flagRows),
      section('Live checks', healthRows, h('p', { class: 'ics-note' }, 'Public GETs only: no sign-in, no cookies, redirects not followed.')),
    ),
    stepsBox,
    h('div', { class: 'ics-actions' }, deploy, webOnly),
    why,
  );

  const empty = h(
    'section',
    { class: 'ics-empty', hidden: true },
    h('h2', { class: 'ics-title' }, 'No site has been read yet'),
    h('p', { class: 'ics-summary' }, "When the office reads a site, its card shows here: the live version, what's waiting on main, and its live checks."),
    h('p', { class: 'ics-why' }, 'This panel only reads. Nothing on it deploys.'),
  );

  const body = h('div', { class: 'ics-body' }, list, card, empty);
  const origin = h('span', { class: 'ics-origin' });
  const foot = h('p', { class: 'ics-foot' }, origin, h('span', {}, 'Read-only: the deploy state file and read-only git on this PC, and public GETs to the live addresses. No deploy, no wrangler, no secrets.'));
  const root = h('section', { class: 'ics-sites', 'aria-label': 'Sites', 'data-icathos-sites': '' }, header, body, foot);
  root.classList.toggle('ics-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  let listKey = '';

  function itemEl(c: CardView): HTMLButtonElement {
    const b = h(
      'button',
      { type: 'button', class: 'ics-item', 'data-item': c.id },
      h('div', { class: 'ics-item-title' }, c.name),
      h('div', { class: 'ics-item-sub' }, c.sub),
      h('div', { class: 'ics-item-chips' }, chip(c.healthChip.text, c.healthChip.tone, 'health'), chip(c.waitingChip.text, c.waitingChip.tone, 'waiting')),
    );
    b.addEventListener('click', () => {
      selected = c.id;
      render();
    });
    return b;
  }

  function render(): void {
    const v = sitesView(sites, selected);
    selected = v.selected;
    setText(h1, v.title);
    list.hidden = v.cards.length === 0;
    card.hidden = v.current === null;
    empty.hidden = v.current !== null;

    const key = v.cards.map((c) => `${c.id}:${c.healthChip.text}:${c.waitingChip.text}`).join('|');
    if (key !== listKey) {
      listKey = key;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.item : undefined;
      list.replaceChildren(...v.cards.map(itemEl));
      if (focused) (list.querySelector(`[data-item="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus();
    }
    for (const b of list.querySelectorAll<HTMLButtonElement>('.ics-item')) setAttrs(b, { 'aria-pressed': b.dataset.item === v.selected ? 'true' : 'false' });

    const c = v.current;
    setText(readAt, c ? c.readAt : '');
    setText(origin, c?.fixture ?? '');
    if (!c) return;
    setText(name, c.name);
    setText(sub, c.sub);
    chips.replaceChildren(chip(c.healthChip.text, c.healthChip.tone, 'health'), chip(c.waitingChip.text, c.waitingChip.tone, 'waiting'));
    liveRows.replaceChildren(...c.live.map(rowEl));
    setText(versionNote, c.versionNote ?? '');
    versionNote.hidden = c.versionNote === null;
    setText(mainNote, c.main);
    waitingBox.replaceChildren(
      ...c.waiting.map((g) =>
        h(
          'div',
          { class: 'ics-group', 'data-part': g.label },
          h('div', { class: 'ics-group-head' }, h('span', { class: 'ics-row-label' }, g.label), h('span', { 'data-tone': g.tone, class: 'ics-row-value' }, g.count)),
          g.items.length ? h('ul', { class: 'ics-commits' }, ...g.items.map((i) => h('li', {}, h('code', {}, i.sha), h('span', {}, i.title)))) : null,
          g.note ? h('p', { class: 'ics-row-note' }, g.note) : null,
        ),
      ),
    );
    flagRows.replaceChildren(...c.flags.map(rowEl));
    healthRows.replaceChildren(
      ...c.health.map((x) =>
        h(
          'li',
          { class: 'ics-check', 'data-check': x.id },
          h('span', { class: 'ics-dot', 'data-tone': x.tone, 'aria-hidden': 'true' }),
          h('span', { class: 'ics-check-label' }, x.label),
          h('span', { class: 'ics-check-text', 'data-tone': x.tone }, x.text),
          h('span', { class: 'ics-check-where' }, x.where),
        ),
      ),
    );
    stepList.replaceChildren(
      ...c.steps.map((s) => h('li', { value: s.n }, h('span', { class: 'ics-step-title' }, s.title), s.change ? h('span', { class: 'ics-step-change' }, `In Icathos: ${s.change}`) : null)),
    );
    setText(stepsBox.querySelector('summary') as HTMLElement, `How a deploy runs · ${c.steps.length} steps, mapped from the site's deploy script`);
  }

  render();

  return {
    root,
    update(next) {
      sites = next;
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
