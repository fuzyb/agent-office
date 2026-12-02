// The panels' stand-alone preview, on FIXTURE data: the snapshot the Backend desk's fixture backend
// serves (see ../fixture-snapshot.ts). Used for development and the deterministic screenshots.
//
//   ?clock=manual      the clock stays at the fixture's "now" until the test hook moves it
//   ?motion=reduced    transitions off
//   ?status=connecting show the panels before the first snapshot
//   ?status=resyncing  show the last synced snapshot while not live
//   ?track=none        no track stream (Stage 3 messages "not in the feed yet"); default: its fixture
//   ?track=resyncing   the track stream's last synced snapshot while its own store isn't live
//   ?media=none        no media references ("not in the feed yet"); default: the track fixture's references
//
// Every snapshot handed to the panels is deep-frozen, so a panel that wrote to one would throw
// (modules run in strict mode) and the screenshot checks would catch the error.
import './preview.css';
import { mountPanels } from '../index.js';
import type { SyncStatus } from '../../api/client.js';
import type { ReadonlySnapshot as Snapshot } from '../../api/events.js';
import type { FactSource, ProviderUsage, WorkerState } from '../../api/model.js';
import type { Command, CommandResult } from '../../api/protocol.js';
import { deepFreeze } from '../freeze.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../fixture-snapshot.js';
import type { DeepReadonly } from '../../api/own.js';
import type { MediaRef, ReadonlyTrackSnapshot, TrackMessage } from '../../api/track.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

declare global {
  interface Window {
    __icathosPanels?: {
      ready: boolean;
      /** Move the manual clock on. */
      advance(ms: number): void;
      /** Replace one provider's usage, the way a `usage.updated` event would (fixture driver). */
      setUsage(usage: ProviderUsage): void;
      /** The sync status a ClientStore would report. */
      setStatus(status: SyncStatus): void;
      /** The current (frozen) snapshot; clone it before changing anything. */
      snapshot(): Snapshot;
      /** Select a unit, as a click on the map would. */
      select(id: string | null): void;
      /** Commands the panels asked to send (the preview refuses them all). */
      sent(): Command[];
      /** Deliver the snapshot again at another `seq` with the status "live", as a late reply would. */
      deliverAt(seq: number): void;
      /** Post one track message, the way a `message.posted` event would (fixture driver). */
      post(message: DeepReadonly<TrackMessage>): void;
      /** The sync status a TrackStore would report (`connecting` hands over no track). */
      setTrackStatus(status: SyncStatus): void;
      /** Add one media reference, the way a `media.added` event would (fixture driver; tests only). */
      addMedia(ref: DeepReadonly<MediaRef>): void;
      /**
       * Report one worker's state, the way a `worker.updated` event would (fixture driver; tests only).
       * The live adapter reports `paused` from the office's Pause with the source `command`.
       */
      setWorkerState(id: string, state: WorkerState, stateSource?: FactSource): void;
    };
  }
}

const params = new URLSearchParams(location.search);
const manual = params.get('clock') === 'manual';
const start = Date.now();
let offset = 0;
const now = () => (manual ? FIXTURE_NOW + offset : FIXTURE_NOW + (Date.now() - start));

const app = document.getElementById('app');
if (!app) throw new Error('icathos panels preview: #app is missing');

const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// The preview has no backend, so it never sends a command anywhere. With ?commands=refuse (the
// default) every command gets the contract's `not-available` refusal, which the panels must show;
// with ?commands=none there is no command channel at all.
const commands = params.get('commands') ?? 'refuse';
const sent: Command[] = [];
const onCommand =
  commands === 'none'
    ? undefined
    : async (c: Command): Promise<CommandResult> => {
        sent.push(c);
        return { ok: false, code: 'not-available', message: 'this is the fixture preview, which has no backend; nothing was sent.' };
      };

// Media references: the backend's own track fixture (`createFixtureTrackBackend()`, already detached and
// deep-frozen), the track stream's `media`. With ?media=none there are none in the feed.
let media: readonly DeepReadonly<MediaRef>[] = createFixtureTrackBackend().trackSnapshot().media;
const mediaSource = params.get('media') === 'none' ? undefined : () => media;

const panels = mountPanels(app, { now, timeZone: 'America/New_York', tickMs: manual ? 0 : 30_000, reducedMotion: reduced, onCommand, media: mediaSource });

let snap: Snapshot = deepFreeze(structuredClone(FIXTURE_SNAPSHOT));
const asked = params.get('status');
let status: SyncStatus = asked === 'connecting' || asked === 'resyncing' ? asked : 'live';
panels.update(status === 'connecting' ? null : snap, status);
// The mockup shows Builder 2 selected; ?select= picks another unit, ?select=none none.
const pick = params.get('select') ?? 'fx-builder';
if (pick !== 'none') panels.select(pick);

// The track stream (Stage 3): the backend's own track fixture (`createFixtureTrackBackend()`, already
// detached and deep-frozen, like the snapshot).
let track: ReadonlyTrackSnapshot = createFixtureTrackBackend().trackSnapshot();
const trackAsked = params.get('track');
let trackStatus: SyncStatus = trackAsked === 'resyncing' ? 'resyncing' : 'live';
if (trackAsked !== 'none') panels.updateTrack(track, trackStatus);

window.__icathosPanels = {
  ready: true,
  advance(ms) {
    offset += ms;
    panels.refresh();
  },
  setUsage(usage) {
    snap = deepFreeze({
      ...snap,
      usage: [...snap.usage.filter((u) => u.provider !== usage.provider), structuredClone(usage)].sort((a, b) => (a.provider < b.provider ? -1 : 1)),
    });
    panels.update(snap, status);
  },
  setStatus(s) {
    status = s;
    panels.update(s === 'connecting' ? null : snap, s);
  },
  snapshot: () => snap,
  select: (id) => panels.select(id),
  sent: () => sent.slice(),
  deliverAt(seq) {
    snap = deepFreeze({ ...snap, seq });
    status = 'live';
    panels.update(snap, 'live');
  },
  post(message) {
    track = deepFreeze({ ...structuredClone(track), seq: track.seq + 1, messages: [...structuredClone(track.messages), structuredClone(message)] });
    panels.updateTrack(track, trackStatus);
  },
  setTrackStatus(s) {
    trackStatus = s;
    panels.updateTrack(s === 'connecting' ? null : track, s);
  },
  addMedia(ref) {
    media = deepFreeze([...structuredClone(media), structuredClone(ref)]);
    panels.refresh();
  },
  setWorkerState(id, state, stateSource) {
    snap = deepFreeze({
      ...snap,
      seq: snap.seq + 1,
      workers: snap.workers.map((w) => (w.id === id ? { ...structuredClone(w), state, stateSource: stateSource ?? w.stateSource, blocker: state === 'needs-you' ? w.blocker : null } : w)),
    });
    panels.update(snap, status);
  },
};
