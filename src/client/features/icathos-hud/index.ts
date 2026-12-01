/**
 * The Icathos HUD (I5): a read-only overlay over any map, and over the Commander view, in the Icathos
 * design system (HQ #64): a bar with the Claude plan's gauges, today's spend and how many wait on
 * you; the desks, each worker with its status; and the selected desk: what it's on, its pull
 * request, branch and usage, and its live terminal, as a preview. It shows the office's own state
 * and nothing else, and does nothing in the office: no buttons that act, only a toggle (I, or ☰ →
 * Icathos HUD), a pick of which desk to look at, and panels that fold away.
 *
 * Keyboard: I shows it and puts you in its desks list; ↑ ↓ (or Tab) move through it, Enter or Space
 * picks a desk, Esc gives the keys back to the office. While you're in it, the office's own keys
 * (walking, Tab for ☰) leave you be.
 */
import './ui.css';
import { DESK_BY_ID } from '../../../shared/layout';
import { fmtCost, type WorkerInfo } from '../../../shared/protocol';
import { shownRole } from '../../../shared/worker-identity';
import type { Ctx } from '../../core/context';
import type { Parts } from '../../core/parts';
import { store } from '../../state';
import { HUD_KEY } from '../../core/looks';
import { DEFAULT_MAP } from '../../../shared/maps';
import { $, h, timeAgo } from '../../ui/dom';
import { fmtReset } from '../../ui/limits';
import { engineLabel, providerUsageState, resolvedProvider } from '../../ui/provider';
import { openTerminalFor } from '../../ui/terminal';
import { usageLabel, usageTitle } from '../../ui/usage';
import { paintScreen } from '../workers/laptop';
import { STATUS_ICON, deskOrder, planGauges, selectedOf, statusOf, taskOf, waitingCount, type Gauge, type HudStatus } from './logic';
import { onSelect, pickedWorker, selectWorker } from './selection';

export type IcathosHudParts = Pick<Parts, 'worlds'>;

/** This browser's choice to show the HUD or not; until it makes one, it's shown on the Icathos map. */
const SHOWN_KEY = HUD_KEY;
/** Which of its panels this browser folded away. */
const FOLDED_KEY = 'agent-office.icathos.hud.folded';

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked: it lasts until the page goes
  }
}

/** A status chip: its icon and its word, in its colour (never the colour alone). */
function chip(s: { key: HudStatus; label: string }): HTMLElement {
  return h(`span.ihud-chip.s-${s.key}`, {}, h('span.ihud-chip-icon', { 'aria-hidden': 'true' }, STATUS_ICON[s.key]), s.label);
}

/** A gauge on the bar: label, track and value; a meter to a screen reader. */
function gauge(g: Gauge, now: number): HTMLElement {
  const reset = g.resetsAt ? `resets ${fmtReset(g.resetsAt, now)}` : '';
  return h(
    `div.ihud-gauge.l-${g.level}`,
    { role: 'meter', 'aria-label': g.label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': g.pct ?? null, 'aria-valuetext': reset ? `${g.text}, ${reset}` : g.text, title: reset ? `${g.label}: ${g.text}, ${reset}` : `${g.label}: ${g.text}` },
    h('span.ihud-gauge-label', {}, g.label),
    h('span.ihud-track', { 'aria-hidden': 'true' }, h('span.ihud-fill', { style: `width:${g.pct ?? 0}%` })),
    h('span.ihud-gauge-value', {}, g.level === 'over' ? `▲ ${g.text}` : g.text),
  );
}

/** Mounts the HUD and keeps it up to date. Returns its toggle, for the ☰ menu. */
export function installIcathosHud(ctx: Ctx, parts: IcathosHudParts) {
  const { plan } = parts.worlds;
  const folded = new Set((load(FOLDED_KEY) ?? '').split(',').filter(Boolean));

  // ---- The overlay -------------------------------------------------------------------------------------
  const bar = h('section.ihud-bar.ihud-panel', { 'aria-label': 'Icathos: usage and who needs you' });
  const deskList = h('ul.ihud-desk-list', { 'aria-label': 'Desks' });
  const deskCount = h('span.ihud-count');
  const desks = foldable('desks', 'Desks', deskCount, deskList);
  const selectedBody = h('div.ihud-selected-body');
  const selected = foldable('selected', 'Selected desk', null, selectedBody);
  // The live terminal preview: one canvas, painted again when the selected worker's screen changes.
  const canvas = h('canvas.ihud-term', { width: 960, height: 450 }) as HTMLCanvasElement;
  /** How many of the terminal's latest rows the preview shows, big enough to read (as the laptops do). */
  const PREVIEW_ROWS = 12;
  const g2d = canvas.getContext('2d');
  const root = h('div.ihud', { id: 'icathos-hud', role: 'region', 'aria-label': 'Icathos HUD (read only)' }, h('div.ihud-left', {}, bar, desks.section), selected.section);
  root.hidden = true;
  $('hud').append(root);

  /** A panel with a heading and a button that folds it away (and back), remembered in this browser. */
  function foldable(id: string, title: string, extra: HTMLElement | null, body: HTMLElement) {
    const headingId = `ihud-${id}-title`;
    const bodyId = `ihud-${id}-body`;
    body.id = bodyId;
    const fold = h('button.ihud-fold', { type: 'button', 'aria-controls': bodyId, 'aria-expanded': String(!folded.has(id)), title: `Fold away ${title.toLowerCase()}`, onclick: () => toggleFold() }, folded.has(id) ? '»' : '«');
    const section = h(`section.ihud-panel.ihud-${id}`, { 'aria-labelledby': headingId }, h('h2.ihud-title', { id: headingId }, title, extra, fold), body);
    function toggleFold() {
      if (folded.has(id)) folded.delete(id);
      else folded.add(id);
      save(FOLDED_KEY, [...folded].join(','));
      const open = !folded.has(id);
      fold.setAttribute('aria-expanded', String(open));
      fold.textContent = open ? '«' : '»';
      section.classList.toggle('folded', !open);
    }
    section.classList.toggle('folded', folded.has(id));
    return { section };
  }

  // ---- Showing it -------------------------------------------------------------------------------------
  /** Shown or not: this browser's choice, else on the Icathos map only. */
  const wantShown = () => {
    const saved = load(SHOWN_KEY);
    return saved === null ? store.map.pick === DEFAULT_MAP : saved === '1';
  };
  let shown = false;
  function apply() {
    const want = wantShown();
    if (want === shown) return;
    shown = want;
    root.hidden = !shown;
    // It shows what the side panels do (the workers, the spend, the limits): they step aside meanwhile.
    $('hud').classList.toggle('icathos-hud-on', shown);
    if (shown) renderAll();
  }
  /** Shows it or hides it (I, ☰ → Icathos HUD); shown from the keyboard, you're put in its desks list. */
  function toggle(focus = false) {
    save(SHOWN_KEY, shown ? '0' : '1');
    apply();
    if (shown && focus) focusDesk(selectedId());
  }
  store.on('map', apply);

  // ---- The bar ----------------------------------------------------------------------------------------
  function renderBar() {
    const now = Date.now();
    const gauges = planGauges(store.limits.windows, store.limits.at, now);
    const spend = store.usage;
    const waiting = waitingCount(store.workers.values());
    const budget = spend.budget ? Math.round((spend.today.cost / spend.budget) * 100) : undefined;
    bar.replaceChildren(
      h('div.ihud-mark', { 'aria-label': 'Icathos' }, h('span.ihud-glyph', { 'aria-hidden': 'true' }), h('span.ihud-word', { 'aria-hidden': 'true' }, 'ICATHOS')),
      ...(gauges.length ? gauges.map((g) => gauge(g, now)) : [h('div.ihud-gauge.l-unknown', { title: 'The Claude plan’s limits haven’t been read yet' }, h('span.ihud-gauge-label', {}, 'Claude limits'), h('span.ihud-gauge-value', {}, 'not read yet'))]),
      budget !== undefined
        ? gauge({ label: 'Spend today', pct: Math.min(100, budget), level: budget >= 85 ? 'over' : budget >= 70 ? 'warn' : 'ok', text: `${fmtCost(spend.today.cost)} of ${fmtCost(spend.budget!)}` }, now)
        : h('div.ihud-stat', { title: 'What the workers have spent since midnight (where their provider reports it)' }, h('span.ihud-gauge-label', {}, 'Spend today'), h('span.ihud-gauge-value', {}, fmtCost(spend.today.cost))),
      // The one live region: how many wait on you.
      h(
        `div.ihud-waiting${waiting ? '.on' : ''}`,
        { role: 'status', 'aria-live': 'polite' },
        waiting ? h('span', { 'aria-hidden': 'true' }, '◆ ') : null,
        waiting ? `${waiting} waiting on you` : 'Nobody waiting on you',
      ),
    );
  }

  // ---- The desks --------------------------------------------------------------------------------------
  /** The workers on this floor, in the desks list's order (the board agents at their kiosks too). */
  const workersNow = () => deskOrder(store.workers.values());
  const selectedId = () =>
    selectedOf(
      workersNow().map((w) => w.id),
      pickedWorker(),
      openTerminalFor(),
    );

  function focusDesk(id: string | null) {
    const btn = (id && deskList.querySelector<HTMLButtonElement>(`button[data-id="${CSS.escape(id)}"]`)) || deskList.querySelector<HTMLButtonElement>('button');
    btn?.focus();
  }

  function renderDesks() {
    const list = workersNow();
    const sel = selectedId();
    // Re-rendering keeps your place in the list.
    const had = (document.activeElement as HTMLElement | null)?.closest?.('.ihud-desk-list') ? (document.activeElement as HTMLElement).dataset.id : undefined;
    deskCount.textContent = list.length ? String(list.filter((w) => !DESK_BY_ID.get(w.deskId)?.station).length) : '';
    deskList.replaceChildren(
      ...list.map((w) => {
        const s = statusOf(w);
        const role = shownRole(w) ?? (DESK_BY_ID.get(w.deskId)?.station ? 'Board agent' : w.kind === 'shell' ? 'Shell' : undefined);
        return h(
          'li',
          {},
          h(
            `button.ihud-desk.s-${s.key}`,
            { type: 'button', 'data-id': w.id, 'aria-pressed': String(w.id === sel), 'aria-label': `${w.name}${role ? `, ${role}` : ''}: ${s.label}`, onclick: () => selectWorker(w.id) },
            h('span.ihud-dot', { style: `background:${w.color}`, 'aria-hidden': 'true' }),
            h('span.ihud-desk-text', {}, h('span.ihud-desk-name', {}, w.name), role ? h('span.ihud-desk-role', {}, role) : null),
            chip(s),
          ),
        );
      }),
    );
    if (!list.length) deskList.append(h('li.ihud-empty', {}, 'No workers on this floor yet'));
    if (had) focusDesk(had);
  }

  // ↑ ↓ Home End move through the desks; Enter or Space picks (the button does that itself).
  deskList.addEventListener('keydown', (e) => {
    const buttons = [...deskList.querySelectorAll<HTMLButtonElement>('button.ihud-desk')];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : null;
    if (to === null || !buttons.length) return;
    e.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, to))].focus();
  });

  // ---- The selected desk ------------------------------------------------------------------------------
  let paintedId: string | null = null;
  let paintedVersion = -2;
  let paintedAt = 0;
  let paintLater: ReturnType<typeof setTimeout> | null = null;

  /** Paints the selected worker's live terminal, when it's changed, at most five times a second. */
  function paintTerminal(force = false) {
    if (!shown || !g2d || folded.has('selected')) return;
    const id = selectedId();
    const screen = id ? store.screens.get(id) : undefined;
    const version = screen?.version ?? -1;
    if (!force && id === paintedId && version === paintedVersion) return;
    const wait = 200 - (performance.now() - paintedAt);
    if (!force && wait > 0) {
      paintLater ??= setTimeout(() => {
        paintLater = null;
        paintTerminal();
      }, wait);
      return;
    }
    paintedId = id;
    paintedVersion = version;
    paintedAt = performance.now();
    paintScreen(g2d, canvas.width, canvas.height, screen, 'No terminal output yet', PREVIEW_ROWS);
  }

  function fact(label: string, value: Node | string | null | undefined): HTMLElement | null {
    if (value === null || value === undefined || value === '') return null;
    return h('div.ihud-fact', {}, h('dt', {}, label), h('dd', {}, value));
  }

  function renderSelected() {
    const id = selectedId();
    const w: WorkerInfo | undefined = id ? store.workers.get(id) : undefined;
    if (!w) {
      selectedBody.replaceChildren(h('p.ihud-empty', {}, 'Pick a desk in the list (I, then ↑ ↓ and Enter), or open a worker’s terminal.'));
      return;
    }
    const s = statusOf(w);
    const desk = plan().byId.get(w.deskId) ?? DESK_BY_ID.get(w.deskId);
    const role = shownRole(w);
    const provider = w.kind === 'agent' ? resolvedProvider(w.provider, store.project) : undefined;
    const usage = w.kind === 'agent' && w.usage && providerUsageState(w.provider, store.project, w.usage) === 'tracked' ? h('span', { title: usageTitle(w.usage, provider) }, usageLabel(w.usage, provider)) : null;
    const pr = w.pr ? h('a', { href: w.pr.url, target: '_blank', rel: 'noopener noreferrer', title: `Open pull request #${w.pr.number} on GitHub (a new tab)` }, `#${w.pr.number}`, h('span.ihud-ext', { 'aria-hidden': 'true' }, ' ↗')) : w.prOpening ? 'opening…' : null;
    const waiting = (w.status === 'needs_input' || w.status === 'done') && w.waitingSince ? timeAgo(w.waitingSince) : null;
    selectedBody.replaceChildren(
      h(
        'div.ihud-who',
        {},
        h('span.ihud-avatar', { style: `background:${w.color}`, 'aria-hidden': 'true' }),
        h('div.ihud-who-text', {}, h('h3.ihud-who-name', {}, w.name), h('p.ihud-meta', {}, [role, w.kind === 'agent' ? engineLabel(w, store.project) : 'Shell', desk?.label].filter(Boolean).join(' · '))),
        chip(s),
      ),
      h(
        'dl.ihud-facts',
        {},
        fact('Task', taskOf(w) ?? 'Nothing yet'),
        w.activity && w.activity !== taskOf(w) ? fact('Doing', w.activity) : null,
        fact('Waiting', waiting ? `since ${waiting}` : null),
        fact('Pull request', pr),
        fact('Branch', w.worktree?.branch),
        w.lost ? fact('Worktree', 'deleted outside the office') : null,
        fact('Usage', usage),
        fact('Watching', w.viewers.length ? [...new Set(w.viewers)].join(', ') : null),
      ),
      h('div.ihud-term-head', {}, h('span', {}, 'Live terminal'), h('span.ihud-meta', {}, 'preview · read only')),
      canvas,
    );
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${w.name}’s terminal, as a picture (read only). Open its terminal to read or type.`);
    paintTerminal(true);
  }

  function renderAll() {
    if (!shown) return;
    renderBar();
    renderDesks();
    renderSelected();
  }

  store.on('workers', renderAll);
  store.on('limits', () => shown && renderBar());
  store.on('usage', () => shown && renderBar());
  store.on('screens', () => paintTerminal());
  onSelect(() => {
    if (!shown) return;
    renderDesks();
    renderSelected();
  });
  // Times ("since 4m") and stale gauges move on by themselves; opening a terminal changes the default pick.
  let lastTerminal: string | null = null;
  setInterval(() => {
    if (!shown) return;
    const t = openTerminalFor();
    if (t !== lastTerminal) {
      lastTerminal = t;
      renderDesks();
      renderSelected();
    }
  }, 1000);
  setInterval(() => shown && renderAll(), 30_000);

  // ---- Keys -------------------------------------------------------------------------------------------
  // In the HUD, keys are the HUD's (and the browser's: Tab, Enter, arrows); Esc gives them back to the office.
  ctx.keys.add('guard', (e) => {
    const inside = !!(e.target as Element | null)?.closest?.('#icathos-hud');
    if (inside && e.key === 'Escape') {
      (document.activeElement as HTMLElement | null)?.blur();
      ($('scene') as HTMLCanvasElement).focus({ preventScroll: true });
    }
    return inside;
  });
  ctx.keys.bind({ code: 'KeyI', run: () => toggle(true) });

  apply();
  return { toggle: () => toggle(false), shown: () => shown };
}
