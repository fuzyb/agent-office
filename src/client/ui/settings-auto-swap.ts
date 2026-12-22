// ⚙️ Settings → Workers → *Auto-swap* (see server/auto-swap.ts): the switch and its two token limits, set by an admin.

import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo } from './dom';

type Limit = 'chiefLimit' | 'deskLimit';

/** The row and its note, and `off` to stop following the setting once Settings closes. */
export function autoSwapSetting(net: Net): { row: HTMLElement; note: HTMLElement; off: () => void } {
  const seg = h('div.seg', { role: 'radiogroup', 'aria-label': 'Auto-swap' });
  const note = h('p.setting-note');
  const limit = (key: Limit, label: string) => {
    const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${label}: thousand tokens, 100 to 900` }) as HTMLInputElement;
    const save = () => {
      const n = Math.round(Number(input.value) * 1000);
      const bad = !input.value.trim() || !Number.isFinite(n) || n < 100_000 || n > 900_000;
      input.setAttribute('aria-invalid', String(bad));
      if (bad) return input.focus();
      if (store.me.admin && n !== store.autoSwap[key]) net.send({ t: 'autoSwap.set', [key]: n });
    };
    const button = h('button.btn', { type: 'button', onclick: save, 'aria-label': `Save: ${label}` }, 'Save') as HTMLButtonElement;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
    });
    const row = h('div.webhook', { style: 'margin-top:8px;align-items:center' }, h('span', { style: 'flex:1' }, `${label} (thousand tokens, 100 to 900)`), input, button);
    input.style.flex = '0 0 90px';
    return { key, input, button, row };
  };
  const limits = [limit('chiefLimit', 'The Chief, past'), limit('deskLimit', 'Other desks, past')];
  const row = h('div', {}, seg, ...limits.map((l) => l.row));
  const paint = () => {
    const { on, by, at, last } = store.autoSwap;
    const admin = store.me.admin;
    const choice = (value: boolean, label: string) =>
      h(
        'button.btn',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(on === value),
          class: on === value ? 'on' : '',
          disabled: admin ? undefined : 'true',
          onclick: () => {
            if (admin && store.autoSwap.on !== value) net.send({ t: 'autoSwap.set', on: value });
          },
        },
        label,
      );
    const focused = seg.contains(document.activeElement);
    seg.replaceChildren(choice(false, '💤 Off'), choice(true, '🔄 On'));
    if (focused) seg.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    for (const l of limits) {
      // Not while it's being typed in.
      if (document.activeElement !== l.input) l.input.value = String(store.autoSwap[l.key] / 1000);
      l.input.disabled = l.button.disabled = !admin;
    }
    const chief = store.chiefWake.on ? `The Chief is ${store.chiefWake.name ?? 'the worker'} named under Wake an idle Chief.` : 'No Chief is named under Wake an idle Chief, so only the other desks are swapped.';
    const now = on
      ? `A Claude worker whose session grows past its limit, or past 80% of its own context window if that’s less, or that Claude Code is about to compact, hands off and is replaced by a fresh one on the same model. So is a desk whose pull request merged. The old one goes home only once the new one says it’s ready and everything is pushed. ${chief}${store.chiefWake.on ? ' If it stops while work is open, the office starts it again, or replaces it when that fails.' : ''}`
      : 'A Claude worker’s session gets slower and costs more as it grows. Turned on, the office replaces a long one with a fresh one that takes over from its handoff.';
    note.textContent = `${now} It hires by itself, so only admins set it${by ? `; set by ${by}${at ? ` ${timeAgo(at)}` : ''}` : ''}.${last ? ` Last: ${last.text} (${timeAgo(last.at)}).` : ''}`;
  };
  paint();
  const offs = [store.on('autoSwap', paint), store.on('chiefWake', paint), store.on('me', paint)];
  return { row, note, off: () => offs.forEach((o) => o()) };
}
