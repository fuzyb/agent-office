// The top bar: the ICATHOS wordmark, the districts, the Claude and Codex usage bars, the gold
// Approvals button, and Update & restart. Built once; `update` changes text and attributes in place,
// so keyboard focus survives every data change.
import type { SyncStatus } from '../api/client.js';
import type { DistrictView } from './derive.js';
import { brandMark, h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { NOT_IN_FEED, districtNameNote, providerUsageLabel } from './feed-labels.js';
import { barWidth } from './format.js';
import type { BarView, ProviderView } from './usage-view.js';

/** The Approvals button's badge until Backend adds approvals to the feed. */
export const APPROVALS_LABEL = NOT_IN_FEED;

export interface TopBarModel {
  status: SyncStatus;
  districts: DistrictView[];
  selectedDistrict: string | null;
  /** `null` until a snapshot arrives. */
  usage: ProviderView[] | null;
}

export interface TopBarOptions {
  onDistrict(id: string): void;
  /** Why the Approvals button is disabled: approvals aren't in the feed yet. */
  approvalsUnavailable: string;
  /** The Task board tab was pressed: open the board. */
  onBoard(): void;
  /** Why Update & restart is disabled; the API has no update command (Stage 4). */
  updateUnavailable: string;
}

export interface TopBar {
  el: HTMLElement;
  /** The Task board tab, so focus can come back to it when the board closes. */
  boardTab: HTMLButtonElement;
  update(m: TopBarModel): void;
}

interface Meter {
  el: HTMLElement;
  fill: HTMLElement;
}

function meter(cls: string, label: string): Meter {
  const fill = h('div', { class: 'icp-bar-fill' });
  const el = h('div', { class: `icp-bar ${cls}`, role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  return { el, fill };
}

function setMeter(m: Meter, b: BarView): void {
  setAttrs(m.el, {
    'data-status': b.status,
    'data-warn': b.warn ? 'true' : null,
    'aria-valuenow': b.fill === null ? null : Math.round(barWidth(b.fill)),
    'aria-valuetext': b.describe,
  });
  m.fill.style.width = `${barWidth(b.fill)}%`;
}

interface UsageBlock {
  el: HTMLElement;
  update(v: ProviderView): void;
  /** Before the first snapshot: no figures at all, not "unknown". */
  waiting(): void;
}

function usageBlock(provider: 'claude' | 'codex', name: string): UsageBlock {
  const sessionValue = h('span', { class: 'icp-usage-value' });
  const weeklyValue = h('b', {});
  const todayValue = h('b', {});
  const session = meter('icp-bar-session', `${name} session`);
  const weekly = meter('icp-bar-weekly', `${name} weekly`);
  const el = h(
    'div',
    // Provider usage, shared by all of that provider's workers (the Chiefs' agreed label), never one worker's.
    { class: 'icp-usage', 'data-provider': provider, role: 'group', 'aria-label': `${name} usage, ${providerUsageLabel(provider)}, display only`, tabindex: 0 },
    h('div', { class: 'icp-usage-row' }, h('span', { class: 'icp-usage-name' }, `${name} · session`), sessionValue),
    session.el,
    h('div', { class: 'icp-usage-row icp-usage-sub' }, h('span', {}, 'weekly ', weeklyValue), h('span', { class: 'icp-today' }, 'today ', todayValue)),
    weekly.el,
  );
  return {
    el,
    update(v) {
      setText(sessionValue, v.session.note ? `${v.session.value} · ${v.session.note}` : v.session.value);
      setText(weeklyValue, v.weekly.note && v.weekly.status !== 'fresh' ? `${v.weekly.value} · ${v.weekly.note}` : v.weekly.value);
      setText(todayValue, v.today.value);
      setAttrs(el, {
        'data-session': v.session.status,
        'data-weekly': v.weekly.status,
        'data-today': v.today.status,
        title: `${name} usage: ${providerUsageLabel(provider)} (display only).\n${v.session.describe}\n${v.weekly.describe}\n${v.today.describe}`,
      });
      setMeter(session, v.session);
      setMeter(weekly, v.weekly);
    },
    waiting() {
      for (const t of [sessionValue, weeklyValue, todayValue]) setText(t, '…');
      setAttrs(el, { 'data-session': 'waiting', 'data-weekly': 'waiting', 'data-today': null, title: `${name} usage (${providerUsageLabel(provider)}): waiting for the first snapshot.` });
      const w: BarView = { status: 'unknown', fill: null, value: '…', note: null, warn: false, describe: 'waiting for data' };
      setMeter(session, w);
      setMeter(weekly, w);
    },
  };
}

export function createTopBar(opts: TopBarOptions): TopBar {
  const nav = h('nav', { class: 'icp-districts', 'aria-label': 'Districts' });
  const usage = { claude: usageBlock('claude', 'Claude'), codex: usageBlock('codex', 'Codex') };

  // Approvals aren't in the feed yet (the Chiefs' agreed label), so there is no count to show and no
  // tray to open: the button says so and is disabled.
  const count = h('span', { class: 'icp-count' }, APPROVALS_LABEL);
  const approvalsNote = h('span', { class: 'icp-sr', id: uid('icp-approvals-why') });
  const approvals = h('button', { type: 'button', class: 'icp-approvals', 'aria-label': `Approvals: ${APPROVALS_LABEL}` }, 'Approvals ', count);
  markUnavailable(approvals, opts.approvalsUnavailable, approvalsNote);

  const updateNote = h('span', { class: 'icp-sr', id: uid('icp-update-why') });
  const update = h('button', { type: 'button', class: 'icp-update' }, 'Update & restart');
  markUnavailable(update, opts.updateUnavailable, updateNote);

  // The mockup's "Task board" tab (idea from the Scene desk's icathos/scene-hud hud.ts): it opens the
  // Task board screen (../board/) over the map; the board's "Back to map" closes it again.
  const board = h('button', { type: 'button', class: 'icp-board-tab', 'aria-expanded': 'false' }, 'Task board');
  board.addEventListener('click', () => opts.onBoard());

  const conn = h('span', { class: 'icp-conn', role: 'status', tabindex: 0 });
  const usageGroup = h('div', { class: 'icp-usage-group', role: 'group' }, usage.claude.el, usage.codex.el);

  const el = h(
    'header',
    { class: 'icp-topbar icp-interactive' },
    h('div', { class: 'icp-brand' }, brandMark(), h('span', { class: 'icp-wordmark' }, 'ICATHOS')),
    nav,
    board,
    h('div', { class: 'icp-spacer' }),
    conn,
    usageGroup,
    approvals,
    approvalsNote,
    update,
    updateNote,
  );

  let navKey = '';
  const navButtons = new Map<string, HTMLButtonElement>();

  return {
    el,
    boardTab: board,
    update(m) {
      // Fail closed: only exactly `live` drops the badge. Anything else is said plainly; the figures
      // below are then the last synced ones (or none).
      setText(conn, m.status === 'live' ? '' : m.status === 'connecting' ? 'Connecting… · not live' : 'Resyncing · not live');
      setAttrs(conn, {
        title:
          m.status === 'live'
            ? null
            : m.status === 'connecting'
              ? 'Not live: waiting for the first snapshot.'
              : 'Not live: the feed may have a gap it has not caught up on yet. The figures shown are the last synced ones and may be out of date.',
      });
      setAttrs(el, { 'data-status': m.status });
      const notLive = m.status !== 'live' ? 'Not live, last synced figures: ' : '';
      setAttrs(usageGroup, { 'aria-label': `${notLive}provider usage limits, each shared by all of that provider's workers, display only` });

      const key = m.districts.map((d) => `${d.id}:${d.name}`).join('|');
      if (key !== navKey) {
        navKey = key;
        const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.district : undefined;
        navButtons.clear();
        nav.replaceChildren(
          ...m.districts.map((d) => {
            // No "· paused" suffix: pause is not a Stage 2 state (stage.ts). The snapshot has district
            // ids only: the name shown is the id in title case, and the district's real name and
            // milestone are not in the feed yet, so the tooltip and accessible name say so (the
            // accessible name starts with the visible text).
            const note = districtNameNote(d.id);
            const b = h('button', { type: 'button', class: 'icp-district', 'data-district': d.id, title: note, 'aria-label': `${d.name}: ${note}` }, d.name);
            b.addEventListener('click', () => opts.onDistrict(d.id));
            navButtons.set(d.id, b);
            return b;
          }),
        );
        if (focused) navButtons.get(focused)?.focus();
      }
      for (const [id, b] of navButtons) setAttrs(b, { 'aria-pressed': id === m.selectedDistrict ? 'true' : 'false' });

      if (m.usage) {
        for (const v of m.usage) {
          const b = usage[v.provider];
          b.update(v);
          if (m.status !== 'live') b.el.title = `NOT LIVE (${m.status}): the last synced figures, which may be out of date.\n${b.el.title}`;
        }
      }
      else for (const b of Object.values(usage)) b.waiting();

    },
  };
}
