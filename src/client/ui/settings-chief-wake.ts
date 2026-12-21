// ⚙️ Settings → Workers → *Wake an idle Chief* (see server/chief-wake.ts): one named worker, set by an admin.

import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo } from './dom';

/** The row and its note, and `off` to stop following the setting once Settings closes. */
export function chiefWakeSetting(net: Net): { row: HTMLElement; note: HTMLElement; off: () => void } {
  const row = h('div.seg', { role: 'radiogroup', 'aria-label': 'Wake an idle Chief' });
  const note = h('p.setting-note');
  const paint = () => {
    const { on, floor, worker, name, by, at } = store.chiefWake;
    const admin = store.me.admin;
    const here = store.floor;
    // The choices: off, and every agent on the floor you're on (only an admin picks).
    const agents = [...store.workers.values()].filter((w) => w.kind === 'agent');
    const picked = (id: string | null) => (id === null ? !on : on && floor === here && worker === id);
    const choice = (id: string | null, label: string) =>
      h(
        'button.btn',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(picked(id)),
          class: picked(id) ? 'on' : '',
          disabled: admin ? undefined : 'true',
          onclick: () => {
            if (admin && !picked(id)) net.send({ t: 'chiefWake.set', worker: id });
          },
        },
        label,
      );
    row.replaceChildren(choice(null, '💤 Off'), ...agents.map((w) => choice(w.id, `⏰ ${w.name}`)));
    const elsewhere = on && floor !== here ? store.floors.find((f) => f.id === floor)?.name ?? floor : undefined;
    const now = on
      ? `The office sends ${name ?? 'the Chief'}${elsewhere ? ` (on ${elsewhere})` : ''} “Read issue #26 and continue” when it has been at rest for 12 minutes, with nobody typing to it, while its own floor has work open: an open pull request, a queued task or another worker busy. Nobody else is ever sent it. A wake that finds nothing to do doubles the wait, up to an hour; real work or someone typing to it puts it back to 12 minutes. It isn’t woken while it’s paused, at the meeting table, or out of plan usage.`
      : 'A Chief whose round ended waits at its desk until someone types to it. Pick the one worker to wake, on this floor.';
    note.textContent = `${now} It starts turns by itself, so only admins set it${by ? `; set by ${by}${at ? ` ${timeAgo(at)}` : ''}` : ''}.`;
  };
  paint();
  const offs = [store.on('chiefWake', paint), store.on('workers', paint), store.on('me', paint), store.on('floor', paint)];
  return { row, note, off: () => offs.forEach((o) => o()) };
}
