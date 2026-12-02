// The Ledger panel's pure view (icathos/panels/ledger/view.ts) over real `ledger-view` answers from the Backend's
// FIXTURE source, and what the panel may import and do (read-only, no commands). Unknown is never 0 (L-3); turns
// without a task have their own row (L-2).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LedgerPeriod, LedgerView } from '../../api/usage.js';
import { handleLedgerMessage, type LedgerSource } from '../../server/ledger.js';
import { createFixtureLedgerSource } from '../../server/ledger-fixtures.js';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { ledgerPanelView, PERIODS, type LedgerNames, type ProviderCardView } from '../../panels/ledger/view.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const names: LedgerNames = {
  tasks: Object.fromEntries(FIXTURE_SNAPSHOT.tasks.map((t) => [t.id, t.title])),
  workers: Object.fromEntries(FIXTURE_SNAPSHOT.workers.map((w) => [w.id, w.name])),
  districts: { icathos: 'Icathos', galexii: 'Galexii' },
};

function viewOf(period: LedgerPeriod, source: LedgerSource = createFixtureLedgerSource()): LedgerView {
  const [answer] = handleLedgerMessage(source, { type: 'ledger-get', id: 'q', ledgerVersion: 1, period });
  assert.equal(answer.type, 'ledger-view');
  return (answer as { view: LedgerView }).view;
}
const panel = (period: LedgerPeriod, source?: LedgerSource, n: LedgerNames = names) => ledgerPanelView(period, { kind: 'view', view: viewOf(period, source) }, n);
const card = (p: ReturnType<typeof panel>, provider: 'claude' | 'codex') => p.providers.find((c) => c.provider === provider) as ProviderCardView;
const rowText = (c: ProviderCardView) => (c.rows ?? []).map((r) => [r.kind, r.label, r.turns.text, r.tokensIn.text, r.tokensOut.text, r.cost.text].join(' | '));

test('the tabs, the title and the time: Today, Session and Weekly, in the owner\'s zone', () => {
  const p = panel('today');
  assert.equal(p.title, 'Ledger · Today');
  assert.deepEqual(p.tabs.map((t) => `${t.label}${t.selected ? '*' : ''}`), ['Today*', 'Session', 'Weekly']);
  assert.deepEqual([...PERIODS], ['today', 'session', 'weekly']);
  assert.equal(p.asOf, 'As of 10:00 AM');
  assert.equal(p.message, null);
  assert.match(p.fixture ?? '', /^FIXTURE/);
  assert.deepEqual(p.providers.map((c) => c.name), ['Claude', 'Codex']);
});

test('Today: per-task rows with names from the snapshot, turns without a task apart (L-2), the unmeasured turn as "—", lower bounds as "≥"', () => {
  const c = card(panel('today'), 'claude');
  assert.equal(c.window, 'Since midnight · Wed, Dec 2');
  assert.deepEqual([c.plan.value.text, c.plan.note], ['6%', 'Last reading 2 min ago']);
  assert.deepEqual(c.tiles!.map((t) => `${t.label}: ${t.value.text}`), ['Turns: 5', 'Tokens in: ≥ 69,300', 'Tokens out: ≥ 2,050', 'Est. cost: ≥ $0.90 est.']);
  assert.deepEqual(rowText(c), [
    'task | Plan Icathos stage 2 desks | 1 | 9,500 | 400 | $0.12 est.',
    'task | World scene: citadel tiles and ruins | 2 | 55,500 | 1,500 | $0.73 est.',
    'without | Turns without a task | 1 | 4,300 | 150 | $0.05 est.',
    'unknown | Task unknown | 1 | — | — | —',
  ]);
  assert.equal(c.rows![1].sub, 'Builder 2', 'the unit, by name');
  assert.match(c.rows![3].tokensIn.title, /Not measured/);
  assert.equal(c.notes.length, 1);
  const x = card(panel('today'), 'codex');
  assert.equal(x.plan.value.text, '—');
  assert.match(x.plan.note ?? '', /need a second/);
  assert.deepEqual(x.tiles!.map((t) => `${t.label}: ${t.value.text}`), ['Turns: 1', 'Tokens in: 14,500', 'Tokens out: 700', 'Cost: not reported']);
  assert.equal(x.tiles![2].note, '350 reasoning');
});

test('without names, the ids are shown, never a made-up title', () => {
  const c = card(panel('today', undefined, {}), 'claude');
  assert.deepEqual(c.rows!.map((r) => r.label).slice(0, 2), ['fx-t1', 'fx-t2']);
  assert.equal(c.rows![1].sub, 'fx-builder');
});

test('Session: a window from the reset time; no reset time is an unknown window with its reason and no rows', () => {
  const p = panel('session');
  const c = card(p, 'claude');
  assert.equal(c.window, 'From 7:00 AM · resets 12:00 PM');
  assert.equal(c.plan.value.text, '34%');
  const x = card(p, 'codex');
  assert.deepEqual([x.window, x.windowUnknown, x.tiles, x.rows], ['Unknown window', 'No reset time has been reported for the 5-hour window.', null, null]);
  assert.equal(x.rowsUnknown, 'No reset time has been reported for the 5-hour window.');
  assert.equal(x.plan.value.text, '12%', 'the window % itself is still known');
});

test('Weekly: by district, then task, each with its own turns without a task and task unknown', () => {
  const c = card(panel('weekly'), 'claude');
  assert.equal(c.window, 'From Sun, Nov 29, 12:00 AM · resets Sun, Dec 6, 12:00 AM');
  assert.deepEqual(c.rows!.map((r) => `${r.kind}${r.nested ? '>' : ''}:${r.label}`), [
    'district:Icathos', 'task>:Plan Icathos stage 2 desks', 'task>:World scene: citadel tiles and ruins', 'without>:Turns without a task', 'unknown>:Task unknown',
  ]);
  const x = card(panel('weekly'), 'codex');
  assert.deepEqual(rowText(x), [
    'district | Galexii | 1 | 7,800 | 500 | not reported',
    'task | Galexii glass cards, option B | 1 | 7,800 | 500 | not reported',
    'district | Icathos | 1 | 14,500 | 700 | not reported',
    'task | Review the scene skeleton PR | 1 | 14,500 | 700 | not reported',
  ]);
});

test('unknown is never 0 (L-3): not in the feed, records that start late, loading, unavailable, a measured nothing', () => {
  const off = panel('today', createFixtureLedgerSource({ inFeed: false }));
  for (const c of off.providers) assert.deepEqual([c.tiles, c.rows, c.rowsUnknown], [null, null, 'Per-turn records are not in the feed yet.']);
  const base = createFixtureLedgerSource();
  const late: LedgerSource = { ...base, records: () => ({ ...base.records()!, since: '2026-12-02T14:00:00.000Z' }) };
  assert.ok(panel('today', late).providers.every((c) => c.notes.some((n) => /lower bound/.test(n))));
  assert.deepEqual(ledgerPanelView('today', undefined).message?.title, 'Asking the office…');
  assert.deepEqual(ledgerPanelView('session', { kind: 'loading' }).providers, []);
  const u = ledgerPanelView('weekly', { kind: 'unavailable', reason: 'No answer.' });
  assert.deepEqual([u.message, u.providers, u.asOf], [{ title: 'The ledger is not available', text: 'No answer.' }, [], '']);
  // No turns in a known window the records cover: a measured nothing, said as such; Codex cost still not reported.
  const empty: LedgerSource = { ...base, records: () => ({ turns: [], since: '2026-09-01T00:00:00.000Z' }) };
  const e = panel('today', empty);
  assert.deepEqual(card(e, 'claude').tiles!.map((t) => t.value.text), ['0', '0', '0', '$0.00 est.']);
  assert.equal(card(e, 'claude').empty, 'No turn ended in this window.');
  assert.equal(card(e, 'codex').tiles![3].value.text, 'not reported');
  // Turns none of which was measured: "—", never 0.
  const unmeasured: LedgerSource = { ...base, records: () => ({ turns: base.records()!.turns.map((t) => ({ ...t, tokens: null, costUsdEstimate: null })), since: '2026-09-01T00:00:00.000Z' }) };
  const um = card(panel('today', unmeasured), 'claude');
  assert.deepEqual(um.tiles!.map((t) => t.value.text), ['5', '—', '—', '—']);
});

test('a stale or reset reading is said so, and a lower-bound today is "≥ N%"', () => {
  const base = createFixtureLedgerSource({ now: () => Date.parse('2026-12-02T15:30:00.000Z') });
  const c = card(panel('today', base), 'claude');
  assert.match(c.plan.note ?? '', /^Stale: last reading 32 min ago/);
  const s = card(panel('session', base), 'claude');
  assert.match(s.plan.note ?? '', /^Stale: last reading 32 min ago · resets 12:00 PM/, 'a window reading is said stale too');
  assert.equal(s.plan.value.tone, 'quiet');
  const reset = card(panel('session', createFixtureLedgerSource({ now: () => Date.parse('2026-12-02T18:00:00.000Z') })), 'claude');
  assert.equal(reset.plan.value.text, '—');
  assert.match(reset.plan.note ?? '', /reset/);
});

test('the panel only reads: types only from the API, no commands, network, process or HTML injection', () => {
  const dir = join(root, 'panels', 'ledger');
  const files = [...readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)), join(dir, 'preview', 'main.ts')];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket(', 'child_process', '.innerHTML', 'outerHTML =', 'insertAdjacentHTML', 'icathos.command', 'postMessage', 'sendBeacon', 'eval(', 'localStorage']) {
      assert.equal(text.includes(banned), false, `${f} mentions ${banned}`);
    }
    // The panel's own files take only types from the API (the preview may ask the FIXTURE source).
    if (!f.endsWith('main.ts')) {
      for (const m of text.matchAll(/^import (?!type )\{[^}]*\} from '(\.\.\/\.\.\/api\/[^']+)'/gm)) assert.fail(`${f} imports a value from ${m[1]}`);
      for (const m of text.matchAll(/from '([^']+)'/g)) assert.match(m[1], /^(\.\/[a-z-]+\.js|\.\.\/\.\.\/api\/(model|usage)\.js|vite|node:path)$/, `${f} imports ${m[1]}`);
    }
  }
});
