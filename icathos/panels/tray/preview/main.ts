// The Approvals tray's stand-alone preview.
//
//   (default)          the honest state: approvals are not in the feed yet, so the tray lists nothing
//   ?fixture=approvals FIXTURE sample cards, labelled as such, to show the card layout
//   ?select=<id>       open on another fixture card
//   ?status=resyncing  not live
//   ?motion=reduced    transitions off
//
// The preview has no map, so "Back to map" is disabled with its reason. Nothing merges or sends anything.
import { mountTray } from '../index.js';
import type { SyncStatus } from '../tray.js';
import { FIXTURE_CARDS, FIXTURE_LABEL } from '../fixture.js';

declare global {
  interface Window {
    __icathosTray?: {
      ready: boolean;
      showFixture(on: boolean): void;
      setStatus(status: SyncStatus): void;
      selected(): string | null;
    };
  }
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos tray preview: #app is missing');

const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const tray = mountTray(app, { reducedMotion: reduced });

let fixture = params.get('fixture') === 'approvals';
const asked = params.get('status');
let status: SyncStatus = asked === 'connecting' || asked === 'resyncing' ? asked : 'live';
const input = () => (fixture ? { cards: FIXTURE_CARDS, fixture: FIXTURE_LABEL } : { cards: null, fixture: null });
tray.update(input(), status);
const pick = params.get('select');
if (pick && fixture) (app.querySelector(`[data-item="${CSS.escape(pick)}"]`) as HTMLButtonElement | null)?.click();

window.__icathosTray = {
  ready: true,
  showFixture(on) {
    fixture = on;
    tray.update(input(), status);
  },
  setStatus(s) {
    status = s;
    tray.update(input(), s);
  },
  selected: () => tray.selected,
};
