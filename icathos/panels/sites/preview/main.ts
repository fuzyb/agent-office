// The Sites panel's stand-alone preview. It shows FIXTURE readings only, labelled as such, and the office's answers
// to Deploy and Roll back are SIMULATED here by a fixture `fetch`, in the route's own words, also labelled on screen.
// It reads nothing from this PC or the live sites; nothing reaches an office, deploys or rolls back.
//
//   (default)          nothing read yet: the honest empty state
//   ?fixture=waiting   Galexii with commits and a migration waiting, all checks up
//   ?fixture=down      Galexii just deployed, the database check down: Roll back offered
//   ?fixture=unread    Galexii when this PC can't read it: every fact unknown, with its reason
//   ?office=browser    (default) a browser: the office refuses Deploy and Roll back as desktop only
//   ?office=main       the office as on main today: a deploy is "not built yet", a body with migrations is HTTP 400
//   ?office=wired      the desktop app once Deploy is wired (decision K): a deploy runs (simulated); Roll back "not built yet"
//   ?channel=none      no channel: the buttons are off, with why
//   ?steps=open        "How a deploy runs" opened
//   ?motion=reduced    transitions off
//
// The simulated texts copy the office's (src/server/http/routes/icathos-owner.ts on main, and decision K's wiring in
// fuzyb/agent-office#81, not merged yet). The preview has no map, so "Back to map" is disabled with its reason.
import { mountSites, siteChannel, type FetchLike } from '../index.js';
import { FIXTURE_GALEXII, FIXTURE_GALEXII_DOWN, FIXTURE_GALEXII_UNREAD } from '../../../sites/fixture.js';
import type { SiteStatus } from '../../../sites/status.js';

declare global {
  interface Window {
    __icathosSites?: {
      ready: boolean;
      show(name: string | null): void;
      selected(): string | null;
      /** How many commands reached the simulated office. */
      sent(): number;
    };
  }
}

const FIXTURES: Record<string, SiteStatus> = { waiting: FIXTURE_GALEXII, down: FIXTURE_GALEXII_DOWN, unread: FIXTURE_GALEXII_UNREAD };

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos sites preview: #app is missing');

const office = params.get('office') === 'main' ? 'main' : params.get('office') === 'wired' ? 'wired' : 'browser';
let sent = 0;

/** FIXTURE: the office's command route, simulated in its own words. Never a network request; keeps nothing it's sent. */
const simulatedOffice: FetchLike = async (_url, init) => {
  sent++;
  const body = JSON.parse(init.body) as { type: string; siteId: string; migrations?: unknown };
  const answer = (status: number, json: unknown) => ({ status, json: async () => json });
  await new Promise((ok) => setTimeout(ok, 250));
  if (office === 'browser') return answer(403, { ok: false, code: 'desktop-only', message: "This is done from the Icathos desktop app on the office's own machine only: not a browser, a phone, a proxy or a tunnel." });
  if (body.type === 'site.rollback') return answer(200, { ok: false, code: 'not-available', message: "Checked and confirmed, but the deploy runner isn't built yet (S4-D2). Nothing was rolled back." });
  if (office === 'main') {
    if (body.migrations !== undefined) return answer(400, { error: 'Not an allowed command (worker.talk, talk.send, worker.pause, worker.resume, approval.merge, site.deploy, site.rollback, app.update)' });
    return answer(200, { ok: false, code: 'not-available', message: "Checked and confirmed, but the deploy runner isn't built yet (S4-D2). Nothing was deployed." });
  }
  return answer(200, { ok: true, code: 'deployed', message: 'Deployed api and web at f1c2a3b, and the live checks passed.', deploy: { deployed: [], checks: [], rollbackOffered: false } });
};

const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const panel = mountSites(app, {
  reducedMotion: reduced,
  ...(params.get('channel') === 'none' ? {} : { channel: siteChannel(simulatedOffice) }),
  note: "FIXTURE: the office's answers are simulated in this preview; nothing reaches an office, deploys or rolls back.",
});
const input = (name: string | null) => (name && FIXTURES[name] ? [FIXTURES[name]] : null);
panel.update(input(params.get('fixture')));
if (params.get('steps') === 'open') app.querySelector('details.ics-how')?.setAttribute('open', '');

window.__icathosSites = {
  ready: true,
  show(name) {
    panel.update(input(name));
  },
  selected: () => panel.selected,
  sent: () => sent,
};
