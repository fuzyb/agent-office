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
//
// Stage 4: the Approvals tray (./tray/), the Ledger (./ledger/) and Sites (./sites/) open over the map the same
// way, from the top bar's Approvals button, its usage bars and its Sites tab, each only when the host gives it a
// source (`approvals`, `ledger`, `sites`). Each screen shows only what its source reports; nothing is read here.
//
// Terminals and hiring PR-E: the top bar's Hire opens the Hire sheet (./hiring/) from the `hiring` source. Like Sites
// after fuzyb/agent-office#93, only a live source (`live: true`) gets the hire channel, and only then does Send home
// use `onCommand`; with any other source both are off with "This is the labelled fixture: nothing is sent".
//
// Terminals and hiring PR-F: the unit card's Open terminal opens the Terminal view (./terminal/) on that unit, from the
// `terminal` source. Only a live source (`live: true`) gets the terminal channel (the same rule); with any other the
// button is off with the fixture's words, and nothing is opened or sent. Closing the view aborts its stream.
import { mountBoard } from '../board/index.js';
import type { ReadonlyApprovalsSnapshot } from '../api/approvals.js';
import type { LedgerPeriod } from '../api/usage.js';
import type { SiteStatus } from '../sites/status.js';
import { mountLedger, type LedgerPanel } from './ledger/ledger.js';
import type { LedgerNames, LedgerState } from './ledger/view.js';
import { mountSites, type SitesPanel } from './sites/sites.js';
import { siteChannel } from './sites/client.js';
import type { ApprovalChannel } from './tray/client.js';
import { mountTray, type Tray } from './tray/tray.js';
import { buttonReason, buttonText, mountUpdate, updateChannel, type UpdateFacts, type UpdatePanel } from './update/update.js';
import { mountHiring, type HiringPanel } from './hiring/hiring.js';
import { HIRE_FIXTURE, HIRE_NO_SOURCE, hireButtonReason } from './hiring/view.js';
import { hireChannel, type HiringRead } from './worker-client.js';
import { mountTerminal, terminalButtonReason, terminalChannel, type TerminalPanel } from './terminal/terminal.js';
import { createChatBar, type TalkChannel } from './chatbar.js';
import { NO_OFFICE, sendControl, sendTalk, type ControlChannel, type FetchLike } from './talk-client.js';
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
   * Where the chat bar's Send goes. By default, the office's command route (POST /api/icathos/command,
   * talk-client.ts): in a browser on the office's origin, and inside the desktop shell, which forwards that
   * one route (icathos/shell/office.ts). The preview and the tests pass their own.
   */
  talk?: TalkChannel;
  /**
   * Where the unit card's Pause and Resume go. By default, like `talk`: the office's command route, in a
   * browser and inside the desktop shell.
   */
  control?: ControlChannel;
  /**
   * The approvals stream (icathos/api/approvals.ts) and where the tray's commands go: the top bar's Approvals
   * button opens the tray, and its badge is the stream's count. Absent: the button is off, with its reason.
   */
  approvals?: ApprovalsSource;
  /** The Ledger's answers (the host asks its ledger source for a period): the usage bars open it. Absent: none. */
  ledger?: LedgerSource;
  /** The sites the host has read (icathos/sites), or null when none was read: the Sites tab opens them. Absent: no tab. */
  sites?: SitesSource;
  /**
   * The office's update service from the live feed (icathos/server/live-update.ts): Update & restart opens the
   * Update screen once it is known to be there. Absent (the fixture feed, a preview): the button is off, with why.
   */
  update?: UpdateSource;
  /**
   * What the office offers for hiring (GET /api/icathos/hiring, through the host's source): the top bar's Hire opens
   * the Hire sheet once it answers. Only a live source gets the hire channel, and Send home its `onCommand`.
   * Absent: Hire is off, with why.
   */
  hiring?: HiringSource;
  /**
   * Whether Open terminal may open the Terminal view, and why not (not the owner, not the desktop app, no office): the
   * host's terminal source. Only a live source gets the terminal channel (the fuzyb/agent-office#93 rule). Absent: off.
   */
  terminal?: TerminalSource;
}

export interface TerminalSource {
  /** Why Open terminal is off right now, or null. Only a hint: the office gates the stream and every key again. */
  reason(): string | null;
  /** Hear changes to `reason`; returns a function that stops hearing them. */
  subscribe?(fn: () => void): () => void;
  /** Only the live feed's source may be given a terminal channel. */
  live?: boolean;
}

export interface HiringSource {
  state(): HiringRead;
  subscribe(fn: () => void): () => void;
  /** Read again now (the sheet opening, an answer coming back). */
  refresh?(): void;
  /** Only the live feed's source may be given a command channel (the fuzyb/agent-office#93 rule). */
  live?: boolean;
}

export interface UpdateSource {
  /** `known` once a snapshot has arrived; `update` null when the office has no update service. */
  state(): UpdateFacts;
  subscribe(fn: () => void): () => void;
  /** Only the live feed may be given a command channel. */
  live?: boolean;
}

export interface ApprovalsSource {
  /** The latest approvals snapshot, or null before the first. */
  state(): ReadonlyApprovalsSnapshot | null;
  /** Hear every change; returns a function that stops hearing them. */
  subscribe(fn: () => void): () => void;
  channel: ApprovalChannel;
}

export interface LedgerSource {
  /** The `ledger-view` answer for a period, or why there is none. */
  ask(period: LedgerPeriod): LedgerState;
}

export interface SitesSource {
  state(): readonly SiteStatus[] | null;
  /** Only live readings may be given a command channel. Fixture readings stay read-only. */
  live?: boolean;
}

/** The screens that open over the map. */
export type Screen = 'board' | 'approvals' | 'ledger' | 'sites' | 'update' | 'hiring' | 'terminal';

/** This page's way to the office's command route (a browser's, or the desktop shell's forward), or why there is none. */
function officeFetch(): FetchLike | { unavailable: string } {
  const g = globalThis as unknown as { fetch?: FetchLike };
  const f = g.fetch;
  if (typeof f !== 'function') return { unavailable: NO_OFFICE };
  return (url, init) => f.call(globalThis, url, init);
}

/** The default talk channel for this page (see `PanelsOptions.talk`). */
export function defaultTalk(): TalkChannel {
  const f = officeFetch();
  return typeof f === 'function' ? { send: (c) => sendTalk(c, f) } : f;
}

/** The default Pause and Resume channel for this page (see `PanelsOptions.control`). */
export function defaultControl(): ControlChannel {
  const f = officeFetch();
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
  /** Open a screen over the map (one without a source stays closed), or close the open one with null. */
  showScreen(screen: Screen | null): void;
  readonly screen: Screen | null;
  setReducedMotion(reduced: boolean): void;
  destroy(): void;
}

/** Without an update source (the fixture feed, a preview). The live app opened by the Icathos launcher has one. */
export const UPDATE_UNAVAILABLE = 'Update & restart is not available here: this feed has no update command. It works in the live app that the Icathos launcher opened.';

/** The top bar's Approvals counts from the stream: waiting (not held) and held; not in the feed when it has no list. */
export function approvalCounts(s: ReadonlyApprovalsSnapshot | null): { inFeed: boolean; waiting: number; held: number } {
  if (!s || !s.inFeed) return { inFeed: false, waiting: 0, held: 0 };
  const held = s.approvals.filter((a) => a.heldBy !== null).length;
  return { inFeed: true, waiting: s.approvals.length - held, held };
}
/** The top bar's Update & restart from the update source: off with why until the service is known, and its text. */
export function updateButton(f: UpdateFacts): { reason: string | null; text: string } {
  return { reason: buttonReason(f), text: buttonText(f.update) };
}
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
    onApprovals: opts.approvals ? () => showScreen('approvals') : undefined,
    onLedger: opts.ledger ? () => showScreen('ledger') : undefined,
    onSites: opts.sites ? () => showScreen('sites') : undefined,
    onUpdate: opts.update ? () => showScreen('update') : undefined,
    hireUnavailable: HIRE_NO_SOURCE,
    onHire: opts.hiring ? () => showScreen('hiring') : undefined,
  });

  // With a hiring source that isn't the live feed's (the labelled fixture), nothing is sent: Send home is off too.
  const fixture = opts.hiring !== undefined && opts.hiring.live !== true;
  const send = opts.onCommand && !fixture ? (c: Command) => opts.onCommand!(c) : undefined;
  // The briefing on show: the morning rundown or the evening wrap-up by the owner's clock, until the
  // owner picks one with the panel's switch.
  let kind: RundownKind | null = null;
  const left = createLeftColumn((k) => {
    kind = k;
    render();
  });
  const chat = createChatBar(opts.talk ?? defaultTalk());
  const viewer = createMediaViewer();
  const card = createUnitCard({ onCommand: send, onTalk: () => chat.aim('unit'), onMedia: (items, i, opener) => viewer.open(items, i, opener), control: opts.control ?? defaultControl(), commandUnavailable: fixture ? HIRE_FIXTURE : undefined, onTerminal: opts.terminal ? (u) => openTerminal(u) : undefined });

  const origin = h('div', { class: 'icp-origin', role: 'note', hidden: true });
  const root = h('div', { class: 'icp-overlay', 'data-icathos-panels': '' }, topbar.el, origin, left.el, card.el, chat.el, viewer.el);
  root.classList.toggle('icp-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  // The Task board screen, inside the overlay and hidden until the tab opens it. It reads the same
  // snapshots as the panels. A click on a card closes it and selects the card's owner unit: through the
  // map when there is one (onSelectWorker), otherwise here.
  let open: Screen | null = null;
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

  // The Stage 4 screens, inside the overlay and hidden until opened, each from its host source.
  const tray: Tray | null = opts.approvals
    ? mountTray(root, { onBack: () => showScreen(null), channel: opts.approvals.channel, reducedMotion: opts.reducedMotion })
    : null;
  let ledgerPanel: LedgerPanel | null = null;
  if (opts.ledger) {
    const ask = opts.ledger.ask;
    // The panel asks for its opening period while mounting, before it is returned: answered a moment later.
    ledgerPanel = mountLedger(root, { onBack: () => showScreen(null), onPeriod: (p) => queueMicrotask(() => ledgerPanel?.update(p, ask(p))), reducedMotion: opts.reducedMotion });
  }
  const sitesPanel: SitesPanel | null = opts.sites ? mountSites(root, { onBack: () => showScreen(null), channel: opts.sites.live === true ? siteChannel(fetch) : undefined, reducedMotion: opts.reducedMotion }) : null;
  // Update & restart (L7): the channel only with a live feed's source (the fuzyb/agent-office#93 rule, as Sites).
  const updatePanel: UpdatePanel | null = opts.update
    ? mountUpdate(root, { onBack: () => showScreen(null), channel: opts.update.live === true ? updateChannel(fetch) : undefined, midTurn: midTurnNames, timeZone: tz, reducedMotion: opts.reducedMotion })
    : null;
  // Hire (PR-E): the hire channel only with the live feed's source (the fuzyb/agent-office#93 rule, as Sites).
  // An accepted hire is NOT hired on screen until the feed shows the worker: then the sheet closes and selects it.
  // Every accepted id is kept until the feed shows it, so a second hire never drops the first.
  const accepted = new Set<string>();
  const hiringPanel: HiringPanel | null = opts.hiring
    ? mountHiring(root, {
      onClose: () => showScreen(null),
      channel: opts.hiring.live === true ? hireChannel(fetch) : undefined,
      onAccepted: (w) => {
        accepted.add(w.id);
        arrivals();
      },
      onAnswered: () => opts.hiring?.refresh?.(),
    })
    : null;
  // The Terminal view (PR-F): the terminal channel only with the live feed's source (the fuzyb/agent-office#93 rule).
  const terminalPanel: TerminalPanel | null = opts.terminal
    ? mountTerminal(root, { onClose: () => showScreen(null), channel: opts.terminal.live === true ? terminalChannel(fetch) : undefined })
    : null;
  const screenRoot = (s: Screen): HTMLElement | null =>
    s === 'terminal' ? (terminalPanel?.root ?? null) : s === 'hiring' ? (hiringPanel?.root ?? null) : s === 'board' ? board.root : s === 'approvals' ? (tray?.root ?? null) : s === 'ledger' ? (ledgerPanel?.root ?? null) : s === 'sites' ? (sitesPanel?.root ?? null) : (updatePanel?.root ?? null);
  // Where each screen opens from (focus goes back there when it closes).
  const opener = (s: Screen): HTMLElement | null =>
    s === 'terminal' ? card.terminalButton : s === 'hiring' ? topbar.hireButton : s === 'board' ? topbar.boardTab : s === 'approvals' ? topbar.approvalsButton : s === 'ledger' ? topbar.ledgerEntry : s === 'sites' ? topbar.sitesTab : topbar.updateButton;
  for (const s of ['board', 'approvals', 'ledger', 'sites', 'update', 'hiring', 'terminal'] as const) {
    const r = screenRoot(s);
    if (!r) continue;
    r.hidden = true;
    r.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        showScreen(null);
      }
    });
  }
  const stopApprovals = opts.approvals?.subscribe(() => {
    render();
    if (open === 'approvals') tray?.update(opts.approvals!.state(), status);
  });
  const stopUpdate = opts.update?.subscribe(() => {
    render();
    if (open === 'update') updatePanel?.update(opts.update!.state());
  });
  const stopHiring = opts.hiring?.subscribe(() => {
    render();
    hiringPanel?.update(opts.hiring!.state(), district);
  });
  const stopTerminal = opts.terminal?.subscribe?.(() => render());

  /** Open terminal: the view on this unit, only when the card's button is on (a live source, its reason null). */
  function openTerminal(u: { id: string; name: string }): void {
    if (!terminalPanel || terminalButtonReason(opts.terminal) !== null) return;
    if (open === 'terminal') showScreen(null);
    terminalPanel.open(u);
    showScreen('terminal');
  }

  /**
   * Each accepted hire, once the feed shows it. When the sheet is still waiting for that very worker, it starts afresh,
   * closes if open, and the map selects the unit. When the owner has moved on (New hire, another hire waiting) and the
   * sheet is open, it is left alone: nothing closes under them. With the sheet closed, the map still selects the unit.
   */
  function arrivals(): void {
    for (const id of [...accepted]) {
      if (!state?.workers.some((w) => w.id === id)) continue;
      accepted.delete(id);
      const waitingForIt = hiringPanel?.arrived(id) ?? false;
      if (open === 'hiring') {
        if (!waitingForIt) continue;
        showScreen(null);
      }
      if (opts.onSelectWorker) opts.onSelectWorker(id);
      else select(id);
    }
  }

  /** The map's workers mid-turn now (working, or waiting on the owner), named in Update now's sheet. */
  function midTurnNames(): string[] {
    return state ? state.workers.filter((w) => w.state === 'working' || w.state === 'needs-you').map((w) => w.name) : [];
  }

  /** The ledger's names: task titles and unit names from the v1 snapshot (no district names: they aren't in the feed). */
  function ledgerNames(): LedgerNames {
    if (!state) return {};
    return {
      tasks: Object.fromEntries(state.tasks.map((t) => [t.id, t.title])),
      workers: Object.fromEntries(state.workers.map((w) => [w.id, w.name])),
    };
  }

  /** Bring an open screen up to date with its source. */
  function refreshScreen(s: Screen): void {
    if (s === 'board') board.update(state, status);
    else if (s === 'approvals' && tray && opts.approvals) tray.update(opts.approvals.state(), status);
    else if (s === 'ledger' && ledgerPanel && opts.ledger) {
      ledgerPanel.setNames(ledgerNames());
      ledgerPanel.update(ledgerPanel.period, opts.ledger.ask(ledgerPanel.period));
    } else if (s === 'sites' && sitesPanel && opts.sites) sitesPanel.update(opts.sites.state());
    else if (s === 'update' && updatePanel && opts.update) updatePanel.update(opts.update.state());
    else if (s === 'hiring' && hiringPanel && opts.hiring) hiringPanel.update(opts.hiring.state(), district);
  }

  function showScreen(next: Screen | null): void {
    if (next !== null && !screenRoot(next)) return; // no source: nothing to open
    if (next === 'terminal' && !terminalPanel?.workerId) return; // only Open terminal opens it, on a unit
    if (next === open) return;
    const prev = open;
    if (prev) {
      if (prev === 'terminal') terminalPanel?.stop(); // closing the view aborts its stream (and any typing)
      screenRoot(prev)!.hidden = true;
      opener(prev)?.setAttribute('aria-expanded', 'false');
    }
    open = next;
    root.classList.toggle('icp-board-open', next === 'board');
    if (next) root.dataset.screen = next;
    else delete root.dataset.screen;
    if (next) {
      refreshScreen(next);
      screenRoot(next)!.hidden = false;
      opener(next)?.setAttribute('aria-expanded', 'true');
      if (next === 'board') board.focus();
      else if (next === 'terminal') terminalPanel?.focus();
      else if (next === 'hiring') {
        opts.hiring?.refresh?.(); // the seats and worker count as they are now
        hiringPanel?.focus();
      } else (screenRoot(next)!.querySelector('.ict-back, .icl-back, .ics-back') as HTMLElement | null)?.focus();
    } else if (prev) {
      opener(prev)?.focus();
    }
  }

  function showBoard(o: boolean): void {
    if (o) showScreen('board');
    else if (open === 'board') showScreen(null);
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
      approvals: opts.approvals ? approvalCounts(opts.approvals.state()) : undefined,
      update: opts.update ? updateButton(opts.update.state()) : undefined,
      hire: opts.hiring ? { reason: hireButtonReason(opts.hiring, opts.hiring.state()) } : undefined,
    });
    card.setTerminal(terminalButtonReason(opts.terminal));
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
      if (open && open !== 'board') refreshScreen(open);
      arrivals();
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
      return open === 'board';
    },
    showScreen,
    get screen() {
      return open;
    },
    setReducedMotion(reduced) {
      root.classList.toggle('icp-reduced', reduced);
      board.setReducedMotion(reduced);
    },
    destroy() {
      viewer.close();
      if (timer) clearInterval(timer);
      stopApprovals?.();
      stopUpdate?.();
      board.destroy();
      tray?.destroy();
      ledgerPanel?.destroy();
      sitesPanel?.destroy();
      updatePanel?.destroy();
      stopHiring?.();
      hiringPanel?.destroy();
      stopTerminal?.();
      terminalPanel?.destroy();
      root.remove();
    },
  };
}
