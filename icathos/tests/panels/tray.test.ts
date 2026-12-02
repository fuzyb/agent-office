// The Approvals tray, live (S4-M7): cards from the contract's Approval records only (never a count derived from
// tasks); the buttons from the contract's own rules; the commands' exact bodies; every answer of the office's route
// read honestly (nothing is done unless it says `ok: true`); the desktop app's buttons off until its shell sends
// the desktop proof; and what the tray may import (the contract, nothing outside icathos/; no direct fetch).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { approvalIdOf, emptyApprovals } from '../../api/approvals.js';
import { OWNER_ONLY_CONFIRM } from '../../api/approvals-protocol.js';
import { createFixtureApprovals } from '../../server/fixtures.js';
import { buttons, confirmReady, mergeCommand, WAITING_FOR_ANSWER } from '../../panels/tray/actions.js';
import { approvalChannel, commandBody, readApprovalAnswer, sendApproval, type FetchLike } from '../../panels/tray/client.js';
import { NOT_IN_FEED, outcomeTitle, READ_ONLY_KIND } from '../../panels/tray/labels.js';
import { trayView } from '../../panels/tray/view.js';

const S = createFixtureApprovals();
const PR101 = approvalIdOf('example/fixture', 101);
const PR102 = approvalIdOf('example/fixture', 102);
const PR103 = approvalIdOf('example/fixture', 103);
const card = (id: string) => S.approvals.find((a) => a.id === id)!;

test('no approvals in the feed: "not in the feed yet", nothing listed, no derived count; an empty feed is "nothing waiting"', () => {
  assert.deepEqual(trayView(null, null), { waiting: NOT_IN_FEED, inFeed: false, items: [], selected: null, current: null, fixture: null });
  assert.equal(trayView(emptyApprovals('e', S.generatedAt, S.origin, false), null).waiting, NOT_IN_FEED, 'inFeed: false is not in the feed');
  const empty = trayView(emptyApprovals('e', S.generatedAt, S.origin, true), null);
  assert.deepEqual([empty.waiting, empty.inFeed, empty.items.length, empty.current], ['nothing waiting', true, 0, null]);
});

test('the cards come from the Approval records: kinds, titles, held and owner-only, the first selected', () => {
  const v = trayView(S, null);
  assert.equal(v.waiting, '4 waiting · 1 held');
  assert.deepEqual(v.items.map((i) => [i.kind.text, i.title, i.from, i.ownerOnly, i.held]), [
    ['Merge', 'Units walk to their stations', 'example/fixture · PR 101', false, false],
    ['Merge', 'Record worker-to-worker messages for the team channel', 'example/fixture · PR 102', true, false],
    ['Decision', 'Desk split: does Galexii get 1 to 2 desks?', 'A question recorded by the Chief', false, false],
    ['Spending', 'Higgsfield 3D batch: 120 credits (quoted)', 'A question recorded by the Chief', true, false],
    ['Merge', 'Citadel lighting pass', 'example/fixture · PR 103', false, true],
  ]);
  assert.match(v.fixture ?? '', /^FIXTURE/);
  const c = v.current!;
  assert.equal(c.id, PR101);
  assert.deepEqual(c.chips.map((x) => `${x.role}: ${x.text}`), ['checks: Checks passed', 'verdict: Approved by Reviewer H (Codex)', 'risk: No risk found', 'order: Merge order 1']);
  assert.equal(c.head, 'Head 1f3e5a7 · squash only');
  const strict = trayView(S, PR102).current!;
  assert.equal(strict.chips[1].text, '2 reviews: Reviewer C (Claude) + Reviewer D (Claude)');
  assert.deepEqual([strict.risks, strict.ownerOnlyReasons], [['Security-sensitive: a worker-facing route'], ['Touches a GOVERNANCE path: src/server/hooks/office-workers.ts']]);
  const held = trayView(S, PR103).current!;
  assert.equal(held.heldLine, 'Held by Sky · Dec 1, 12:15 PM: “Wait for the art review”');
  assert.deepEqual([trayView(S, 'fx-decision-1').current!.readOnly, trayView(S, 'fx-decision-1').current!.head], [true, null]);
  assert.equal(trayView(S, 'gone').selected, PR101, 'an unknown selection falls back to the first');
});

test("the buttons follow the contract's rules: held, read-only cards, an answer awaited, no channel", () => {
  const ready = buttons(S, card(PR101), null, false);
  assert.deepEqual(ready.map((b) => [b.label, b.command, b.disabled]), [['Approve and merge', 'approval.merge', null], ['Ask for changes', 'approval.ask-changes', null], ['Hold', 'approval.hold', null]]);
  const held = buttons(S, card(PR103), null, false);
  assert.deepEqual(held.map((b) => [b.label, b.disabled]), [['Approve and merge', 'It is on hold. Release the hold first.'], ['Ask for changes', null], ['Release hold', null]]);
  assert.ok(buttons(S, card('fx-decision-1'), null, false).every((b) => b.disabled === READ_ONLY_KIND));
  assert.ok(buttons(S, card('fx-spend-1'), null, false).every((b) => b.disabled === READ_ONLY_KIND));
  assert.ok(buttons(S, card(PR101), null, true).every((b) => b.disabled === WAITING_FOR_ANSWER));
  assert.ok(buttons(S, card(PR101), 'No way to the office.', false).every((b) => b.disabled === 'No way to the office.'), 'no channel: off, with why');
  assert.ok(buttons(null, null, null, false).every((b) => b.disabled));
  // Not approved at its head, or checks not passing: the contract's "not ready".
  const unready = { ...S, approvals: S.approvals.map((a) => (a.id === PR101 ? { ...a, checks: 'pending' as const } : a)) };
  assert.match(buttons(unready, unready.approvals[0], null, false)[0].disabled ?? '', /checks are not passing/);
});

test('the confirmation: the PR number typed exactly, and the owner-only line exactly when the card needs it', () => {
  assert.equal(confirmReady(card(PR101), '101', ''), true);
  assert.equal(confirmReady(card(PR101), ' 101 ', ''), true, 'spaces around the number are fine');
  for (const t of ['', '10', '1011', '#101', 'PR 101']) assert.equal(confirmReady(card(PR101), t, ''), false, t);
  assert.equal(confirmReady(card(PR102), '102', ''), false, 'owner-only: the second line is needed');
  assert.equal(confirmReady(card(PR102), '102', "i'm merging an owner-only change"), false, 'exactly as written');
  assert.equal(confirmReady(card(PR102), '102', OWNER_ONLY_CONFIRM), true);
  assert.equal(confirmReady(card('fx-spend-1'), '0', ''), false);
  assert.deepEqual(mergeCommand(card(PR101), '101', null), { type: 'approval.merge', repo: 'example/fixture', pr: 101, headSha: card(PR101).headSha, method: 'squash', confirm: '101', ownerOnlyConfirm: null });
});

test("every answer of the office's route is read honestly: only ok: true is done", () => {
  // The office as on main: it doesn't take approval commands.
  assert.deepEqual(readApprovalAnswer(400, { error: 'Not an allowed command (worker.talk, talk.send, worker.pause, worker.resume)' }), { kind: 'refused', code: 'http-400', message: 'The office refused the request (HTTP 400: Not an allowed command (worker.talk, talk.send, worker.pause, worker.resume)).' });
  // The owner's route (S4-M4): owner only, desktop only, confirmation, and "not built yet".
  assert.deepEqual(readApprovalAnswer(403, { ok: false, code: 'desktop-only', message: 'From the desktop app only.' }), { kind: 'refused', code: 'desktop-only', message: 'From the desktop app only.' });
  assert.deepEqual(readApprovalAnswer(403, { ok: false, code: 'not-owner', message: 'Only the owner can do this.' }).kind, 'refused');
  assert.deepEqual(readApprovalAnswer(200, { ok: false, code: 'not-available', message: "Checked and confirmed, but the owner's merge isn't built yet (S4-M3). Nothing was merged." }), { kind: 'refused', code: 'not-available', message: "Checked and confirmed, but the owner's merge isn't built yet (S4-M3). Nothing was merged." });
  assert.deepEqual(readApprovalAnswer(200, { ok: false, code: 'confirm-mismatch', message: 'Type 101.' }).kind, 'refused');
  assert.equal((readApprovalAnswer(429, null) as { code: string }).code, 'rate-limited');
  assert.deepEqual(readApprovalAnswer(200, { ok: true, seq: 12 }), { kind: 'done', seq: 12 });
  for (const junk of [null, 'ok', { ok: 'yes' }, { delivered: [] }, [], { ok: false, code: 'x'.repeat(80), message: 7 }]) {
    const r = readApprovalAnswer(200, junk);
    assert.equal(r.kind, 'refused', JSON.stringify(junk));
  }
  assert.equal((readApprovalAnswer(200, { ok: false, code: '<b>evil</b>', message: 'm' }) as { code: string }).code, 'refused', 'an odd code is never shown as a code');
  assert.deepEqual([outcomeTitle('not-available').text, outcomeTitle('desktop-only').text, outcomeTitle('http-400').text, outcomeTitle('mystery').text], ['Not built yet', 'Desktop app only', "The office doesn't take this yet", 'Refused']);
});

test('the request is exactly what the route takes: same origin, the session, JSON, x-icathos: 1, the contract body; a network failure is said', async () => {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const ok: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return { status: 200, json: async () => ({ ok: false, code: 'not-available', message: 'Not built yet. Nothing was held.' }) };
  };
  const r = await sendApproval({ type: 'approval.hold', approvalId: PR101, reason: null }, ok);
  assert.deepEqual(r, { kind: 'refused', code: 'not-available', message: 'Not built yet. Nothing was held.' });
  assert.equal(calls[0].url, '/api/icathos/command');
  assert.deepEqual([calls[0].init.method, calls[0].init.credentials, calls[0].init.headers], ['POST', 'same-origin', { 'content-type': 'application/json', 'x-icathos': '1' }]);
  assert.deepEqual(JSON.parse(calls[0].init.body), { type: 'approval.hold', approvalId: PR101 }, 'no reason: no reason field');
  assert.deepEqual(commandBody(mergeCommand(card(PR102), '102', OWNER_ONLY_CONFIRM)), { type: 'approval.merge', repo: 'example/fixture', pr: 102, headSha: card(PR102).headSha, method: 'squash', confirm: '102', ownerOnlyConfirm: OWNER_ONLY_CONFIRM });
  assert.equal('ownerOnlyConfirm' in commandBody(mergeCommand(card(PR101), '101', null)), false);
  const down: FetchLike = async () => { throw new Error('offline'); };
  assert.deepEqual(await sendApproval({ type: 'approval.release', approvalId: PR103 }, down), { kind: 'refused', code: 'network', message: "Couldn't reach the office (offline). Nothing was sent." });
  const html: FetchLike = async () => ({ status: 502, json: async () => { throw new Error('not json'); } });
  assert.equal((await sendApproval({ type: 'approval.release', approvalId: PR103 }, html) as { code: string }).code, 'http-502');
});

test('one channel, in a browser and in the desktop app (its shell forwards the route with the desktop proof)', async () => {
  const fake: FetchLike = async () => ({ status: 200, json: async () => ({ ok: false, code: 'not-available', message: 'm' }) });
  const channel = approvalChannel(fake);
  assert.ok('send' in channel);
  assert.equal(((await (channel as { send: (c: never) => Promise<{ kind: string }> }).send({ type: 'approval.release', approvalId: PR103 } as never)).kind), 'refused');
  const src = readFileSync(path.resolve(import.meta.dirname, '../../panels/tray/client.ts'), 'utf8');
  assert.doesNotMatch(src, /inDesktopShell|DESKTOP_NOT_YET|window\.icathos/, 'no desktop-app gate');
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

test('the tray imports its own files, the contract (icathos/api) and, in the preview only, the FIXTURE approvals; no innerHTML; no direct fetch or merge', () => {
  const files = sources(tray);
  assert.ok(files.length >= 10);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const rel = path.relative(icathos, f).replace(/\\/g, '/');
    for (const m of src.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|<script[^>]*\ssrc=["']([^"']+)["']/g)) {
      const s = m[1] ?? m[2] ?? m[3];
      if (s.startsWith('.')) {
        const target = path.relative(icathos, path.resolve(path.dirname(f), s)).replace(/\\/g, '/');
        const ok = target.startsWith('panels/tray/') || /^api\/[a-z-]+\.js$/.test(target) || (rel === 'panels/tray/preview/main.ts' && target === 'server/fixtures.js');
        if (!ok) bad.push(`${rel} -> ${s}`);
      } else if (!/^(vite|node:.*)$/.test(s)) bad.push(`${rel} -> ${s}`);
    }
    if (f.endsWith('.ts') && /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/.test(src)) bad.push(`${rel} uses innerHTML`);
    // The tray never fetches by itself: the host hands it a channel (client.ts takes the fetch it's given).
    if (f.endsWith('.ts') && /\bfetch\(|XMLHttpRequest|WebSocket|gh pr merge|child_process|eval\(/.test(src)) bad.push(`${rel} sends something by itself`);
  }
  assert.deepEqual(bad, []);
});

test('the tray consumes the API and never redeclares one of its types (the owner\'s rule for the panels)', () => {
  const names = (dir: string) => sources(dir).filter((f) => f.endsWith('.ts')).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/^export (?:type|interface|class) (\w+)/gm)].map((m) => m[1]));
  const api = new Set(names(path.join(icathos, 'api')));
  assert.ok(api.has('SyncStatus') && api.has('ReadonlyApprovalsSnapshot'), 'found the API names');
  assert.deepEqual(names(tray).filter((n) => api.has(n)), []);
});
