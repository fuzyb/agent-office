// The Sites panel's stand-alone preview. It shows FIXTURE readings only, labelled as such; it reads
// nothing from this PC or the live sites, and nothing on it deploys.
//
//   (default)          nothing read yet: the honest empty state
//   ?fixture=waiting   Galexii with commits and a migration waiting, all checks up
//   ?fixture=down      Galexii up to date, with the database check down and one unknown
//   ?fixture=unread    Galexii when this PC can't read it: every fact unknown, with its reason
//   ?steps=open        "How a deploy runs" opened
//   ?motion=reduced    transitions off
//
// The preview has no map, so "Back to map" is disabled with its reason.
import { mountSites } from '../index.js';
import { FIXTURE_GALEXII, FIXTURE_GALEXII_DOWN, FIXTURE_GALEXII_UNREAD } from '../../../sites/fixture.js';
import type { SiteStatus } from '../../../sites/status.js';

declare global {
  interface Window {
    __icathosSites?: {
      ready: boolean;
      show(name: string | null): void;
      selected(): string | null;
    };
  }
}

const FIXTURES: Record<string, SiteStatus> = { waiting: FIXTURE_GALEXII, down: FIXTURE_GALEXII_DOWN, unread: FIXTURE_GALEXII_UNREAD };

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos sites preview: #app is missing');

const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const panel = mountSites(app, { reducedMotion: reduced });
const input = (name: string | null) => (name && FIXTURES[name] ? [FIXTURES[name]] : null);
panel.update(input(params.get('fixture')));
if (params.get('steps') === 'open') app.querySelector('details.ics-how')?.setAttribute('open', '');

window.__icathosSites = {
  ready: true,
  show(name) {
    panel.update(input(name));
  },
  selected: () => panel.selected,
};
