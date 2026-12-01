// The left column of the command map: the rundown and the districts panel. Nothing in it is
// focusable, so it is simply rebuilt on each update.
import { h, setText } from './dom.js';
import type { DistrictRow, RundownView } from './side-view.js';

export interface LeftColumn {
  el: HTMLElement;
  update(r: RundownView | null, districts: DistrictRow[]): void;
}

function stat(value: string, label: string, cls: string): HTMLElement {
  return h('div', { class: `icp-stat ${cls}` }, h('div', { class: 'icp-stat-n' }, value), h('div', { class: 'icp-stat-l' }, label));
}

export function createLeftColumn(): LeftColumn {
  const sub = h('div', { class: 'icp-sub' });
  const grid = h('div', { class: 'icp-stats' });
  const headline = h('p', { class: 'icp-headline' });
  const rundown = h(
    'section',
    { class: 'icp-glass icp-rundown', 'aria-labelledby': 'icp-rundown-h' },
    h('h2', { class: 'icp-h', id: 'icp-rundown-h' }, 'Morning rundown'),
    sub,
    grid,
    headline,
  );
  const list = h('div', { class: 'icp-district-rows' });
  const districts = h('section', { class: 'icp-glass icp-district-panel', 'aria-labelledby': 'icp-districts-h' }, h('h2', { class: 'icp-h', id: 'icp-districts-h' }, 'Districts'), list);
  const el = h('aside', { class: 'icp-left icp-interactive', 'aria-label': 'Rundown and districts' }, rundown, districts);

  return {
    el,
    update(r, rows) {
      if (!r) {
        setText(sub, 'Waiting for the first snapshot');
        grid.replaceChildren(...['shipped today', 'in progress', 'blocked', 'need you'].map((l, i) => stat('…', l, `icp-stat-${i}`)));
        setText(headline, '');
      } else {
        // The contract has no Chief-written rundown yet: these are counts from the snapshot.
        setText(sub, `${r.asOf} · counted from the snapshot`);
        grid.replaceChildren(
          stat(String(r.shippedToday), 'shipped today', 'icp-stat-0'),
          stat(String(r.inProgress), 'in progress', 'icp-stat-1'),
          stat(String(r.blocked), 'blocked', 'icp-stat-2'),
          stat(String(r.needYou), 'need you', 'icp-stat-3'),
        );
        setText(headline, r.headline);
      }
      list.replaceChildren(
        ...(rows.length
          ? rows.map((d, i) => {
              const fill = h('div', { class: 'icp-bar-fill' });
              fill.style.width = `${d.pct ?? 0}%`;
              return h(
                'div',
                { class: 'icp-district-row', 'data-district': d.id },
                h('div', { class: 'icp-row' }, h('span', {}, d.name), h('span', { class: d.pct === null ? 'icp-faint' : `icp-tone-${i % 3}` }, d.pct === null ? '—' : `${d.pct}%`)),
                h(
                  'div',
                  {
                    class: `icp-bar icp-tone-bg-${i % 3}`,
                    role: 'meter',
                    'aria-label': `${d.name} tasks done`,
                    'aria-valuemin': 0,
                    'aria-valuemax': 100,
                    'aria-valuenow': d.pct,
                    'aria-valuetext': d.detail,
                    'data-status': d.pct === null ? 'unknown' : 'fresh',
                  },
                  fill,
                ),
                h('div', { class: 'icp-row-sub' }, d.detail),
              );
            })
          : [h('div', { class: 'icp-faint' }, r ? 'No districts in the snapshot.' : '…')]),
      );
    },
  };
}
