// The panels' stand-alone preview, on FIXTURE data: the snapshot the Backend desk's fixture backend
// serves (see ../fixture-snapshot.ts). Used for development and the deterministic screenshots.
//
//   ?clock=manual      the clock stays at the fixture's "now" until the test hook moves it
//   ?motion=reduced    transitions off
//   ?status=connecting show the panels before the first snapshot
import './preview.css';
import { mountPanels } from '../index.js';
import type { ProviderUsage, Snapshot } from '../contract.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../fixture-snapshot.js';

declare global {
  interface Window {
    __icathosPanels?: {
      ready: boolean;
      /** Move the manual clock on. */
      advance(ms: number): void;
      /** Replace one provider's usage, the way a `usage.updated` event would (fixture driver). */
      setUsage(usage: ProviderUsage): void;
      snapshot(): Snapshot;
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
const panels = mountPanels(app, { now, timeZone: 'America/New_York', tickMs: manual ? 0 : 30_000, reducedMotion: reduced });

let snap: Snapshot = structuredClone(FIXTURE_SNAPSHOT);
if (params.get('status') === 'connecting') panels.update(null, 'connecting');
else panels.update(snap, 'live');

window.__icathosPanels = {
  ready: true,
  advance(ms) {
    offset += ms;
    panels.refresh();
  },
  setUsage(usage) {
    snap = {
      ...snap,
      seq: snap.seq + 1,
      usage: [...snap.usage.filter((u) => u.provider !== usage.provider), usage].sort((a, b) => (a.provider < b.provider ? -1 : 1)),
    };
    panels.update(snap, 'live');
  },
  snapshot: () => snap,
};
