// The left column of the command map: the rundown and the districts panel.
//
// The rundown (Stage 3) is the contract's composed briefing (`composeRundown`): the morning rundown or the
// evening wrap-up, chosen with the panel's own Morning / Evening switch. Its four tiles count what
// shipped in its window, what's in progress, what's blocked and what needs the owner; below them, the
// detail: each task with its progress bar, why things are blocked, what needs the owner, the usage
// left, and the briefing's own unknowns as written. Without a rundown (no source, or the Stage 3
// feed missing) the tiles stay empty and the panel says "not in the feed yet". District bars are task
// completion, labelled "tasks done / total"; below each, when any of its tasks report progress, the
// progress items done out of planned across them (live: their definition-of-done checklists).
//
// The switch is built once, so keyboard focus survives updates; the detail is rebuilt only when its
// text changes, so its scroll position survives too.
import { h, setAttrs, setText } from './dom.js';
import { NOT_IN_FEED, districtNameNote } from './feed-labels.js';
import type { RundownKind } from '../api/rundown.js';
import { RUNDOWN_TITLES, type RundownView } from './rundown-view.js';
import { ITEMS_BAR_LABEL, type DistrictRow } from './side-view.js';

function itemsBar(name: string, items: NonNullable<DistrictRow['items']>): HTMLElement {
  const fill = h('div', { class: 'icp-bar-fill' });
  fill.style.width = `${items.pct}%`;
  return h(
    'div',
    { class: 'icp-items' },
    h('div', { class: 'icp-row icp-row-sub' }, h('span', {}, ITEMS_BAR_LABEL), h('span', { class: 'icp-items-value' }, items.value)),
    h('div', { class: 'icp-bar icp-bar-items', role: 'meter', 'aria-label': `${name}: ${ITEMS_BAR_LABEL}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': items.pct, 'aria-valuetext': `${items.value} (${items.note})` }, fill),
    h('div', { class: 'icp-row-sub icp-items-note' }, items.note),
  );
}

export interface LeftColumn {
  el: HTMLElement;
  /** `ready` is false before the first snapshot; `rundown` is null when there is none to show. */
  update(ready: boolean, districts: DistrictRow[], rundown: RundownView | null, kind: RundownKind): void;
}

const TILES = ['shipped', 'in progress', 'blocked', 'need you'];

function stat(label: string, cls: string): { el: HTMLElement; n: HTMLElement; l: HTMLElement } {
  const n = h('div', { class: 'icp-stat-n' }, '—');
  const l = h('div', { class: 'icp-stat-l' }, label);
  return { el: h('div', { class: `icp-stat ${cls}` }, n, l), n, l };
}

function section(title: string, items: (HTMLElement | string)[], cls: string): HTMLElement | null {
  if (items.length === 0) return null;
  return h('div', { class: `icp-rd-sec ${cls}` }, h('div', { class: 'icp-label icp-rd-h' }, title), ...items.map((i) => (typeof i === 'string' ? h('div', { class: 'icp-rd-item' }, i) : i)));
}

function taskEl(t: RundownView['inProgress'][number]): HTMLElement {
  const fill = h('div', { class: 'icp-bar-fill' });
  fill.style.width = `${t.pct ?? 0}%`;
  return h(
    'div',
    { class: 'icp-rd-task', 'data-task': t.id },
    h('div', { class: 'icp-row' }, h('span', { class: 'icp-rd-title' }, t.title), h('span', { class: t.pct === null ? 'icp-faint' : 'icp-rd-pct' }, t.pct === null ? '' : `${t.pct}%`)),
    h('div', { class: 'icp-row-sub' }, `${t.owner} · `, h('span', { class: t.pct === null ? 'icp-faint' : '' }, t.steps)),
    h('div', { class: 'icp-bar icp-rd-bar', role: 'meter', 'aria-label': `${t.title}: progress`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': t.pct, 'aria-valuetext': t.steps, 'data-status': t.pct === null ? 'unknown' : 'fresh' }, fill),
  );
}

export function createLeftColumn(onKind: (kind: RundownKind) => void = () => {}): LeftColumn {
  const title = h('h2', { class: 'icp-h', id: 'icp-rundown-h' }, RUNDOWN_TITLES.morning);
  const sub = h('div', { class: 'icp-sub' });
  const kinds = {
    morning: h('button', { type: 'button', class: 'icp-kind', 'data-kind': 'morning', 'aria-pressed': 'true' }, 'Morning'),
    evening: h('button', { type: 'button', class: 'icp-kind', 'data-kind': 'evening', 'aria-pressed': 'false' }, 'Evening'),
  };
  for (const [k, b] of Object.entries(kinds) as [RundownKind, HTMLButtonElement][]) b.addEventListener('click', () => onKind(k));
  const switcher = h('div', { class: 'icp-kinds', role: 'group', 'aria-label': 'Briefing' }, kinds.morning, kinds.evening);
  const stats = TILES.map((l, i) => stat(l, `icp-stat-${i}`));
  const tiles = h('div', { class: 'icp-stats' }, ...stats.map((s) => s.el));
  const detail = h('div', { class: 'icp-rd-detail', tabindex: 0, 'aria-label': 'Briefing detail' });
  // A fade at the bottom edge while more of the briefing is below the fold (short windows).
  const moreCue = () => detail.classList.toggle('icp-more', detail.scrollTop + detail.clientHeight < detail.scrollHeight - 2);
  detail.addEventListener('scroll', moreCue, { passive: true });
  const rundown = h(
    'section',
    { class: 'icp-glass icp-rundown', 'aria-labelledby': 'icp-rundown-h' },
    h('div', { class: 'icp-rd-top' }, title, switcher),
    sub,
    tiles,
    detail,
  );
  const list = h('div', { class: 'icp-district-rows' });
  const districts = h('section', { class: 'icp-glass icp-district-panel', 'aria-labelledby': 'icp-districts-h' }, h('h2', { class: 'icp-h', id: 'icp-districts-h' }, 'Districts'), list);
  const el = h('aside', { class: 'icp-left icp-interactive', 'aria-label': 'Rundown and districts' }, rundown, districts);
  let detailKey = '';
  let detailKind: RundownKind | null = null;

  function renderRundown(ready: boolean, r: RundownView | null, kind: RundownKind): void {
    setText(title, RUNDOWN_TITLES[kind]);
    for (const [k, b] of Object.entries(kinds)) setAttrs(b, { 'aria-pressed': k === kind ? 'true' : 'false' });
    tiles.classList.toggle('icp-stats-empty', r === null);
    const counts = r ? [r.counts.shipped, r.counts.inProgress, r.counts.blocked, r.counts.needsYou] : null;
    stats.forEach((s, i) => {
      // A count the feed doesn't have (what shipped, without the track stream) is "—", never 0.
      setText(s.n, counts && counts[i] !== null ? String(counts[i]) : '—');
      setText(s.l, i === 0 ? (kind === 'morning' ? 'shipped overnight' : 'shipped today') : TILES[i]);
    });
    setAttrs(tiles, { 'aria-hidden': r ? null : 'true' });
    setText(sub, r ? r.sub : ready ? NOT_IN_FEED : '…');
    sub.classList.toggle('icp-not-in-feed', r === null && ready);

    const key = r ? JSON.stringify(r) : `none:${ready}:${kind}`;
    if (key === detailKey) return;
    detailKey = key;
    // Another briefing starts at its top; the same one updated keeps its scroll position.
    if (kind !== detailKind) detail.scrollTop = 0;
    detailKind = kind;
    if (!r) {
      detail.replaceChildren(h('p', { class: 'icp-headline' }, ready ? `The ${RUNDOWN_TITLES[kind].toLowerCase()} is ${NOT_IN_FEED}; it appears here when the Stage 3 feed is connected.` : '…'));
      return;
    }
    const parts = [
      section('NEEDS YOU', r.needsYou, 'icp-rd-needs'),
      section('BLOCKED', r.blocked, 'icp-rd-blocked'),
      section('IN PROGRESS', r.inProgress.map(taskEl), 'icp-rd-progress'),
      section(kind === 'morning' ? 'SHIPPED OVERNIGHT' : 'SHIPPED TODAY', r.shipped, 'icp-rd-shipped'),
      section('USAGE LEFT', r.usage, 'icp-rd-usage'),
      section('NOT KNOWN', r.unknowns, 'icp-rd-unknowns'),
    ].filter((p): p is HTMLElement => p !== null);
    // An empty list is said as such, never left blank.
    const none = [r.needsYou.length ? null : 'Nothing needs you.', r.blocked.length ? null : 'Nothing is blocked.', r.counts.shipped !== 0 ? null : 'Nothing shipped in this window.'].filter((x): x is string => x !== null);
    detail.replaceChildren(...(none.length ? [h('div', { class: 'icp-rd-none' }, none.join(' '))] : []), ...parts);
    moreCue();
  }

  return {
    el,
    update(ready, rows, r, kind) {
      renderRundown(ready, r, kind);
      list.replaceChildren(
        ...(rows.length
          ? rows.map((d, i) => {
              const fill = h('div', { class: 'icp-bar-fill' });
              fill.style.width = `${d.pct ?? 0}%`;
              const value = h('span', { class: d.pct === null ? 'icp-faint' : `icp-tone-${i % 3}` });
              setText(value, d.value);
              // The name is the district's id: its real name and milestone are not in the feed yet.
              const note = districtNameNote(d.id);
              return h(
                'div',
                { class: 'icp-district-row', 'data-district': d.id, title: note },
                h('div', { class: 'icp-row' }, h('span', {}, d.name), value),
                h(
                  'div',
                  {
                    class: `icp-bar icp-tone-bg-${i % 3}`,
                    role: 'meter',
                    'aria-label': `${d.name}: ${d.label}; ${note}`,
                    'aria-valuemin': 0,
                    'aria-valuemax': 100,
                    'aria-valuenow': d.pct,
                    'aria-valuetext': `${d.value} ${d.label}`,
                    'data-status': d.pct === null ? 'unknown' : 'fresh',
                  },
                  fill,
                ),
                h('div', { class: 'icp-row-sub' }, d.label),
                // Progress items across its tasks (live: their definition-of-done checklists), when any task reports progress.
                d.items ? itemsBar(d.name, d.items) : null,
              );
            })
          : [h('div', { class: 'icp-faint' }, ready ? 'No districts in the snapshot.' : '…')]),
      );
    },
  };
}
