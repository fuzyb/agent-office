// The HUD over the map, laid out as in the approved command-map mockup: the top bar (wordmark, districts,
// Claude and Codex usage, Approvals, Update & restart), the morning rundown and districts on the left, the
// selected unit's card on the right, and the chat bar and team channel along the bottom.
//
// Everything shown comes from the feed. What isn't built yet (chat, the board, the Approvals tray, Update &
// restart, the unit commands) is shown disabled, with the reason, never faked.
import type { Snapshot, Unit } from '../scene/feed/contract.js';
import { PALETTE } from '../scene/palette.js';
import { noCommands, unitCard, type CommandAvailability } from './card.js';
import { fill, h } from './dom.js';
import { DASH, clockTime, usageView, type BarView } from './usage.js';
import './hud.css';

export interface HudOptions {
  /** The current time in ms (the fixture's clock while on sample data). */
  now(): number;
  timeZone?: string;
  commands?: CommandAvailability;
}

export interface Hud {
  element: HTMLElement;
  render(snapshot: Snapshot, selected: string | null): void;
}

const LATER = {
  nav: 'Other districts and the task board arrive in Stage 3.',
  approvals: 'The Approvals tray arrives in Stage 4. The count is live from the feed.',
  update: 'Update & restart arrives in Stage 4.',
  chat: 'Chat arrives in Stage 3.',
};

const BAR_COLOR = { claude: PALETTE.claudeBar, codex: PALETTE.codexBar } as const;
const DISTRICT_COLOR = [PALETTE.cyan, PALETTE.violet, '#7ef0a8'];

/** A plain progress bar (districts, tasks): a number, or none. */
function plain(pct: number | null): BarView {
  return { status: pct === null ? 'unknown' : 'fresh', pct, text: pct === null ? 'unknown' : `${pct}%`, resets: '', age: '', reason: '', warn: false };
}

function bar(b: BarView, color: string, label: string): HTMLElement {
  const known = b.pct !== null;
  if (b.status === 'stale') color = '#6c7190'; // a stale number is shown greyed
  return h(
    'div',
    { class: `ic-bar${known ? '' : ' ic-bar--unknown'}`, role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': known ? b.pct : undefined, 'aria-valuetext': b.text },
    known ? h('div', { class: `ic-bar__fill${b.warn ? ' ic-bar__fill--warn' : ''}`, style: { width: `${b.pct}%`, background: b.warn ? PALETTE.gold : color } }) : null,
  );
}

export function createHud(root: HTMLElement, opts: HudOptions): Hud {
  const can = opts.commands ?? noCommands;
  const el = h('div', { class: 'ic-hud' });
  root.appendChild(el);

  // the top bar
  const brand = h('div', { class: 'ic-brand' });
  brand.innerHTML =
    '<svg width="22" height="26" viewBox="0 0 22 26" aria-hidden="true"><path d="M11 1 L20 13 L11 25 L2 13 Z" fill="none" stroke="#3ee6ff" stroke-width="2"/><path d="M11 6 L15 13 L11 20 L7 13 Z" fill="#3ee6ff"/></svg><span class="ic-wordmark">ICATHOS</span>';
  const nav = h('nav', { class: 'ic-nav', 'aria-label': 'Districts' });
  const usage = h('div', { class: 'ic-usages' });
  const approvals = h('button', { type: 'button', class: 'ic-approvals', 'aria-disabled': 'true', title: LATER.approvals });
  const update = h('button', { type: 'button', class: 'ic-ghost', disabled: true, title: LATER.update }, 'Update & restart');
  el.appendChild(h('header', { class: 'ic-top' }, brand, nav, h('div', { class: 'ic-spacer' }), h('div', { class: 'ic-top__right' }, usage, approvals, update)));

  // the left column
  const rundown = h('section', { class: 'ic-panel ic-rundown', 'aria-label': 'Morning rundown' });
  const districts = h('section', { class: 'ic-panel ic-districts', 'aria-label': 'Districts' });
  el.appendChild(h('aside', { class: 'ic-left' }, rundown, districts));

  // the unit card
  const card = h('aside', { class: 'ic-panel ic-card', 'aria-label': 'Selected unit', 'aria-live': 'polite' });
  el.appendChild(card);

  // the bottom: chat and team channel
  const chat = h('div', { class: 'ic-panel ic-chat' });
  const channel = h('div', { class: 'ic-panel ic-channel', 'aria-label': 'Team channel' });
  el.appendChild(h('div', { class: 'ic-bottom' }, chat, channel));

  const nameOf = (s: Snapshot, id: string): { name: string; color: string } => {
    const u = s.units.find((x) => x.id === id);
    return u ? { name: u.name, color: u.provider === 'claude' ? PALETTE.claudeBar : PALETTE.codexBar } : { name: id, color: PALETTE.textSoft };
  };

  let lastNav = '';
  return {
    element: el,
    render(s, selected) {
      const now = opts.now();
      // districts nav (only the current district is live in Stage 2)
      const navKey = s.districts.map((d) => `${d.id}${d.paused}`).join();
      if (navKey !== lastNav) {
        lastNav = navKey;
        fill(
          nav,
          ...s.districts.map((d, n) =>
            n === 0
              ? h('a', { class: 'ic-nav__item ic-nav__item--on', 'aria-current': 'page' }, d.name)
              : h('span', { class: 'ic-nav__item', 'aria-disabled': 'true', title: LATER.nav }, d.paused ? `${d.name} · paused` : d.name),
          ),
          h('span', { class: 'ic-nav__item', 'aria-disabled': 'true', title: LATER.nav }, 'Task board'),
        );
      }

      // usage: Claude and Codex, session and weekly, today's share
      fill(
        usage,
        ...(['claude', 'codex'] as const).map((p) => {
          const v = usageView(p, s.usage.find((u) => u.provider === p), now, opts.timeZone);
          const win = v.session;
          const right = win.pct === null ? DASH : `${win.text}${win.age ? ` · ${win.age}` : win.resets ? ` · ${win.resets}` : ''}`;
          return h(
            'div',
            { class: `ic-usage${v.stale ? ' ic-usage--stale' : ''}`, title: v.note, 'data-provider': p },
            h('div', { class: 'ic-usage__row' }, h('span', {}, `${v.label} · session`), h('span', { class: win.status === 'stale' ? 'ic-stale' : win.warn ? 'ic-warn' : '', title: win.reason || undefined }, right)),
            bar(v.session, BAR_COLOR[p], `${v.label} session usage`),
            h('div', { class: 'ic-usage__row ic-usage__row--dim' }, h('span', { title: v.weekly.reason || undefined }, `weekly ${v.weekly.text}`), h('span', { title: v.today.reason || "Today's share of the weekly limit (display only)" }, v.today.pct === null ? `today ${DASH}` : `today ${v.today.text} of weekly`)),
            h('span', { class: 'ic-sr' }, v.note),
          );
        }),
      );
      fill(approvals, 'Approvals ', h('span', { class: 'ic-approvals__n' }, s.approvalsPending === null ? '?' : String(s.approvalsPending)));

      // the rundown: the Chief's note, with counts that are the feed's own
      const working = s.units.filter((u) => u.state === 'working').length;
      const r = s.rundown;
      const tile = (n: number | null, label: string, color: string) => h('div', { class: 'ic-tile' }, h('div', { class: 'ic-tile__n', style: { color } }, n === null ? '–' : String(n)), h('div', { class: 'ic-tile__label' }, label));
      fill(
        rundown,
        h('div', { class: 'ic-h' }, 'Morning rundown'),
        h('div', { class: 'ic-sub' }, r ? `From ${r.from} · ${clockTime(Date.parse(r.at), opts.timeZone)}` : 'No rundown yet'),
        h(
          'div',
          { class: 'ic-tiles' },
          tile(r?.shipped ?? null, 'shipped overnight', '#7ef0a8'),
          tile(working, 'in progress', '#7ee8ff'),
          tile(r?.blocked ?? null, 'blocked', '#ff9b8a'),
          tile(s.approvalsPending, 'need you', '#f6d98a'),
        ),
        r?.note ? h('p', { class: 'ic-note' }, r.note) : null,
      );

      // districts: tasks done towards each milestone
      fill(
        districts,
        h('div', { class: 'ic-h' }, 'Districts'),
        ...s.districts.map((d, n) => {
          const known = d.tasksDone !== null && d.tasksPlanned !== null && d.tasksPlanned > 0;
          const pct = known ? Math.round((d.tasksDone! / d.tasksPlanned!) * 100) : null;
          const color = d.paused ? '#6c7190' : DISTRICT_COLOR[n % DISTRICT_COLOR.length];
          return h(
            'div',
            { class: 'ic-district' },
            h('div', { class: 'ic-usage__row' }, h('span', {}, `${d.name} · ${d.milestone}${d.paused ? ' (paused)' : ''}`), h('span', { style: { color: pct === null ? PALETTE.textDim : color } }, pct === null ? 'unknown' : `${d.tasksDone} of ${d.tasksPlanned}`)),
            bar(plain(pct), color, `${d.name} progress`),
          );
        }),
      );

      // the unit card
      const u: Unit | undefined = selected ? s.units.find((x) => x.id === selected) : undefined;
      if (!u) {
        fill(card, h('div', { class: 'ic-h' }, 'No unit selected'), h('p', { class: 'ic-note' }, 'Click a unit on the map, or its name, to see its task, progress, last message and usage.'));
      } else {
        const v = unitCard(u, now, can);
        const reasons = [...new Set(v.buttons.filter((b) => !b.enabled).map((b) => b.reason))];
        fill(
          card,
          h(
            'div',
            { class: 'ic-card__head' },
            h('div', { class: 'ic-card__swatch', style: { background: v.cloak } }),
            h('div', { class: 'ic-card__who' }, h('div', { class: 'ic-card__name' }, v.name), h('div', { class: 'ic-sub' }, v.subtitle)),
            h('span', { class: 'ic-chip', style: { color: v.stateColor, borderColor: v.stateColor } }, v.state),
          ),
          h('div', { class: 'ic-label-sm' }, 'CURRENT TASK'),
          h('div', { class: 'ic-card__task' }, v.task),
          h('div', { class: 'ic-usage__row ic-usage__row--dim ic-gap' }, h('span', {}, v.steps), h('span', {}, v.pct === null ? '' : `${v.pct}%`)),
          bar(plain(v.pct), v.stateColor, `${v.name} task progress`),
          h('div', { class: 'ic-term' }, ...v.log.map((l) => h('div', {}, l))),
          h('div', { class: 'ic-label-sm ic-gap' }, 'LAST MESSAGE', v.lastMessageWhen ? h('span', { class: 'ic-when' }, ` · ${v.lastMessageWhen}`) : null),
          h('div', { class: 'ic-card__msg' }, v.lastMessage),
          h('div', { class: 'ic-usage__row ic-gap' }, h('span', { class: 'ic-label-sm' }, 'USAGE'), h('span', { class: v.usage === 'unknown' ? 'ic-dim' : '' }, v.usage)),
          h('div', { class: 'ic-media' }, 'Latest screenshot or recording appears here'),
          h(
            'div',
            { class: 'ic-buttons' },
            ...v.buttons.map((b, n) => h('button', { type: 'button', class: n === 0 ? 'ic-btn ic-btn--primary' : 'ic-btn', disabled: !b.enabled, title: b.reason || undefined, 'data-command': b.kind }, b.label)),
          ),
          reasons.length ? h('p', { class: 'ic-reason' }, ...reasons) : null,
        );
      }

      // the chat bar (Stage 3) and the team channel
      const target = u ? u.short : null;
      fill(
        chat,
        h(
          'div',
          { class: 'ic-talkto', role: 'group', 'aria-label': 'Talk to' },
          h('button', { type: 'button', class: 'ic-pill', disabled: true, title: LATER.chat }, 'Chief'),
          target ? h('button', { type: 'button', class: 'ic-pill ic-pill--on', disabled: true, title: LATER.chat }, target) : null,
          h('button', { type: 'button', class: 'ic-pill', disabled: true, title: LATER.chat }, 'District'),
        ),
        h('label', { class: 'ic-sr', for: 'ic-msg' }, 'Message'),
        h('input', { id: 'ic-msg', class: 'ic-input', type: 'text', disabled: true, placeholder: u ? `Message ${u.name}… (chat arrives in Stage 3)` : 'Chat arrives in Stage 3', title: LATER.chat }),
        h('button', { type: 'button', class: 'ic-btn ic-btn--primary ic-send', disabled: true, title: LATER.chat }, 'Send'),
      );
      fill(
        channel,
        h('div', { class: 'ic-channel__h' }, 'TEAM CHANNEL'),
        ...s.channel.slice(-2).map((m) => {
          const a = nameOf(s, m.from);
          const b = nameOf(s, m.to);
          return h('div', { class: 'ic-channel__msg' }, h('span', { style: { color: a.color } }, a.name), ' → ', h('span', { style: { color: b.color } }, b.name), `: ${m.text}`);
        }),
      );
      card.dataset.unit = u?.id ?? '';
    },
  };
}
