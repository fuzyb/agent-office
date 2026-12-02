// The Ledger panel's stand-alone preview. It shows FIXTURE data only, labelled as such: the views come from the
// Backend's FIXTURE ledger source through the real `ledger-get` → `ledger-view` handler, and the names from the v1
// FIXTURE snapshot. It reads nothing from this PC or the office, and sends nothing.
//
//   (default)            Today
//   ?period=session      Session (Codex has no reported reset time: its window is unknown)
//   ?period=weekly       Weekly, by district then task
//   ?records=late        the records start an hour ago: every total is a lower bound
//   ?feed=off            no per-turn records in the feed
//   ?state=unavailable   the office didn't answer (said plainly)
//   ?state=loading       still asking
//   ?motion=reduced      transitions off
//
// The preview has no map, so "Back to map" is disabled with its reason.
import { mountLedger, type LedgerNames, type LedgerState } from '../index.js';
import type { LedgerPeriod } from '../../../api/usage.js';
import { FIXTURE_SNAPSHOT } from '../../fixture-snapshot.js';
import { handleLedgerMessage, type LedgerSource } from '../../../server/ledger.js';
import { createFixtureLedgerSource, fixtureLedgerTurns, FIXTURE_LEDGER_NOW } from '../../../server/ledger-fixtures.js';

declare global {
  interface Window {
    __icathosLedger?: {
      ready: boolean;
      tab(period: LedgerPeriod): void;
      variant(name: string | null): void;
      period(): LedgerPeriod;
    };
  }
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos ledger preview: #app is missing');

const names: LedgerNames = {
  tasks: Object.fromEntries(FIXTURE_SNAPSHOT.tasks.map((t) => [t.id, t.title])),
  workers: Object.fromEntries(FIXTURE_SNAPSHOT.workers.map((w) => [w.id, w.name])),
  districts: { icathos: 'Icathos', galexii: 'Galexii' },
};

function source(variant: string | null): LedgerSource {
  const base = createFixtureLedgerSource({ inFeed: variant !== 'feed-off' });
  if (variant !== 'late') return base;
  // Records that only start an hour ago hold only the turns since then.
  const since = FIXTURE_LEDGER_NOW - 3_600_000;
  return { ...base, records: () => ({ turns: fixtureLedgerTurns().turns.filter((t) => Date.parse(t.endedAt) >= since), since: new Date(since).toISOString() }) };
}

let variant: string | null = params.get('feed') === 'off' ? 'feed-off' : params.get('records') === 'late' ? 'late' : null;
const forced = params.get('state');

/** Asks the FIXTURE source exactly as the app will ask the office: one `ledger-get`, answered with `ledger-view`. */
function ask(period: LedgerPeriod): LedgerState {
  if (forced === 'loading') return { kind: 'loading' };
  if (forced === 'unavailable') return { kind: 'unavailable', reason: 'The office did not answer the ledger request. Nothing is shown rather than a guess; try again from the usage bar.' };
  // `ledgerVersion` 1 is the ledger messages' version (LEDGER_VERSION); a mismatch would come back as `ledger-error`.
  const [answer] = handleLedgerMessage(source(variant), { type: 'ledger-get', id: `preview-${period}`, ledgerVersion: 1, period });
  return answer.type === 'ledger-view' ? { kind: 'view', view: answer.view } : { kind: 'unavailable', reason: answer.message };
}

const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const first = (['today', 'session', 'weekly'] as const).find((p) => p === params.get('period')) ?? 'today';
// The answer arrives a moment later, as the office's would (the panel asks for its opening period while mounting).
const panel = mountLedger(app, { names, period: first, reducedMotion: reduced, onPeriod: (p) => queueMicrotask(() => panel.update(p, ask(p))) });

window.__icathosLedger = {
  ready: true,
  tab: (p) => panel.select(p),
  variant(name) {
    variant = name;
    for (const p of ['today', 'session', 'weekly'] as const) panel.update(p, ask(p));
  },
  period: () => panel.period,
};
