// The panels' mount point: one DOM overlay the Scene desk places over its canvas.
//
//   const panels = mountPanels(document.getElementById('app')!, { onSelectWorker });
//   store = new ClientStore({ send, onChange: (state, status) => panels.update(state, status) });
//   // when the player clicks a unit on the map:
//   panels.select(workerId);
//
// The overlay is `position: absolute; inset: 0` above the canvas and lets pointer events through
// everywhere except on the panels themselves, so the map stays clickable between them.
// Every number and state it shows comes from the snapshot it was given; nothing is invented.
//
// Layout (the mockup's command map): the top bar; the rundown and districts on the left; the unit
// card on the right; the chat bar and team channel along the bottom.
import { createChatBar } from './chatbar.js';
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { WorkerId } from '../api/model.js';
import type { Command, CommandResult } from '../api/protocol.js';
import { districtViews } from './derive.js';
import type { Rundown, RundownKind } from './rundown-shim.js';
import { defaultKind, rundownView } from './rundown-view.js';
import { h, setText } from './dom.js';
import { createSyncGuard } from './sync-view.js';
import { createLeftColumn } from './sidepanels.js';
import { chiefOf, districtRows, unitView } from './side-view.js';
import { createTopBar } from './topbar.js';
import { createUnitCard } from './unitcard.js';
import { usageViews } from './usage-view.js';

export interface PanelsOptions {
  /** The clock for ageing readings and reset times (ms). Defaults to Date.now. Tests pass a fixed one. */
  now?: () => number;
  /** The owner's time zone when a usage entry does not carry one. */
  timeZone?: string;
  /** Re-render every this many ms so ages and stale marks stay true; 0 turns it off (manual clocks). */
  tickMs?: number;
  /** The player picked a unit from a panel (Scene highlights it). */
  onSelectWorker?(id: WorkerId | null): void;
  /** The player picked a district in the top bar. */
  onDistrict?(id: string): void;
  /** Turn transitions off (the system setting already does; this is for ?motion=reduced). */
  reducedMotion?: boolean;
  /**
   * Sends a unit-card or chat command (Talk, Send home) and resolves with the contract's result.
   * Without it, the panels have no command channel and those buttons say so.
   */
  onCommand?(command: Command): Promise<CommandResult>;
  /**
   * TEMPORARY stand-in for fuzyb/agent-office#40's `composeRundown` until it is on main: the composed
   * morning rundown or evening wrap-up for `kind`, or `null` when there is none. Without it the
   * rundown says "not in the feed yet". The panels never compose a rundown themselves; when
   * fuzyb/agent-office#40 merges they call `composeRundown` and this option goes.
   */
  rundown?(kind: RundownKind): Rundown | null;
}

export interface Panels {
  /** The overlay element (`.icp-overlay`), a child of the host. */
  readonly root: HTMLElement;
  /** Feed every ClientStore change here. */
  update(state: Snapshot | null, status: SyncStatus): void;
  /** The unit selected on the map (or `null`). */
  select(id: WorkerId | null): void;
  readonly selected: WorkerId | null;
  /** Re-render with the current clock. */
  refresh(): void;
  setReducedMotion(reduced: boolean): void;
  destroy(): void;
}

export const UPDATE_UNAVAILABLE = 'Update & restart is not available yet: the API has no update command until Stage 4.';
export const APPROVALS_UNAVAILABLE = "Approvals aren't in the feed yet, so there is no count and no tray to open.";
export const BOARD_UNAVAILABLE = 'The Task board screen comes in the next panels PR.';

export function mountPanels(host: HTMLElement, opts: PanelsOptions = {}): Panels {
  const now = opts.now ?? (() => Date.now());
  const tz = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  let state: Snapshot | null = null;
  let status: SyncStatus = 'connecting';
  let selected: WorkerId | null = null;
  let district: string | null = null;
  const guard = createSyncGuard();

  const topbar = createTopBar({
    onDistrict(id) {
      district = id;
      render();
      opts.onDistrict?.(id);
    },
    approvalsUnavailable: APPROVALS_UNAVAILABLE,
    boardUnavailable: BOARD_UNAVAILABLE,
    updateUnavailable: UPDATE_UNAVAILABLE,
  });

  const send = opts.onCommand ? (c: Command) => opts.onCommand!(c) : undefined;
  // The briefing on show: the morning rundown or the evening wrap-up by the owner's clock, until the
  // owner picks one with the panel's switch.
  let kind: RundownKind | null = null;
  const left = createLeftColumn((k) => {
    kind = k;
    render();
  });
  const chat = createChatBar(send);
  const card = createUnitCard({ onCommand: send, onTalk: () => chat.aim('unit') });

  const origin = h('div', { class: 'icp-origin', role: 'note', hidden: true });
  const root = h('div', { class: 'icp-overlay', 'data-icathos-panels': '' }, topbar.el, origin, left.el, card.el, chat.el);
  root.classList.toggle('icp-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  function render(): void {
    const t = now();
    // Never "live" unless the store says exactly live, there is a snapshot, and it doesn't go backwards
    // within its epoch (sync-view.ts).
    const shown = guard.shown(state, status);
    const districts = state ? districtViews(state) : [];
    if (!districts.some((d) => d.id === district)) district = districts[0]?.id ?? null;
    topbar.update({
      status: shown,
      districts,
      selectedDistrict: district,
      usage: state ? usageViews(state.usage, t, tz) : null,
    });
    // The team channel and the Approvals count are "not in the feed yet" (feed-labels.ts). The rundown
    // is the composed one (Stage 3), or "not in the feed yet" without a source.
    const shownKind = kind ?? defaultKind(t, tz);
    const composed = state && opts.rundown ? opts.rundown(shownKind) : null;
    left.update(state !== null, state ? districtRows(state) : [], composed ? rundownView(composed) : null, shownKind);
    const unit = state ? unitView(state, selected, t, tz) : null;
    card.update(unit);
    const chief = state ? chiefOf(state) : null;
    chat.update({
      chief: chief ? { id: chief.id, name: chief.name } : null,
      unit: unit ? { id: unit.id, name: unit.name } : null,
      ready: state !== null,
    });
    // Fixture data must say so on screen (api/README.md), from the snapshot or the rundown.
    const labels = [state?.origin.kind === 'fixture' ? state.origin.label : null, composed?.origin.kind === 'fixture' ? composed.origin.label : null];
    const said = [...new Set(labels.filter((l): l is string => l !== null))];
    origin.hidden = said.length === 0;
    setText(origin, said.join(' · '));
    root.dataset.status = shown;
  }

  const tick = opts.tickMs ?? 30_000;
  const timer = tick > 0 ? setInterval(render, tick) : null;
  render();

  return {
    root,
    update(s, st) {
      state = s;
      status = st;
      if (selected && s && !s.workers.some((w) => w.id === selected)) selected = null;
      render();
    },
    select(id) {
      selected = id;
      render();
    },
    get selected() {
      return selected;
    },
    refresh: render,
    setReducedMotion(reduced) {
      root.classList.toggle('icp-reduced', reduced);
    },
    destroy() {
      if (timer) clearInterval(timer);
      root.remove();
    },
  };
}
