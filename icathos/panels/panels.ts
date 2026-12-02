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
// card on the right; the chat bar and team channel along the bottom. The top bar's "Task board" tab
// opens the Task board screen (../board/) over all of it; a click on a card goes back to the map with
// the card's owner unit selected, through `onSelectWorker` (the map's own selection request).
//
// Stage 3: `updateTrack(track, status)` takes the track stream (icathos/api/track.ts: messages for the
// chat thread and the team channel). Without it, those say "not in the feed yet".
import { mountBoard } from '../board/index.js';
import { createChatBar, type TalkChannel } from './chatbar.js';
import { inDesktopShell, NO_OFFICE, PAUSE_NOT_IN_SHELL, sendControl, sendTalk, TALK_NOT_IN_SHELL, type ControlChannel, type FetchLike } from './talk-client.js';
import type { SyncStatus } from '../api/client.js';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { WorkerId } from '../api/model.js';
import type { Command, CommandResult } from '../api/protocol.js';
import { districtViews } from './derive.js';
import { composeRundown, type Rundown, type RundownKind } from '../api/rundown.js';
import { defaultKind, rundownView } from './rundown-view.js';
import { createMediaViewer } from './media.js';
import type { DeepReadonly } from '../api/own.js';
import type { MediaRef, ReadonlyTrackSnapshot } from '../api/track.js';
import { mediaFor } from './media-view.js';
import { titleCase } from './format.js';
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
  /**
   * The player picked a unit from a panel, such as a Task board card (Scene highlights it, and its
   * selection comes back through `select`). Without it, the panels select the unit themselves.
   */
  onSelectWorker?(id: WorkerId | null): void;
  /** The player picked a district in the top bar. */
  onDistrict?(id: string): void;
  /** Turn transitions off (the system setting already does; this is for ?motion=reduced). */
  reducedMotion?: boolean;
  /**
   * Sends a unit-card command (Send home) and resolves with the contract's result. Without it, the
   * panels have no command channel and Send home says so.
   */
  onCommand?(command: Command): Promise<CommandResult>;
  /**
   * Every media reference the feed has: the track stream's `media` (icathos/api/track.ts), until the
   * panels take the whole track stream (fuzyb/agent-office#43's `updateTrack`), when this option goes.
   * Without it, the unit card says screenshots and recordings are "not in the feed yet".
   */
  media?(): readonly DeepReadonly<MediaRef>[];
  /**
   * Where the chat bar's Send goes. By default: in a browser, the office's command route
   * (POST /api/icathos/command, talk-client.ts); inside the desktop shell, which doesn't forward
   * that route yet, unavailable with that reason. The preview and the tests pass their own.
   */
  talk?: TalkChannel;
  /**
   * Where the unit card's Pause and Resume go. By default, like `talk`: in a browser, the office's
   * command route; inside the desktop shell, unavailable with that reason.
   */
  control?: ControlChannel;
}

/** This page's way to the office's command route, or why there is none (the desktop shell, no fetch). */
function officeFetch(inShell: string): FetchLike | { unavailable: string } {
  const g = globalThis as unknown as { fetch?: FetchLike; window?: unknown };
  if (inDesktopShell(g.window)) return { unavailable: inShell };
  const f = g.fetch;
  if (typeof f !== 'function') return { unavailable: NO_OFFICE };
  return (url, init) => f.call(globalThis, url, init);
}

/** The default talk channel for this page (see `PanelsOptions.talk`). */
export function defaultTalk(): TalkChannel {
  const f = officeFetch(TALK_NOT_IN_SHELL);
  return typeof f === 'function' ? { send: (c) => sendTalk(c, f) } : f;
}

/** The default Pause and Resume channel for this page (see `PanelsOptions.control`). */
export function defaultControl(): ControlChannel {
  const f = officeFetch(PAUSE_NOT_IN_SHELL);
  return typeof f === 'function' ? { send: (c) => sendControl(c, f) } : f;
}

export interface Panels {
  /** The overlay element (`.icp-overlay`), a child of the host. */
  readonly root: HTMLElement;
  /** Feed every ClientStore change here. */
  update(state: Snapshot | null, status: SyncStatus): void;
  /**
   * Feed every track-stream change here (Stage 3, icathos/api/track-client.ts: `TrackStore.onChange`). With
   * `null`, or never called, the chat thread and the team channel are "not in the feed yet".
   */
  updateTrack(track: ReadonlyTrackSnapshot | null, status: SyncStatus): void;
  /** The unit selected on the map (or `null`). */
  select(id: WorkerId | null): void;
  readonly selected: WorkerId | null;
  /** Re-render with the current clock. */
  refresh(): void;
  /** Open or close the Task board screen (the top bar's tab and the board's Back to map do this too). */
  showBoard(open: boolean): void;
  readonly boardOpen: boolean;
  setReducedMotion(reduced: boolean): void;
  destroy(): void;
}

export const UPDATE_UNAVAILABLE = 'Update & restart is not available yet: the API has no update command until Stage 4.';
export const APPROVALS_UNAVAILABLE = "Approvals aren't in the feed yet, so there is no count and no tray to open.";

export function mountPanels(host: HTMLElement, opts: PanelsOptions = {}): Panels {
  const now = opts.now ?? (() => Date.now());
  const tz = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  let state: Snapshot | null = null;
  let status: SyncStatus = 'connecting';
  let selected: WorkerId | null = null;
  let district: string | null = null;
  let track: ReadonlyTrackSnapshot | null = null;
  let trackStatus: SyncStatus = 'connecting';
  const trackGuard = createSyncGuard();
  const guard = createSyncGuard();

  const topbar = createTopBar({
    onDistrict(id) {
      district = id;
      render();
      opts.onDistrict?.(id);
    },
    approvalsUnavailable: APPROVALS_UNAVAILABLE,
    onBoard: () => showBoard(true),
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
  const chat = createChatBar(opts.talk ?? defaultTalk());
  const viewer = createMediaViewer();
  const card = createUnitCard({ onCommand: send, onTalk: () => chat.aim('unit'), onMedia: (items, i, opener) => viewer.open(items, i, opener), control: opts.control ?? defaultControl() });

  const origin = h('div', { class: 'icp-origin', role: 'note', hidden: true });
  const root = h('div', { class: 'icp-overlay', 'data-icathos-panels': '' }, topbar.el, origin, left.el, card.el, chat.el, viewer.el);
  root.classList.toggle('icp-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  // The Task board screen, inside the overlay and hidden until the tab opens it. It reads the same
  // snapshots as the panels. A click on a card closes it and selects the card's owner unit: through the
  // map when there is one (onSelectWorker), otherwise here.
  let boardOpen = false;
  const board = mountBoard(root, {
    onBack: () => showBoard(false),
    onSelectWorker(id) {
      showBoard(false);
      if (opts.onSelectWorker) opts.onSelectWorker(id);
      else select(id);
    },
    reducedMotion: opts.reducedMotion,
  });
  board.root.hidden = true;
  board.root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      showBoard(false);
    }
  });

  function showBoard(open: boolean): void {
    if (open === boardOpen) return;
    boardOpen = open;
    board.root.hidden = !open;
    root.classList.toggle('icp-board-open', open);
    topbar.boardTab.setAttribute('aria-expanded', String(open));
    if (open) {
      board.update(state, status);
      board.focus();
    } else {
      topbar.boardTab.focus();
    }
  }

  function select(id: WorkerId | null): void {
    selected = id;
    render();
  }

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
    // The team channel and the Approvals count are "not in the feed yet" (feed-labels.ts).
    const shownKind = kind ?? defaultKind(t, tz);
    // The contract's composed briefing, from the v1 snapshot and the track stream. What shipped comes
    // only from the track stream: without it (or its `shipped` feed) the count is "—", never 0, and the
    // briefing's own unknowns say why.
    let composed: Rundown | null = null;
    if (state) {
      try {
        composed = composeRundown({ kind: shownKind, snapshot: state, track, nowMs: t, timeZone: tz });
      } catch {
        composed = null; // a time zone the runtime doesn't know: no briefing rather than a wrong one
      }
    }
    const shippedKnown = track !== null && track.feeds.shipped === true;
    left.update(state !== null, state ? districtRows(state) : [], composed ? rundownView(composed, shippedKnown) : null, shownKind);
    const unit = state ? unitView(state, selected, t, tz) : null;
    // The unit's screenshots and recordings: on its current task or made by it.
    const w = unit && state ? state.workers.find((x) => x.id === unit.id) : undefined;
    card.update(unit, unit && opts.media ? mediaFor(opts.media(), unit.id, w?.taskId ?? null, tz) : null);
    const chief = state ? chiefOf(state) : null;
    // The track stream: never "live" during its own gap either (the same guard, on its own positions).
    const trackShown = trackGuard.shown(track, trackStatus);
    chat.update({
      chief: chief ? { id: chief.id, name: chief.name } : null,
      unit: unit ? { id: unit.id, name: unit.name } : null,
      district: district ? { id: district, name: titleCase(district) } : null,
      ready: state !== null,
      snapshot: state,
      track,
      trackLive: trackShown === 'live',
      timeZone: tz,
    });
    // Fixture data must say so on screen (api/README.md), from the snapshot, the track stream or the
    // rundown. (The track's messages show only once there is a v1 snapshot, so its label does too.)
    const labels = [
      state?.origin.kind === 'fixture' ? state.origin.label : null,
      state && track?.origin.kind === 'fixture' ? track.origin.label : null,
      composed?.origin.kind === 'fixture' ? composed.origin.label : null,
    ];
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
      board.update(s, st);
    },
    updateTrack(t, st) {
      track = t;
      trackStatus = st;
      render();
    },
    select,
    get selected() {
      return selected;
    },
    refresh: render,
    showBoard,
    get boardOpen() {
      return boardOpen;
    },
    setReducedMotion(reduced) {
      root.classList.toggle('icp-reduced', reduced);
      board.setReducedMotion(reduced);
    },
    destroy() {
      viewer.close();
      if (timer) clearInterval(timer);
      board.destroy();
      root.remove();
    },
  };
}
