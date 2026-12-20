// ⚙️ Settings → Workers → *Wake an idle Chief* (see server/chief-wake.ts): the same for everyone in the building.

import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo } from './dom';

/** The row and its note, and `off` to stop following the setting once Settings closes. */
export function chiefWakeSetting(net: Net): { row: HTMLElement; note: HTMLElement; off: () => void } {
  const row = h('div.seg', { role: 'radiogroup', 'aria-label': 'Wake an idle Chief' });
  const note = h('p.setting-note');
  const paint = () => {
    const { on, by, at } = store.chiefWake;
    row.replaceChildren(
      ...([
        [true, '⏰ Wake it'],
        [false, '💤 Leave it'],
      ] as const).map(([value, label]) =>
        h(
          'button.btn',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': String(on === value),
            class: on === value ? 'on' : '',
            onclick: () => {
              if (store.chiefWake.on !== value) net.send({ t: 'chiefWake.set', on: value });
            },
          },
          label,
        ),
      ),
    );
    const now = on
      ? 'A Chief (a worker hired as chief of staff or engineering chief) that has been at rest for 12 minutes, with nobody typing to it, is sent “Read issue #26 and continue” while its floor has work open: an open pull request, a queued task or another worker busy. It isn’t woken while it’s paused, at the meeting table, or out of plan usage.'
      : 'A Chief whose round ended waits at its desk until someone types to it.';
    note.textContent = `${now} It’s the same for everyone in the building${by ? `, set by ${by}${at ? ` ${timeAgo(at)}` : ''}` : ''}.`;
  };
  paint();
  return { row, note, off: store.on('chiefWake', paint) };
}
