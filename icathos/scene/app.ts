// The one app page: the map (mount.ts) with the Panels desk's HUD over it, in one container, on one feed.
//
//   <div id="app">
//     <div class="ic-scene">…</div>                         ← mountScene: sky, WebGL canvas, unit labels (z-index 0)
//     <div class="icp-overlay" data-icathos-panels>…</div>  ← mountPanels from icathos/panels (z-index 10)
//   </div>
//
// The panels are the Panels desk's: the scene imports their public entry (`../panels/index.js`) and nothing else
// from their folder, and never changes them. The wiring between the two is connect.ts. A unit picked in a panel
// comes back to the map as an `icathos:select-request`, which the map honours only for a unit on the map and not
// leaving. `dispose()` takes the whole page down again, so it can be mounted afresh.
//
// The Stage 4 screens get their sources here, all of them already merged, none of them new data:
//   - the Approvals tray: the feed's approvals stream (feed/source.ts `approvals`: the contract's fixture, or the
//     office's own from the observer, icathos/server/live-approvals.ts), and the office's command route for its
//     buttons (the panels' approvalChannel; in the desktop app the shell forwards it);
//   - the Ledger: the Backend desk's ledger handler (icathos/server/ledger.ts) over the fixture ledger, or, live, over
//     the feed's own v1 usage with no per-turn records (the office doesn't serve them to the app yet, so the panel
//     says "not in the feed yet" and shows only the plan figures);
//   - Sites: labelled fixture readings, or owner-only live readings from GET /api/icathos/sites.
//     The source is disposed with the app. Only the live feed gets a command channel.
//   - Update & restart (the one-click launcher's L7): the live feed's update stream (feed/live.ts `update`, from the
//     observer, icathos/server/live-update.ts), with the office's command route for its buttons. The fixture feed
//     has none, so the button stays off there. Only the live feed gets a command channel.
//   - Hire and Send home (terminals and hiring PR-E): the live office's hiring read (GET /api/icathos/hiring, owner
//     only) and its command route for `worker.hire` and `worker.send-home`. The fixture feed gets a fixture source
//     (`live: false`) and no `onCommand`, so Hire and Send home are off there and nothing is sent.
//   - Open terminal (terminals and hiring PR-F): with the live feed, a terminal source whose reason says why the unit
//     card's Open terminal is off (outside the desktop app; not the owner, by the same owner-only hiring read; no
//     office). The fixture feed gets a fixture source (`live: false`): the button is off there and nothing is opened.
import {
  approvalChannel, commandChannel, HIRE_FIXTURE, HIRING_WAITING, inDesktopApp, mountPanels, readHiring, terminalReason, type ApprovalsSource, type HiringRead, type HiringSource, type LedgerSource,
  type LedgerState, type Panels, type PanelsOptions, type SitesSource, type TerminalSource,
} from '../panels/index.js';
import { connectHiringSource, createHiringSource, fixtureHiringSource, type HiringSourceOf } from './hiring-source.js';
import { ledgerGet, type LedgerPeriod } from '../api/usage.js';
import { handleLedgerMessage, type LedgerSource as LedgerFacts } from '../server/ledger.js';
import { createFixtureLedgerSource } from '../server/ledger-fixtures.js';
import { LIVE_ORIGIN } from '../server/live-adapter.js';
import { connectSitesSource, createSitesSource } from './sites-source.js';
import { FIXTURE_GALEXII } from '../sites/fixture.js';
import { connectPanels } from './connect.js';
import type { FeedSource } from './feed/source.js';
import type { LiveFeedSource } from './feed/live.js';
import { mountScene, type MountOptions, type SceneHandle } from './mount.js';
import { requestSelection } from './selection.js';

export interface AppHandle {
  readonly scene: SceneHandle;
  readonly panels: Panels;
  /**
   * Take the page down: disconnect the panels from the feed, the selection, the frame clock and the motion
   * setting, destroy the panels, and dispose of the scene (its frame loop, listeners, GPU resources and elements).
   * Nothing reaches the old panels afterwards. Safe to call more than once; the container can be mounted again.
   */
  dispose(): void;
  readonly disposed: boolean;
}

/** The tray's source: the feed's approvals stream, and the office's command route for its buttons. */
export function approvalsSource(feed: FeedSource): ApprovalsSource {
  return {
    state: () => feed.approvals.state,
    subscribe: (fn) => feed.approvals.subscribe(() => fn()),
    channel: approvalChannel((url, init) => fetch(url, init)),
  };
}

/** The Ledger's facts: the fixture ledger with the fixture feed; live, the feed's own v1 usage and no per-turn records. */
export function ledgerFacts(feed: FeedSource): LedgerFacts {
  if (feed.mode === 'fixture') return createFixtureLedgerSource();
  return {
    now: () => feed.now(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    origin: LIVE_ORIGIN,
    records: () => null,
    usage: () => feed.state?.usage ?? [],
  };
}

/** The Ledger's answers, through the Backend desk's own handler (the same `ledger-get` → `ledger-view` as the office). */
export function ledgerSource(facts: LedgerFacts): LedgerSource {
  return {
    ask(period: LedgerPeriod): LedgerState {
      const [answer] = handleLedgerMessage(facts, ledgerGet(`app-${period}`, period));
      if (answer?.type === 'ledger-view') return { kind: 'view', view: answer.view };
      return { kind: 'unavailable', reason: answer?.type === 'ledger-error' ? answer.message : 'The ledger did not answer.' };
    },
  };
}

/** Sites: read-only fixture readings, or a live source with the existing guarded command channel. */
export function sitesSource(feed: FeedSource): SitesSource {
  return feed.mode === 'live' ? { ...createSitesSource(), live: true } : { state: () => [FIXTURE_GALEXII] };
}

/** Update & restart: the live feed's update stream, with a command channel; none with any other feed. */
export function updateSource(feed: FeedSource): NonNullable<PanelsOptions['update']> | undefined {
  if (feed.mode !== 'live' || !('update' in feed)) return undefined;
  const live = feed as LiveFeedSource;
  return { state: () => live.update.state(), subscribe: (fn) => live.update.subscribe(fn), live: true };
}

/** Hire: the live office's hiring read with the live feed; the labelled fixture's (nothing read, nothing sent) otherwise. */
export function hiringSource(feed: FeedSource): HiringSource & HiringSourceOf<HiringRead> {
  if (feed.mode !== 'live') return fixtureHiringSource<HiringRead>({ kind: 'unavailable', reason: HIRE_FIXTURE });
  return createHiringSource<HiringRead>((signal) => readHiring((url, init) => fetch(url, init), signal), HIRING_WAITING);
}

/** Send home's channel: the office's command route, with the live feed only (PR-E, the fuzyb/agent-office#93 rule). */
export function workerCommands(feed: FeedSource): PanelsOptions['onCommand'] {
  return feed.mode === 'live' ? commandChannel((url, init) => fetch(url, init)) : undefined;
}

/**
 * Open terminal: with the live feed, why it is off (not the desktop app; not the owner or no office, from the hiring
 * read, which only the owner gets), heard with the hiring source. The fixture's source is never live: nothing opens.
 */
export function terminalSource(feed: FeedSource, hiring: HiringSource, desktop = inDesktopApp()): TerminalSource {
  if (feed.mode !== 'live') return { live: false, reason: () => HIRE_FIXTURE };
  return { live: true, reason: () => terminalReason(desktop, hiring.state()), subscribe: (fn) => hiring.subscribe(fn) };
}

/** Mount the whole page in `container`: the map, then the panels over it, wired together. */
export function mountApp(container: HTMLElement, opts: Omit<MountOptions, 'fixtureTag'> = {}): AppHandle {
  // the panels show the feed's origin label under their top bar, so the scene's own copy stays off
  const scene = mountScene(container, { ...opts, fixtureTag: false });
  const sites = sitesSource(scene.feed);
  const hiring = hiringSource(scene.feed);
  const panels = mountPanels(container, {
    now: () => scene.feed.now(),
    tickMs: 0, // refreshed by the feed's clock instead (connect.ts)
    onSelectWorker: (id) => requestSelection(container, id),
    reducedMotion: scene.motion.reduced,
    approvals: approvalsSource(scene.feed),
    ledger: ledgerSource(ledgerFacts(scene.feed)),
    sites,
    update: updateSource(scene.feed),
    hiring,
    onCommand: workerCommands(scene.feed),
    terminal: terminalSource(scene.feed, hiring),
  });
  const stopHiring = connectHiringSource(hiring);
  const disconnect = connectPanels(container, scene, panels);
  const liveSites = 'start' in sites ? sites as ReturnType<typeof createSitesSource> : null;
  const stopSites = connectSitesSource(liveSites, () => panels.update(scene.feed.state, scene.feed.status));
  const hooks = opts.testHooks ? window.__icathos : undefined;
  if (hooks) {
    hooks.panelsSelected = () => panels.selected;
    hooks.panelsScreen = (screen) => {
      if (screen !== undefined) panels.showScreen(screen);
      return panels.screen;
    };
  }

  let disposed = false;
  return {
    scene,
    panels,
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopSites();
      stopHiring();
      disconnect();
      panels.destroy();
      scene.dispose();
    },
  };
}
