// API v2, the approvals stream (S4-M2; icathos/docs/stage4-plan.md §1.6): the Approval model, its two
// events, the four approval.* commands (shape and rules only; nothing executes), and the fixtures. v1 and
// the track contract are untouched.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_VERSION } from '../../api/model.js';
import { TRACK_VERSION } from '../../api/track.js';
import { ClientStore } from '../../api/client.js';
import {
  API_V2, applyApprovalEvent, approvalIdOf, approvalProblem, emptyApprovals, trayView,
  type Approval, type ApprovalEvent, type ApprovalsEnvelope,
} from '../../api/approvals.js';
import {
  APPROVAL_COMMANDS, approvalsHello, checkApprovalCommand, OWNER_ONLY_CONFIRM, parseApprovalCommand, parseApprovalsClientMessage,
  type ApprovalCommand, type ApprovalCommandResult, type ApprovalErrorCode,
} from '../../api/approvals-protocol.js';
import { handleClientMessage } from '../../server/adapter.js';
import { FIXTURE_ORIGIN } from '../../server/fake-adapter.js';
import { answerFixtureApprovalCommand, createFixtureApprovals, createFixtureBackend, FIXTURE_APPROVALS } from '../../server/fixtures.js';

const T0 = '2026-12-01T17:00:00.000Z';
const HEAD = '1f3e5a7c9b2d4f6e8a0c1b3d5f7e9a2c4b6d8f0e';
const OTHER = '9'.repeat(40);
const env = (seq: number, event: ApprovalEvent): ApprovalsEnvelope => ({ epoch: 'e1', seq, at: T0, event });
const prA = (p: Partial<Approval> = {}): Approval => ({
  id: approvalIdOf('o/r', 7), kind: 'pr', repo: 'o/r', pr: 7, headSha: HEAD, title: 'A change', summary: null, verdict: null,
  checks: 'passing', risk: [], ownerOnly: [], mergeOrder: null, heldBy: null, media: [], source: 'office', updatedAt: T0, ...p,
});
const merge = (p: Partial<Extract<ApprovalCommand, { type: 'approval.merge' }>> = {}) =>
  ({ type: 'approval.merge', repo: 'example/fixture', pr: 101, headSha: HEAD, method: 'squash', confirm: '101', ownerOnlyConfirm: null, ...p });

test('versions: v1 stays 1, the track stream stays its own, approvals are API v2; v1 and track files unchanged by this', () => {
  assert.equal(API_VERSION, 1);
  assert.equal(TRACK_VERSION, 2);
  assert.equal(API_V2, 2);
  assert.deepEqual(approvalsHello('h1', null), { type: 'approvals-hello', id: 'h1', apiVersion: 2, resume: null });
  // The approvals files import nothing from the v1 or track modules but the shared model types.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const f of ['api/approvals.ts', 'api/approvals-protocol.ts']) {
    const src = readFileSync(join(root, f), 'utf8');
    assert.equal(/from '\.\/(events|protocol|track|track-protocol|client|track-client)\.js'/.test(src), false, f);
  }
});

test('a v1 ClientStore ignores every approvals message, and a v1 server refuses an approvals hello', () => {
  const core = createFixtureBackend();
  const store = new ClientStore({ send: (m) => handleClientMessage(core, m).forEach((x) => store.receive(x)) });
  store.connect();
  const before = store.state;
  const snap = createFixtureApprovals();
  for (const m of [{ type: 'approvals-snapshot', id: 'h1', snapshot: snap }, { type: 'approvals-events', events: [] }, { type: 'approval-command-result', id: 'c', result: { ok: true, seq: 1 } }]) store.receive(m as never);
  assert.equal(store.state, before);
  assert.equal(handleClientMessage(core, approvalsHello('a1', null))[0].type, 'error');
});

test('the reducer: upsert replaces by id, remove drops, order is merge order then id; epoch, seq and frozen state hold', () => {
  let s = emptyApprovals('e1', T0, FIXTURE_ORIGIN, true);
  assert.throws(() => applyApprovalEvent(s, env(2, { type: 'approval.remove', approvalId: 'x' })), /does not follow/);
  assert.throws(() => applyApprovalEvent(s, { ...env(1, { type: 'approval.remove', approvalId: 'x' }), epoch: 'other' }), /epoch/);
  const b = prA({ id: approvalIdOf('o/r', 8), pr: 8, mergeOrder: 1 });
  s = applyApprovalEvent(s, env(1, { type: 'approval.upsert', approval: prA() }));
  s = applyApprovalEvent(s, env(2, { type: 'approval.upsert', approval: b }));
  assert.deepEqual(s.approvals.map((a) => a.pr), [8, 7], 'ordered ones first');
  s = applyApprovalEvent(s, env(3, { type: 'approval.upsert', approval: prA({ headSha: OTHER, title: 'A change, again' }) }));
  assert.equal(s.approvals.find((a) => a.pr === 7)!.headSha, OTHER, 'a new head replaces the card');
  assert.equal(s.approvals.length, 2);
  s = applyApprovalEvent(s, env(4, { type: 'approval.remove', approvalId: approvalIdOf('o/r', 8) }));
  assert.deepEqual(s.approvals.map((a) => a.pr), [7]);
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.approvals[0]));
  assert.throws(() => { (s.approvals as unknown as unknown[]).push(1); }, TypeError);
});

test('only true records: a PR needs its repository, number, full head and matching id; other kinds have none', () => {
  const bad: [Partial<Approval>, RegExp][] = [
    [{ repo: 'no-slash' }, /repository/],
    [{ pr: 0 }, /number/],
    [{ headSha: 'abc123' }, /exact head/],
    [{ headSha: HEAD.toUpperCase() }, /exact head/],
    [{ id: 'pr:o/r:8' }, /id is pr:<repo>:<number>/],
    [{ title: '  ' }, /title/],
    [{ ownerOnly: [''] }, /reasons/],
    [{ risk: Array.from({ length: 13 }, () => 'r') }, /reasons/],
    [{ verdict: { state: 'approve', reviews: [] } }, /reviews behind it/],
    [{ mergeOrder: 0 }, /merge order/],
    [{ kind: 'decision', id: 'd1' }, /no repository, PR or head/],
    [{ kind: 'decision', repo: null, pr: null, headSha: null }, /never starts with pr:/], // so a merge can never target a decision card
    [{ kind: 'nope' as never }, /unknown kind/],
    // Reviewer D's probe (fuzyb/agent-office#56): each of these was accepted.
    [{ verdict: { state: 'merged' as never, reviews: [{ reviewer: 'R', provider: 'claude', at: T0 }] } }, /approve or changes-needed/],
    [{ verdict: { state: 'approve', reviews: [42 as never] } }, /a review is/],
    [{ verdict: { state: 'approve', reviews: [{ reviewer: '', provider: 'claude', at: T0 }] } }, /a review is/],
    [{ verdict: { state: 'approve', reviews: [{ reviewer: 'R', provider: 'gemini' as never, at: T0 }] } }, /a review is/],
    [{ verdict: { state: 'approve', reviews: [{ reviewer: 'R', provider: null, at: 'yesterday' }] } }, /a review is/],
    [{ verdict: 'approved' as never }, /approve or changes-needed/],
    [{ checks: 'all-green-trust-me' as never }, /unknown checks state/],
    [{ heldBy: { by: 7 as never, at: T0, reason: null } }, /who held it and when/],
    [{ heldBy: { by: 'Sky', at: 'last week', reason: null } }, /who held it and when/],
    [{ heldBy: { by: 'Sky', at: T0, reason: 5 as never } }, /hold reason/],
    [{ updatedAt: 'yesterday' }, /updatedAt/],
    [{ updatedAt: 'Dec 1 2026' }, /updatedAt/],
    [{ media: [{ evil: true } as never] }, /media/],
    [{ media: 'fx-media-1' as never }, /media/],
    [{ media: Array.from({ length: 51 }, (_, i) => `m${i}`) }, /media/],
    [{ source: 'trust-me' as never }, /unknown source/],
    [{ risk: 'one reason' as never }, /reasons/],
  ];
  for (const [p, why] of bad) {
    assert.match(approvalProblem(prA(p)) ?? '', why, JSON.stringify(p));
    assert.throws(() => applyApprovalEvent(emptyApprovals('e1', T0, FIXTURE_ORIGIN, true), env(1, { type: 'approval.upsert', approval: prA(p) })), why);
  }
  assert.equal(approvalProblem(prA()), null);
  assert.equal(approvalProblem(prA({ kind: 'spend', id: 's1', repo: null, pr: null, headSha: null })), null);
  // The true shapes still pass: every verdict state, a review with no known provider, a hold, media, each source.
  for (const ok of [
    { verdict: { state: 'changes-needed' as const, reviews: [{ reviewer: 'R', provider: null, at: '2026-12-01T17:00:00Z' }] } },
    { heldBy: { by: 'Sky', at: '2026-12-01T17:00:00+01:00', reason: null } },
    { media: ['fx-media-1', 'fx-media-2'] }, { checks: 'unknown' as const }, { source: 'fixture' as const },
  ]) assert.equal(approvalProblem(prA(ok)), null, JSON.stringify(ok));
});

test('the tray: "not in the feed yet" until a source reports approvals; then open and held apart', () => {
  assert.deepEqual(trayView(emptyApprovals('e', T0, FIXTURE_ORIGIN, false)), { kind: 'not-in-feed' });
  const v = trayView(createFixtureApprovals());
  assert.equal(v.kind, 'known');
  assert.deepEqual(v.kind === 'known' && v.held.map((a) => a.pr), [103]);
  assert.deepEqual(v.kind === 'known' && v.open.map((a) => a.id), [approvalIdOf('example/fixture', 101), approvalIdOf('example/fixture', 102), 'fx-decision-1', 'fx-spend-1']);
});

test('parse: exactly the four commands in their shapes; squash only; bounded text; unknown fields dropped', () => {
  assert.deepEqual([...APPROVAL_COMMANDS], ['approval.merge', 'approval.ask-changes', 'approval.hold', 'approval.release']);
  assert.deepEqual(parseApprovalCommand({ ...merge(), extra: 1, ownerOnlyConfirm: undefined }), merge());
  assert.deepEqual(parseApprovalCommand({ type: 'approval.hold', approvalId: 'x' }), { type: 'approval.hold', approvalId: 'x', reason: null });
  assert.deepEqual(parseApprovalCommand({ type: 'approval.release', approvalId: 'x', by: 'someone' }), { type: 'approval.release', approvalId: 'x' });
  for (const bad of [
    merge({ method: 'merge' as never }), merge({ method: 'rebase' as never }), { ...merge(), method: undefined },
    merge({ headSha: 'abc' }), merge({ headSha: HEAD.toUpperCase() }), merge({ pr: -1 }), merge({ pr: 1.5 }), merge({ repo: '../x' }), merge({ repo: 'x/..' }), merge({ repo: 'a/b/c' }),
    { ...merge(), confirm: undefined }, merge({ confirm: 'x'.repeat(21) }), merge({ ownerOnlyConfirm: 7 as never }),
    { type: 'approval.ask-changes', approvalId: 'x', text: '  ' }, { type: 'approval.ask-changes', approvalId: 'x', text: 'x'.repeat(4001) },
    { type: 'approval.hold', approvalId: 'x', reason: 'x'.repeat(301) }, { type: 'approval.hold', approvalId: '' },
    { type: 'approval.approve', approvalId: 'x' }, { type: 'gh.merge', number: 1 }, { type: 'worker.talk', workerId: 'w', text: 'x' }, null, [], 'approval.merge',
  ]) assert.equal(parseApprovalCommand(bad), null, JSON.stringify(bad)?.slice(0, 90));
  assert.ok(parseApprovalsClientMessage({ type: 'approval-command', id: 'c1', command: merge() }));
  assert.equal(parseApprovalsClientMessage({ type: 'approval-command', id: 'c1', command: merge({ method: 'merge' as never }) }), null);
  assert.equal(parseApprovalsClientMessage({ type: 'approvals-hello', id: 'h', apiVersion: 2, resume: { epoch: 'e', seq: -1 } }), null);
});

test('the rules, in order: the card exists, PR only, the head has not moved, not held, the typed number, the owner-only line', () => {
  const s = createFixtureApprovals();
  const check = (c: unknown) => checkApprovalCommand(s, parseApprovalCommand(c)!)?.code ?? 'ok';
  assert.equal(check(merge()), 'ok');
  assert.equal(check(merge({ pr: 999, confirm: '999' })), 'unknown-approval');
  assert.equal(check(merge({ headSha: OTHER })), 'head-moved');
  assert.equal(check(merge({ confirm: '#101' })), 'confirm-mismatch');
  assert.equal(check(merge({ confirm: ' 101 ' })), 'ok', 'spaces around the typed number are fine');
  const b = { pr: 102, headSha: '2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c', confirm: '102' };
  assert.equal(check(merge(b)), 'owner-only-confirm');
  assert.match(checkApprovalCommand(s, parseApprovalCommand(merge(b))!)!.message, /GOVERNANCE path/);
  assert.equal(check(merge({ ...b, ownerOnlyConfirm: "i'm merging an owner-only change" })), 'owner-only-confirm', 'exactly as written');
  assert.equal(check(merge({ ...b, ownerOnlyConfirm: OWNER_ONLY_CONFIRM })), 'ok');
  assert.equal(check(merge({ pr: 103, headSha: '3b5d7f9a1c2e4b6d8f0a3c5e7b9d1f2a4c6e8b0d', confirm: '103' })), 'held');
  assert.equal(check({ type: 'approval.hold', approvalId: approvalIdOf('example/fixture', 103) }), 'already-held');
  assert.equal(check({ type: 'approval.release', approvalId: approvalIdOf('example/fixture', 103) }), 'ok');
  assert.equal(check({ type: 'approval.release', approvalId: approvalIdOf('example/fixture', 101) }), 'not-held');
  // Reviewer D's probe (fuzyb/agent-office#56): decision and spend cards are read only in Stage 4 (plan §1.6).
  for (const id of ['fx-decision-1', 'fx-spend-1']) {
    assert.equal(check({ type: 'approval.hold', approvalId: id, reason: 'Not this week' }), 'read-only', id);
    assert.equal(check({ type: 'approval.release', approvalId: id }), 'read-only', id);
  }
  assert.equal(check({ type: 'approval.hold', approvalId: approvalIdOf('example/fixture', 101) }), 'ok', 'a PR card can be held');
  assert.equal(check({ type: 'approval.ask-changes', approvalId: 'fx-decision-1', text: 'more detail' }), 'not-mergeable', 'only a PR has an author');
  assert.equal(check({ type: 'approval.ask-changes', approvalId: approvalIdOf('example/fixture', 101), text: 'Rename the test.' }), 'ok');
});

test('a merge the office would refuse is refused up front: no approving verdict, or checks not passing (not-ready)', () => {
  const s = createFixtureApprovals();
  const card = s.approvals.find((a) => a.pr === 101)!;
  const withCard = (p: Partial<Approval>) => {
    const next = applyApprovalEvent(s, { epoch: s.epoch, seq: s.seq + 1, at: T0, event: { type: 'approval.upsert', approval: { ...(card as Approval), ...p } } });
    return checkApprovalCommand(next, parseApprovalCommand(merge())!)?.code ?? 'ok';
  };
  assert.equal(withCard({}), 'ok');
  assert.equal(withCard({ verdict: null }), 'not-ready');
  assert.equal(withCard({ verdict: { state: 'changes-needed', reviews: [{ reviewer: 'Reviewer D', provider: 'claude', at: T0 }] } }), 'not-ready');
  for (const checks of ['failing', 'pending', 'none', 'unknown'] as const) assert.equal(withCard({ checks }), 'not-ready', checks);
  assert.equal(withCard({ headSha: OTHER, verdict: null }), 'head-moved', 'a moved head is said first');
});

test('nothing executes: the fixtures refuse a broken command with its rule, and answer a valid one not-available', () => {
  const s = createFixtureApprovals();
  assert.equal(answerFixtureApprovalCommand(s, { type: 'nope' }).ok, false);
  assert.deepEqual(answerFixtureApprovalCommand(s, merge({ headSha: OTHER })), { ok: false, code: 'head-moved', message: 'Changed since you looked: the pull request has a new head. Look again before merging.' });
  for (const valid of [merge(), { type: 'approval.hold', approvalId: approvalIdOf('example/fixture', 101) }, { type: 'approval.release', approvalId: approvalIdOf('example/fixture', 103) }]) {
    const r = answerFixtureApprovalCommand(s, valid);
    assert.equal(r.ok === false && r.code, 'not-available');
  }
  assert.equal(createFixtureApprovals().seq, s.seq, 'answering changed nothing');
  // No code path in icathos/ runs gh, git, a process or the network for approvals.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const f of ['api/approvals.ts', 'api/approvals-protocol.ts', 'server/fixtures.ts']) {
    const src = readFileSync(join(root, f), 'utf8');
    for (const banned of ['child_process', 'spawn(', 'exec(', 'fetch(', 'gh pr', 'node:http']) assert.equal(src.includes(banned), false, `${f} mentions ${banned}`);
  }
});

test('fixtures: labelled fixture, a fake repository, every record true, one of each state the tray shows', () => {
  const s = createFixtureApprovals();
  assert.equal(s.origin.kind, 'fixture');
  assert.equal(s.inFeed, true);
  assert.equal(s.approvals.length, FIXTURE_APPROVALS.length);
  assert.ok(s.approvals.every((a) => a.source === 'fixture' && approvalProblem(a) === null));
  assert.ok(s.approvals.filter((a) => a.kind === 'pr').every((a) => a.repo === 'example/fixture'));
  assert.deepEqual([...new Set(s.approvals.map((a) => a.kind))].sort(), ['decision', 'pr', 'spend']);
  assert.ok(s.approvals.some((a) => a.ownerOnly.length && a.kind === 'pr'), 'an owner-only PR');
  assert.ok(s.approvals.some((a) => a.heldBy), 'a held card');
  assert.ok(s.approvals.some((a) => a.verdict && a.verdict.reviews.length === 2), 'a strict-tier verdict with two reviews');
});

test("the owner's merge answers (S4-M3): four new refusal codes, and a merge's commit and tree check, additive in v2", () => {
  // These are the shapes the office's route sends (src/server/http/routes/icathos.ts runOwnerMerge); typed here, so tsc holds them.
  const codes: ApprovalErrorCode[] = ['stopped', 'busy', 'behind', 'refused'];
  const refusals: ApprovalCommandResult[] = codes.map((code) => ({ ok: false, code, message: `${code}: nothing was merged.` }));
  const merged: ApprovalCommandResult = { ok: true, seq: 1, mergeCommit: 'c'.repeat(40), tree: 'mismatch', message: 'Merged, but the merged tree isn\'t the head you approved.' };
  const plain: ApprovalCommandResult = { ok: true, seq: 2 };
  assert.deepEqual(refusals.map((r) => !r.ok && r.code), codes);
  assert.equal(merged.ok && merged.tree, 'mismatch');
  assert.equal(plain.ok && plain.mergeCommit, undefined, 'the merge fields are optional: older answers still fit');
  assert.equal(API_V2, 2, 'still API v2');
});
