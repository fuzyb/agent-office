// The left column of the command map: the rundown and the districts panel. Nothing in it is
// focusable, so it is simply rebuilt on each update.
//
// The rundown isn't in the feed yet (the Chiefs' agreed label), so the panel shows its four tiles
// empty and says so, instead of figures the feed doesn't report. District bars are task completion,
// labelled "tasks done / total"; below each, when any of its tasks report progress, the progress
// items done out of planned across them (live: their definition-of-done checklists).
import { h, setText } from './dom.js';
import { NOT_IN_FEED, districtNameNote } from './feed-labels.js';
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
  /** `ready` is false before the first snapshot. */
  update(ready: boolean, districts: DistrictRow[]): void;
}

const TILES = ['shipped overnight', 'in progress', 'blocked', 'need you'];

function stat(value: string, label: string, cls: string): HTMLElement {
  return h('div', { class: `icp-stat ${cls}` }, h('div', { class: 'icp-stat-n' }, value), h('div', { class: 'icp-stat-l' }, label));
}

export function createLeftColumn(): LeftColumn {
  const rundown = h(
    'section',
    { class: 'icp-glass icp-rundown', 'aria-labelledby': 'icp-rundown-h' },
    h('h2', { class: 'icp-h', id: 'icp-rundown-h' }, 'Morning rundown'),
    h('div', { class: 'icp-sub icp-not-in-feed' }, NOT_IN_FEED),
    h('div', { class: 'icp-stats icp-stats-empty', 'aria-hidden': 'true' }, ...TILES.map((l, i) => stat('—', l, `icp-stat-${i}`))),
    h('p', { class: 'icp-headline' }, `The Chief's rundown is ${NOT_IN_FEED}; it appears here when Backend adds it.`),
  );
  const list = h('div', { class: 'icp-district-rows' });
  const districts = h('section', { class: 'icp-glass icp-district-panel', 'aria-labelledby': 'icp-districts-h' }, h('h2', { class: 'icp-h', id: 'icp-districts-h' }, 'Districts'), list);
  const el = h('aside', { class: 'icp-left icp-interactive', 'aria-label': 'Rundown and districts' }, rundown, districts);

  return {
    el,
    update(ready, rows) {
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
