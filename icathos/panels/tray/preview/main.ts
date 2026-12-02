// The Approvals tray's stand-alone preview. FIXTURE ONLY, labelled as such on screen: the cards are the API's FIXTURE
// approvals (icathos/server/fixtures.ts, the contract from fuzyb/agent-office#56), and the office's answers are
// SIMULATED here by a fixture `fetch`, in the route's own words. Nothing reaches an office, and nothing merges.
//
//   (default)            a browser, as the owner: the office's owner route (S4-M4) answers. A merge from a browser
//                        is refused as desktop only; Hold, Release and Ask for changes are answered "not built yet"
//   ?route=main          the office as on main today: it doesn't take approval commands (HTTP 400)
//   ?account=guest       a shared-password guest: refused, owner only
//   ?shell=1             the desktop app before its shell sends the desktop proof: the buttons are off, with why
//   ?shell=proof         the desktop app with the desktop proof: a merge is checked and confirmed, "not built yet"
//   ?feed=off            approvals not in the feed yet          ?feed=empty   in the feed, nothing waiting
//   ?select=<id>         open on another card                   ?status=resyncing   not live
//   ?motion=reduced      transitions off
//
// The simulated answers copy the office's texts (src/server/http/routes/icathos-owner.ts in fuzyb/agent-office#63,
// not merged yet; and the route on main). The preview has no map, so "Back to map" is disabled with its reason.
import { mountTray, type ApprovalChannel, type FetchLike, type SyncStatus } from '../index.js';
import { approvalChannel } from '../client.js';
import { emptyApprovals, type ReadonlyApprovalsSnapshot } from '../../../api/approvals.js';
import { createFixtureApprovals } from '../../../server/fixtures.js';

declare global {
  interface Window {
    __icathosTray?: {
      ready: boolean;
      select(id: string): void;
      setFeed(name: string): void;
      setStatus(status: SyncStatus): void;
      selected(): string | null;
      record(): number;
    };
  }
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos tray preview: #app is missing');

const route = params.get('route') === 'main' ? 'main' : params.get('account') === 'guest' ? 'guest' : params.get('shell') === 'proof' ? 'desktop' : 'browser';

const NOT_WIRED: Record<string, string> = {
  'approval.merge': "Checked and confirmed, but the owner's merge isn't built yet (S4-M3). Nothing was merged.",
  'approval.ask-changes': "Approvals aren't in the office's feed yet (S4-M5), so there's no author to ask. Nothing was sent.",
  'approval.hold': "Approvals aren't in the office's feed yet (S4-M5). Nothing was held.",
  'approval.release': "Approvals aren't in the office's feed yet (S4-M5). Nothing was released.",
};

/** FIXTURE: the office's command route, simulated in its own words. Never a network request. */
const simulatedOffice: FetchLike = async (_url, init) => {
  const body = JSON.parse(init.body) as { type: string; pr?: number; confirm?: string };
  const answer = (status: number, json: unknown) => ({ status, json: async () => json });
  await new Promise((ok) => setTimeout(ok, 250));
  if (route === 'main') return answer(400, { error: 'Not an allowed command (worker.talk, talk.send, worker.pause, worker.resume)' });
  if (route === 'guest') return answer(403, { ok: false, code: 'not-owner', message: "Only the owner can do this; the shared office password is not the owner. Sign in with the owner's own account." });
  if (body.type === 'approval.merge' && route === 'browser') {
    return answer(403, { ok: false, code: 'desktop-only', message: "This is done from the Icathos desktop app on the office's own machine only: not a browser, a phone, a proxy or a tunnel." });
  }
  if (body.type === 'approval.merge' && body.confirm?.trim() !== String(body.pr)) return answer(200, { ok: false, code: 'confirm-mismatch', message: `Type the pull request number (${body.pr}) to confirm.` });
  return answer(200, { ok: false, code: 'not-available', message: NOT_WIRED[body.type] ?? 'Not built yet.' });
};

// The desktop app without the proof gets no channel at all (the real rule, client.ts): it looks like the shell.
const channel: ApprovalChannel = params.get('shell') === '1' ? approvalChannel({ icathos: {} }, simulatedOffice) : approvalChannel({}, simulatedOffice);

const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
// A fixed clock, so the Record view's times are the same in every run.
let tick = Date.parse('2026-12-02T15:00:00.000Z');
const tray = mountTray(app, {
  reducedMotion: reduced, channel, now: () => (tick += 60_000),
  note: "FIXTURE: the office's answers are simulated in this preview; nothing reaches an office.",
});

const fixtures = createFixtureApprovals();
const feeds: Record<string, ReadonlyApprovalsSnapshot | null> = {
  approvals: fixtures,
  off: null,
  empty: emptyApprovals('fixture-approvals-empty', fixtures.generatedAt, fixtures.origin, true),
};
/** `off` is null on purpose (not in the feed); an unknown name falls back to the fixtures. */
const feedOf = (name: string): ReadonlyApprovalsSnapshot | null => (Object.hasOwn(feeds, name) ? feeds[name] : fixtures);
let feed = params.get('feed') ?? 'approvals';
const asked = params.get('status');
let status: SyncStatus = asked === 'connecting' || asked === 'resyncing' ? asked : 'live';
tray.update(feedOf(feed), status);
const pick = params.get('select');
if (pick) (app.querySelector(`[data-item="${CSS.escape(pick)}"]`) as HTMLButtonElement | null)?.click();

window.__icathosTray = {
  ready: true,
  select(id) {
    (app.querySelector(`[data-item="${CSS.escape(id)}"]`) as HTMLButtonElement | null)?.click();
  },
  setFeed(name) {
    feed = name;
    tray.update(feedOf(name), status);
  },
  setStatus(s) {
    status = s;
    tray.update(feedOf(feed), s);
  },
  selected: () => tray.selected,
  record: () => tray.record.length,
};
