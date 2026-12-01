// The Approvals tray: with no approvals in the feed it says so and lists nothing (never a count
// derived from tasks); with items it shows each one's plain summary, verdict, checks and risk; owner-
// only items say so; the buttons merge nothing; and the tray imports nothing outside its folder.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { ApprovalCard } from '../../panels/tray/cards.js';
import { FIXTURE_CARDS, FIXTURE_LABEL } from '../../panels/tray/fixture.js';
import { ACTIONS_UNAVAILABLE, CHECKS, NOT_IN_FEED, RISK, verdictText } from '../../panels/tray/labels.js';
import { trayView } from '../../panels/tray/view.js';

test('no approvals in the feed: "not in the feed yet", nothing listed, no derived count', () => {
  const v = trayView(null, null);
  assert.deepEqual(v, { waiting: 'not in the feed yet', inFeed: false, items: [], selected: null, current: null });
  assert.equal(NOT_IN_FEED, 'not in the feed yet');
});

test('an empty feed list is "nothing waiting", not "not in the feed yet"', () => {
  const v = trayView([], null);
  assert.deepEqual([v.waiting, v.inFeed, v.items.length, v.current], ['nothing waiting', true, 0, null]);
});

test('the fixture cards: three waiting, the first selected, with summary, verdict, checks and risk', () => {
  const v = trayView(FIXTURE_CARDS, null);
  assert.equal(v.waiting, '3 waiting');
  assert.deepEqual(v.items.map((i) => [i.kind.text, i.title, i.ownerOnly]), [
    ['Merge', 'Review the scene skeleton PR', false],
    ['Packages', 'Package approval', true],
    ['Merge', 'Unit card art pass', false],
  ]);
  const c = v.current!;
  assert.equal(c.id, 'fx-approval-t4');
  assert.match(c.summary, /^Sample text: /);
  assert.deepEqual(c.chips.map((x) => [x.role, x.text]), [['checks', 'Checks passed'], ['verdict', 'Approved by Reviewer H (Codex)'], ['risk', 'Low risk']]);
  assert.equal(c.head, 'Head: unknown');
  assert.match(FIXTURE_LABEL, /^FIXTURE: sample approvals, not from the feed/);
});

test('selecting another card; an unknown selection falls back to the first', () => {
  assert.equal(trayView(FIXTURE_CARDS, 'fx-approval-t3').current?.title, 'Package approval');
  assert.equal(trayView(FIXTURE_CARDS, 'gone').selected, 'fx-approval-t4');
});

test('owner-only items say so; unknowns are said plainly, never as approved or passed', () => {
  const pkg = trayView(FIXTURE_CARDS, 'fx-approval-t3').current!;
  assert.equal(pkg.ownerOnly, true);
  assert.deepEqual(pkg.chips.map((x) => x.text), ['Checks unknown', 'In review by 2 reviewers', 'Needs owner OK']);
  const art = trayView(FIXTURE_CARDS, 'fx-approval-t5').current!;
  assert.deepEqual([art.hasSummary, art.summary], [false, 'No plain-language summary was written for this item.']);
  assert.deepEqual(art.chips.map((x) => x.text), ['Checks unknown', 'Not reviewed yet', 'Risk unknown']);
  const card: ApprovalCard = { ...FIXTURE_CARDS[0], id: 'x', risk: 'owner-only', ownerOnly: false, head: '3e72607abcdef' };
  const v = trayView([card], null).current!;
  assert.deepEqual([v.ownerOnly, v.head], [true, 'Head 3e72607'], 'owner-only risk always marks the item owner-only');
});

test('the words for every verdict, checks state and risk', () => {
  assert.deepEqual(['approved', 'changes-requested', 'pending', 'none', 'unknown'].map((s) => verdictText(s as never, null).text), ['Approved', 'Changes asked', 'In review', 'Not reviewed yet', 'Review verdict unknown']);
  assert.deepEqual(Object.values(CHECKS).map((c) => c.text), ['Checks passed', 'Checks failed', 'Checks running', 'No checks', 'Checks unknown']);
  assert.deepEqual(Object.values(RISK).map((r) => r.text), ['Low risk', 'Medium risk', 'High risk', 'Needs owner OK', 'Risk unknown']);
  assert.match(ACTIONS_UNAVAILABLE, /not in the feed yet/);
  assert.match(ACTIONS_UNAVAILABLE, /Stage 4/);
});

// ── The tray's boundary ──────────────────────────────────────────────────────

const tray = path.resolve(import.meta.dirname, '../../panels/tray');
const icathos = path.resolve(tray, '../..');

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|html|css)$/.test(e) ? [p] : [];
  });
}

test('the tray imports nothing outside icathos/panels/tray/ but Vite and Node; no innerHTML; no merge or command code', () => {
  const files = sources(tray);
  assert.ok(files.length >= 10);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|<script[^>]*\ssrc=["']([^"']+)["']/g)) {
      const s = m[1] ?? m[2] ?? m[3];
      if (s.startsWith('.')) {
        if (!path.resolve(path.dirname(f), s).startsWith(tray + path.sep)) bad.push(`${path.relative(icathos, f)} -> ${s}`);
      } else if (!/^(vite|node:.*)$/.test(s)) bad.push(`${path.relative(icathos, f)} -> ${s}`);
    }
    if (f.endsWith('.ts') && /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/.test(src)) bad.push(`${path.relative(icathos, f)} uses innerHTML`);
    if (f.endsWith('.ts') && /\bfetch\(|XMLHttpRequest|WebSocket|onCommand|gh pr merge/.test(src)) bad.push(`${path.relative(icathos, f)} sends something`);
  }
  assert.deepEqual(bad, []);
});
