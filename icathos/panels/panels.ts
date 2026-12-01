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
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { WorkerId } from '../api/model.js';
import { districtViews } from './derive.js';
import { h, setText } from './dom.js';
import { shownSync } from './sync-view.js';
import { createTopBar } from './topbar.js';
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

  const origin = h('div', { class: 'icp-origin', role: 'note', hidden: true });
  const root = h('div', { class: 'icp-overlay', 'data-icathos-panels': '' }, topbar.el, origin);
  root.classList.toggle('icp-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  function render(): void {
    const t = now();
    // Never "live" unless the store says exactly live and there is a snapshot (sync-view.ts).
    const shown = shownSync(state, status);
    const districts = state ? districtViews(state) : [];
    if (!districts.some((d) => d.id === district)) district = districts[0]?.id ?? null;
    topbar.update({
      status: shown,
      districts,
      selectedDistrict: district,
      usage: state ? usageViews(state.usage, t, tz) : null,
    });
    // Fixture data must say so on screen (api/README.md).
    const fixture = state?.origin.kind === 'fixture';
    origin.hidden = !fixture;
    setText(origin, fixture ? state!.origin.label : '');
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
