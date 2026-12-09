// The top bar: the ICATHOS wordmark, the districts, the Task board and Sites tabs, the Claude and Codex usage
// bars, the gold Approvals button, and Update & restart. Built once; `update` changes text and attributes in
// place, so keyboard focus survives every data change.
//
// The ways into the Stage 4 screens, each only when the host gives the screen a source (panels.ts):
// - Approvals opens the Approvals tray; its badge is the count the approvals stream reports ("N waiting"), or
//   "not in the feed yet" when the office's feed has no approvals list;
// - the usage bars open the Ledger (they are its way in, as the plan has it);
// - the Sites tab opens the Sites panel;
// - Update & restart opens the Update screen, once the office's update service is known to be there (L7);
// - Hire opens the Hire sheet (terminals and hiring PR-E) once the live feed's hiring read answers; otherwise it is
//   off, with why (the labelled fixture, not the owner, no office).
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
  /**
   * The approvals stream's counts, when the host gives one: `inFeed` false when the office's feed has no approvals
   * list (said as "not in the feed yet", never as 0). Absent: no approvals source (the button stays off).
   */
  approvals?: { inFeed: boolean; waiting: number; held: number };
  /**
   * Update & restart, when the host gives an update source: why the button is off (null: it opens the Update
   * screen) and its text. Absent: no source (the button stays off with `updateUnavailable`).
   */
  update?: { reason: string | null; text: string };
  /** Hire, when the host gives a hiring source: why the button is off (null: it opens the Hire sheet). */
  hire?: { reason: string | null };
}

export interface TopBarOptions {
  onDistrict(id: string): void;
  /** Why the Approvals button is disabled: approvals aren't in the feed yet. */
  approvalsUnavailable: string;
  /** The Task board tab was pressed: open the board. */
  onBoard(): void;
  /** Why Update & restart is disabled without an update source (this feed has no update command). */
  updateUnavailable: string;
  /** Update & restart was pressed: open the Update screen. Absent: the button is off, with `updateUnavailable`. */
  onUpdate?(): void;
  /** The Approvals button was pressed: open the tray. Absent: the button is off, with `approvalsUnavailable`. */
  onApprovals?(): void;
  /** A usage bar was pressed: open the Ledger. Absent: the bars are display only. */
  onLedger?(): void;
  /** The Sites tab was pressed: open the Sites panel. Absent: no Sites tab. */
  onSites?(): void;
  /** Why Hire is disabled without a hiring source. */
  hireUnavailable?: string;
  /** Hire was pressed: open the Hire sheet. Absent: the button is off, with `hireUnavailable`. */
  onHire?(): void;
}

export interface TopBar {
  el: HTMLElement;
  /** The Task board tab, so focus can come back to it when the board closes. */
  boardTab: HTMLButtonElement;
  /** The Approvals button, the Sites tab and the usage bars, so focus can come back to them when a screen closes. */
  approvalsButton: HTMLButtonElement;
  sitesTab: HTMLButtonElement | null;
  ledgerEntry: HTMLElement;
  /** Update & restart, so focus can come back to it when the Update screen closes. */
  updateButton: HTMLButtonElement;
  /** Hire, so focus can come back to it when the Hire sheet closes. */
  hireButton: HTMLButtonElement;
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

function usageBlock(provider: 'claude' | 'codex', name: string, onLedger?: () => void): UsageBlock {
  // With a Ledger, the bar is its way in (a button); without one, display only.
  const what = onLedger ? 'opens the Ledger' : 'display only';
  const sessionValue = h('span', { class: 'icp-usage-value' });
  const weeklyValue = h('b', {});
  const todayValue = h('b', {});
  const session = meter('icp-bar-session', `${name} session`);
  const weekly = meter('icp-bar-weekly', `${name} weekly`);
  const el = h(
    'div',
    // Provider usage, shared by all of that provider's workers (the Chiefs' agreed label), never one worker's.
    { class: 'icp-usage', 'data-provider': provider, role: onLedger ? 'button' : 'group', 'aria-label': `${name} usage, ${providerUsageLabel(provider)}, ${what}`, tabindex: 0, 'data-opens': onLedger ? 'ledger' : null },
    h('div', { class: 'icp-usage-row' }, h('span', { class: 'icp-usage-name' }, `${name} · session`), sessionValue),
    session.el,
    h('div', { class: 'icp-usage-row icp-usage-sub' }, h('span', {}, 'weekly ', weeklyValue), h('span', { class: 'icp-today' }, 'today ', todayValue)),
    weekly.el,
  );
  if (onLedger) {
    el.addEventListener('click', () => onLedger());
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onLedger();
      }
    });
  }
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
        title: `${name} usage: ${providerUsageLabel(provider)} (${what}).\n${v.session.describe}\n${v.weekly.describe}\n${v.today.describe}`,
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
  const usage = { claude: usageBlock('claude', 'Claude', opts.onLedger), codex: usageBlock('codex', 'Codex', opts.onLedger) };

  // Without an approvals source there is no count to show and no tray to open: the button says so and is
  // disabled. With one, it opens the tray, and its badge is what the stream reports (update below).
  const count = h('span', { class: 'icp-count' }, APPROVALS_LABEL);
  const approvalsNote = h('span', { class: 'icp-sr', id: uid('icp-approvals-why') });
  const approvals = h('button', { type: 'button', class: 'icp-approvals', 'aria-label': `Approvals: ${APPROVALS_LABEL}` }, 'Approvals ', count);
  markUnavailable(approvals, opts.onApprovals ? null : opts.approvalsUnavailable, approvalsNote);
  if (opts.onApprovals) {
    setAttrs(approvals, { 'aria-expanded': 'false' });
    approvals.addEventListener('click', () => opts.onApprovals?.());
  }

  const updateNote = h('span', { class: 'icp-sr', id: uid('icp-update-why') });
  const update = h('button', { type: 'button', class: 'icp-update' }, 'Update & restart');
  // Without an update source it stays off with its reason. With one, the source decides (update below): off with
  // why until the office's update service is known to be there, then it opens the Update screen.
  markUnavailable(update, opts.updateUnavailable, updateNote);
  if (opts.onUpdate) {
    setAttrs(update, { 'aria-expanded': 'false' });
    update.addEventListener('click', () => !update.disabled && opts.onUpdate?.());
  }

  // Hire (PR-E): off with its reason until the host's hiring source says it may open the Hire sheet (update below).
  const hireNote = h('span', { class: 'icp-sr', id: uid('icp-hire-why') });
  const hire = h('button', { type: 'button', class: 'icp-hire', 'data-action': 'hire' }, 'Hire');
  markUnavailable(hire, opts.hireUnavailable ?? 'Hire is not available here.', hireNote);
  if (opts.onHire) {
    setAttrs(hire, { 'aria-expanded': 'false' });
    hire.addEventListener('click', () => !hire.disabled && opts.onHire?.());
  }

  // The mockup's "Task board" tab (idea from the Scene desk's icathos/scene-hud hud.ts): it opens the
  // Task board screen (../board/) over the map; the board's "Back to map" closes it again.
  const board = h('button', { type: 'button', class: 'icp-board-tab', 'aria-expanded': 'false' }, 'Task board');
  board.addEventListener('click', () => opts.onBoard());
  // The mockup's "Sites" tab: the Sites panel over the map (read only), when the host gives it a source.
  const sites = opts.onSites ? h('button', { type: 'button', class: 'icp-board-tab icp-sites-tab', 'aria-expanded': 'false' }, 'Sites') : null;
  sites?.addEventListener('click', () => opts.onSites?.());

  const conn = h('span', { class: 'icp-conn', role: 'status', tabindex: 0 });
  const usageGroup = h('div', { class: 'icp-usage-group', role: 'group' }, usage.claude.el, usage.codex.el);

  const el = h(
    'header',
    { class: 'icp-topbar icp-interactive' },
    h('div', { class: 'icp-brand' }, brandMark(), h('span', { class: 'icp-wordmark' }, 'ICATHOS')),
    nav,
    board,
    sites,
    h('div', { class: 'icp-spacer' }),
    conn,
    usageGroup,
    approvals,
    approvalsNote,
    hire,
    hireNote,
    update,
    updateNote,
  );

  let navKey = '';
  const navButtons = new Map<string, HTMLButtonElement>();

  return {
    el,
    boardTab: board,
    approvalsButton: approvals,
    sitesTab: sites,
    ledgerEntry: usage.claude.el,
    updateButton: update,
    hireButton: hire,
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

      // The approvals stream's count, said as the stream reports it: "N waiting" (and held), or not in the feed.
      if (opts.onApprovals && m.approvals) {
        const a = m.approvals;
        const said = !a.inFeed ? APPROVALS_LABEL : a.held ? `${a.waiting} waiting · ${a.held} held` : `${a.waiting} waiting`;
        setText(count, a.inFeed ? String(a.waiting) : APPROVALS_LABEL);
        setAttrs(count, { 'data-in-feed': a.inFeed ? 'true' : 'false' });
        setAttrs(approvals, { 'aria-label': `Approvals: ${said}. Opens the Approvals tray.`, title: `Approvals: ${said}` });
      }

      if (opts.onUpdate && m.update) {
        setText(update, m.update.text);
        markUnavailable(update, m.update.reason, updateNote);
        if (!m.update.reason) setAttrs(update, { title: `${m.update.text}: opens the Update screen.` });
      }

      if (opts.onHire && m.hire) {
        markUnavailable(hire, m.hire.reason, hireNote);
        if (!m.hire.reason) setAttrs(hire, { title: 'Hire an agent: opens the Hire sheet.' });
      }

    },
  };
}
