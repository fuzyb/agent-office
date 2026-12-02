// Stage 4 approvals (API v2, part 1): the Approval model and its checks, the two events and their
// reducer, the four approval.* commands (validation only), the handler, and the fixtures.
// Nothing here merges, holds or sends anything: every valid command ends at `not-available`.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVALS_VERSION, applyApprovalEvent, approvalProblem, emptyApprovals, mergeBlockers, trayOrder,
  type Approval, type ReadonlyApproval,
} from '../../api/approvals.js';
import {
  approvalRefusal, approvalsHello, confirmsPr, MAX_CHANGES_TEXT, MERGE_METHOD, OWNER_ONLY_CONFIRM,
  parseApprovalCommand, parseApprovalsClientMessage, type ApprovalCommand,
} from '../../api/approvals-protocol.js';
import { API_VERSION } from '../../api/model.js';
import { TRACK_VERSION } from '../../api/track.js';
import { FakeApprovalsBackend, handleApprovalsMessage, NOT_WIRED } from '../../server/approvals-adapter.js';
import { createFixtureApprovalsBackend, createFixtureBackend, FIXTURE_APPROVALS, FIXTURE_NOW } from '../../server/fixtures.js';
import { createFixtureTrackBackend } from '../../server/track-fixtures.js';

const fx = (id: string): Approval => JSON.parse(JSON.stringify(FIXTURE_APPROVALS.find((a) => a.id === id))) as Approval;
const head = (a: Approval | ReadonlyApproval) => a.headSha as string;

function merge(a: Approval | ReadonlyApproval, over: Partial<Extract<ApprovalCommand, { type: 'approval.merge' }>> = {}): ApprovalCommand {
  return {
    type: 'approval.merge', approvalId: a.id, repo: a.repo as string, pr: a.pr as number, headSha: head(a),
    method: MERGE_METHOD, confirm: String(a.pr), ownerOnlyConfirm: null, ...over,
  };
}

test('v1 and the track are untouched: their versions stay, and approvals have their own', () => {
  assert.equal(API_VERSION, 1);
  assert.equal(TRACK_VERSION, 2);
  assert.equal(APPROVALS_VERSION, 1);
  assert.equal(createFixtureBackend().snapshot().apiVersion, 1);
  assert.equal((createFixtureBackend().snapshot() as unknown as Record<string, unknown>).approvals, undefined);
  assert.equal((createFixtureTrackBackend().trackSnapshot() as unknown as Record<string, unknown>).approvals, undefined);
});

test('every fixture approval is a true record, labelled fixture, on example/fixture only', () => {
  assert.equal(FIXTURE_APPROVALS.length, 5);
  for (const a of FIXTURE_APPROVALS) {
    assert.equal(approvalProblem(a), null, a.id);
    assert.equal(a.source, 'fixture');
    if (a.repo !== null) assert.equal(a.repo, 'example/fixture');
    if (a.link !== null) assert.match(a.link, /^https:\/\/github\.com\/example\/fixture\//);
  }
  const s = createFixtureApprovalsBackend().approvalsSnapshot();
  assert.equal(s.origin.kind, 'fixture');
  assert.equal(s.inFeed, true);
  assert.equal(s.seq, 5);
  assert.deepEqual(s.approvals.map((a) => a.id), ['fx-a1', 'fx-a2', 'fx-a3', 'fx-a4', 'fx-a5']);
  assert.equal(s.generatedAt, new Date(FIXTURE_NOW).toISOString());
  assert.deepEqual(trayOrder(s).map((a) => a.id), ['fx-a1', 'fx-a2', 'fx-a3', 'fx-a4', 'fx-a5']);
});

test('approvalProblem refuses records that are not true', () => {
  const pr = fx('fx-a1');
  const bad: [string, Approval][] = [
    ['no head', { ...pr, headSha: null }],
    ['short head', { ...pr, headSha: head(pr).slice(0, 12) }],
    ['upper-case head', { ...pr, headSha: head(pr).toUpperCase() }],
    ['no number', { ...pr, pr: null }],
    ['number 0', { ...pr, pr: 0 }],
    ['no repo', { ...pr, repo: null }],
    ['bad repo', { ...pr, repo: 'not a repo' }],
    ['blank title', { ...pr, title: '  ' }],
    ['merge order 0', { ...pr, mergeOrder: 0 }],
    ['stale review', { ...pr, verdict: { ...pr.verdict!, reviews: [{ ...pr.verdict!.reviews[0], sha: 'a'.repeat(40) }] } }],
    ['verdict without reviews', { ...pr, verdict: { state: 'approve', needed: 1, reviews: [] } }],
    ['approve with too few', { ...pr, verdict: { ...pr.verdict!, needed: 2 } }],
    ['approve over changes', { ...pr, verdict: { ...pr.verdict!, reviews: [...pr.verdict!.reviews, { ...pr.verdict!.reviews[0], verdict: 'changes' }] } }],
    ['checks of another commit', { ...pr, checks: { ...pr.checks, sha: 'a'.repeat(40) } }],
    ['passing with no commit', { ...pr, checks: { ...pr.checks, sha: null } }],
    ['passing with a failure', { ...pr, checks: { ...pr.checks, items: [{ name: 'test', state: 'fail' }] } }],
    ['none with checks', { ...pr, checks: { state: 'none', sha: null, items: [{ name: 'test', state: 'pass' }] } }],
    ['unknown risk', { ...pr, risk: ['scary' as never] }],
    ['repeated risk', { ...pr, risk: ['source', 'source'] }],
    ['13 owner-only reasons', { ...pr, ownerOnly: Array.from({ length: 13 }, (_, i) => `reason ${i}`) }],
    ['long owner-only reason', { ...pr, ownerOnly: ['x'.repeat(301)] }],
    ['remote link', { ...pr, link: 'https://evil.example/pull/7' }],
    ['link with a token', { ...pr, link: 'https://github.com/example/fixture/pull/7?token=abc' }],
    ['javascript link', { ...pr, link: 'javascript:alert(1)' }],
    ['bad media id', { ...pr, media: [''] }],
    ['blank hold', { ...pr, heldBy: { by: '', at: pr.updatedAt, reason: null } }],
    ['decision with a head', { ...fx('fx-a4'), headSha: head(pr) }],
    ['decision with a number', { ...fx('fx-a4'), pr: 3 }],
    ['decision with a verdict', { ...fx('fx-a4'), verdict: pr.verdict }],
    ['spend with a merge order', { ...fx('fx-a5'), mergeOrder: 1 }],
    ['spend with checks of a commit', { ...fx('fx-a5'), checks: { state: 'passing', sha: head(pr), items: [] } }],
    ['unknown kind', { ...pr, kind: 'deploy' as never }],
  ];
  for (const [why, a] of bad) assert.notEqual(approvalProblem(a), null, why);
});

test('applyApprovalEvent: upsert replaces by id, remove drops it, order and epoch are enforced, state is frozen', () => {
  const origin = { kind: 'fixture' as const, label: 'test' };
  let s = emptyApprovals('e1', '2026-12-01T00:00:00.000Z', origin, true);
  const a1 = fx('fx-a1');
  s = applyApprovalEvent(s, { epoch: 'e1', seq: 1, at: '2026-12-01T00:00:01.000Z', event: { type: 'approval.upsert', approval: a1 } });
  s = applyApprovalEvent(s, { epoch: 'e1', seq: 2, at: '2026-12-01T00:00:02.000Z', event: { type: 'approval.upsert', approval: { ...a1, title: 'Renamed' } } });
  assert.equal(s.approvals.length, 1);
  assert.equal(s.approvals[0].title, 'Renamed');
  assert.equal(s.generatedAt, '2026-12-01T00:00:02.000Z');
  assert.throws(() => { (s.approvals[0] as { title: string }).title = 'x'; }, TypeError);
  assert.throws(() => applyApprovalEvent(s, { epoch: 'e1', seq: 4, at: 'x', event: { type: 'approval.remove', approvalId: 'fx-a1' } }), /does not follow/);
  assert.throws(() => applyApprovalEvent(s, { epoch: 'e2', seq: 3, at: 'x', event: { type: 'approval.remove', approvalId: 'fx-a1' } }), /epoch/);
  assert.throws(() => applyApprovalEvent(s, { epoch: 'e1', seq: 3, at: 'x', event: { type: 'approval.upsert', approval: { ...a1, headSha: 'nope' } } }), /head SHA/);
  s = applyApprovalEvent(s, { epoch: 'e1', seq: 3, at: 'x', event: { type: 'approval.remove', approvalId: 'fx-a1' } });
  assert.deepEqual(s.approvals, []);
  assert.equal(s.seq, 3);
});

test('mergeBlockers: only a ready, unheld pull request with an approving verdict and passing checks at its head', () => {
  assert.deepEqual(mergeBlockers(fx('fx-a1')), []);
  assert.deepEqual(mergeBlockers(fx('fx-a2')), []);
  assert.match(mergeBlockers(fx('fx-a3')).join(' '), /Held by Owner \(fixture\)/);
  assert.match(mergeBlockers(fx('fx-a4'))[0], /read-only in Stage 4/);
  assert.match(mergeBlockers(fx('fx-a5'))[0], /read-only in Stage 4/);
  const a = fx('fx-a1');
  assert.match(mergeBlockers({ ...a, verdict: null }).join(' '), /No review counts/);
  assert.match(mergeBlockers({ ...a, checks: { state: 'pending', sha: head(a), items: [] } }).join(' '), /still running/);
  assert.match(mergeBlockers({ ...a, checks: { state: 'none', sha: null, items: [] } }).join(' '), /requires no checks/);
  assert.match(mergeBlockers({ ...a, checks: { state: 'unknown', sha: null, items: [] } }).join(' '), /unknown/);
});

test('parseApprovalCommand accepts exactly the four commands and drops unknown fields', () => {
  const a = fx('fx-a1');
  assert.deepEqual(parseApprovalCommand({ ...merge(a), evil: true, admin: true, auto: true }), merge(a));
  assert.deepEqual(parseApprovalCommand({ ...merge(a), ownerOnlyConfirm: undefined }), merge(a));
  assert.deepEqual(parseApprovalCommand({ type: 'approval.ask-changes', approvalId: 'fx-a1', repo: a.repo, pr: a.pr, headSha: head(a), text: 'Rename the test', x: 1 }),
    { type: 'approval.ask-changes', approvalId: 'fx-a1', repo: a.repo, pr: a.pr, headSha: head(a), text: 'Rename the test' });
  assert.deepEqual(parseApprovalCommand({ type: 'approval.hold', approvalId: 'fx-a1' }), { type: 'approval.hold', approvalId: 'fx-a1', reason: null });
  assert.deepEqual(parseApprovalCommand({ type: 'approval.hold', approvalId: 'fx-a1', reason: 'later' }), { type: 'approval.hold', approvalId: 'fx-a1', reason: 'later' });
  assert.deepEqual(parseApprovalCommand({ type: 'approval.release', approvalId: 'fx-a1', reason: 'x' }), { type: 'approval.release', approvalId: 'fx-a1' });
  const m = merge(a) as Record<string, unknown>;
  for (const bad of [
    null, [], 'approval.merge', {},
    { ...m, method: 'merge' }, { ...m, method: 'rebase' }, { ...m, method: undefined },
    { ...m, headSha: head(a).slice(0, 7) }, { ...m, headSha: head(a).toUpperCase() }, { ...m, headSha: undefined },
    { ...m, pr: 0 }, { ...m, pr: -1 }, { ...m, pr: 1.5 }, { ...m, pr: '7' },
    { ...m, repo: 'example' }, { ...m, repo: 'a/b/c' }, { ...m, repo: '../x' + '/y z' },
    { ...m, approvalId: '' }, { ...m, approvalId: 'x'.repeat(201) },
    { ...m, confirm: '' }, { ...m, confirm: '   ' }, { ...m, confirm: 7 }, { ...m, confirm: 'x'.repeat(101) },
    { ...m, ownerOnlyConfirm: 3 }, { ...m, ownerOnlyConfirm: '' },
    { type: 'approval.ask-changes', approvalId: 'fx-a1', repo: a.repo, pr: a.pr, headSha: head(a), text: ' ' },
    { type: 'approval.ask-changes', approvalId: 'fx-a1', repo: a.repo, pr: a.pr, headSha: head(a), text: 'x'.repeat(MAX_CHANGES_TEXT + 1) },
    { type: 'approval.ask-changes', approvalId: 'fx-a1', text: 'hi' },
    { type: 'approval.hold', approvalId: 'fx-a1', reason: 'x'.repeat(301) },
    { type: 'approval.hold', approvalId: 'fx-a1', reason: 5 },
    { type: 'approval.release' },
    { type: 'approval.approve', approvalId: 'fx-a1' }, { type: 'gh.merge', pr: 7 }, { type: 'site.deploy' }, { type: 'worker.pause', workerId: 'w' },
  ]) assert.equal(parseApprovalCommand(bad), null, JSON.stringify(bad)?.slice(0, 120));
  assert.ok(parseApprovalCommand({ type: 'approval.ask-changes', approvalId: 'fx-a1', repo: a.repo, pr: a.pr, headSha: head(a), text: 'x'.repeat(MAX_CHANGES_TEXT) }));
});

test('parseApprovalsClientMessage validates hellos and commands, and is not v1 or the track', () => {
  assert.deepEqual(parseApprovalsClientMessage({ type: 'approvals-hello', id: 'h', approvalsVersion: 1 }), { type: 'approvals-hello', id: 'h', approvalsVersion: 1, resume: null });
  assert.deepEqual(approvalsHello('h', { epoch: 'e', seq: 2 }), { type: 'approvals-hello', id: 'h', approvalsVersion: APPROVALS_VERSION, resume: { epoch: 'e', seq: 2 } });
  assert.deepEqual(parseApprovalsClientMessage({ type: 'approvals-hello', id: 'h', approvalsVersion: 1, resume: { epoch: 'e', seq: 3, x: 1 } }),
    { type: 'approvals-hello', id: 'h', approvalsVersion: 1, resume: { epoch: 'e', seq: 3 } });
  for (const bad of [
    { type: 'approvals-hello', approvalsVersion: 1 },
    { type: 'approvals-hello', id: 'h', approvalsVersion: '1' },
    { type: 'approvals-hello', id: 'h', approvalsVersion: 1, resume: { epoch: 'e', seq: -1 } },
    { type: 'approval-command', command: { type: 'approval.release', approvalId: 'a' } },
    { type: 'approval-command', id: 'c', command: { type: 'worker.pause', workerId: 'w' } },
    { type: 'hello', id: 'h', apiVersion: 1, resume: null },
    { type: 'track-hello', id: 'h', trackVersion: 2, resume: null },
    { type: 'command', id: 'c', command: { type: 'approval.release', approvalId: 'a' } },
  ]) assert.equal(parseApprovalsClientMessage(bad), null, JSON.stringify(bad));
});

test('confirmsPr: the typed number, with or without #, and nothing else', () => {
  assert.equal(confirmsPr('7', 7), true);
  assert.equal(confirmsPr(' #7 ', 7), true);
  for (const t of ['8', '#07', '07', '7x', '# 7', 'seven', '', '77', '-7']) assert.equal(confirmsPr(t, 7), false, t);
});

test('approvalRefusal: changed since you looked, typed confirmations, holds and blockers', () => {
  const all = createFixtureApprovalsBackend().approvalsSnapshot().approvals;
  const a1 = all.find((a) => a.id === 'fx-a1')!;
  const a2 = all.find((a) => a.id === 'fx-a2')!;
  const a3 = all.find((a) => a.id === 'fx-a3')!;
  const code = (c: ApprovalCommand) => approvalRefusal(all, c)?.code ?? 'pass';
  assert.equal(code(merge(a1)), 'pass');
  assert.equal(code(merge(a1, { confirm: '#7' })), 'pass');
  assert.equal(code(merge(a1, { approvalId: 'gone' })), 'unknown-approval');
  assert.equal(code(merge(a1, { headSha: 'a'.repeat(40) })), 'changed');
  assert.equal(code(merge(a1, { pr: 70 })), 'changed');
  assert.equal(code(merge(a1, { repo: 'example/other' })), 'changed');
  assert.equal(code(merge(a1, { confirm: '8' })), 'confirm-mismatch');
  // Owner-only: the second line, exactly.
  assert.equal(code(merge(a2)), 'confirm-mismatch');
  assert.deepEqual(approvalRefusal(all, merge(a2))!.reasons, [...a2.ownerOnly]);
  assert.equal(code(merge(a2, { ownerOnlyConfirm: 'yes' })), 'confirm-mismatch');
  assert.equal(code(merge(a2, { ownerOnlyConfirm: OWNER_ONLY_CONFIRM })), 'pass');
  assert.equal(code(merge(a3)), 'held');
  // Read-only kinds.
  assert.equal(code({ ...merge(a1), approvalId: 'fx-a4' }), 'invalid');
  assert.equal(code({ type: 'approval.ask-changes', approvalId: 'fx-a5', repo: 'example/fixture', pr: 4, headSha: head(a1), text: 'x' }), 'invalid');
  // Blockers, each listed.
  const pending = [{ ...fx('fx-a1'), checks: { state: 'pending' as const, sha: head(a1), items: [] }, verdict: null }];
  const r = approvalRefusal(pending, merge(a1));
  assert.equal(r?.code, 'not-mergeable');
  assert.equal(r?.reasons.length, 2);
  // Ask for changes needs a known author and the same head; hold and release are transitions.
  assert.equal(code({ type: 'approval.ask-changes', approvalId: 'fx-a1', repo: 'example/fixture', pr: 7, headSha: head(a1), text: 'x' }), 'pass');
  assert.equal(approvalRefusal([{ ...fx('fx-a1'), authorWorkerId: null }], { type: 'approval.ask-changes', approvalId: 'fx-a1', repo: 'example/fixture', pr: 7, headSha: head(a1), text: 'x' })?.code, 'not-available');
  assert.equal(code({ type: 'approval.ask-changes', approvalId: 'fx-a1', repo: 'example/fixture', pr: 7, headSha: 'b'.repeat(40), text: 'x' }), 'changed');
  assert.equal(code({ type: 'approval.hold', approvalId: 'fx-a1', reason: null }), 'pass');
  assert.equal(code({ type: 'approval.hold', approvalId: 'fx-a3', reason: null }), 'invalid-transition');
  assert.equal(code({ type: 'approval.release', approvalId: 'fx-a3' }), 'pass');
  assert.equal(code({ type: 'approval.release', approvalId: 'fx-a1' }), 'invalid-transition');
});

test('nothing executes: every valid command is refused or not-available, and no event is emitted', async () => {
  const b = createFixtureApprovalsBackend();
  const before = b.approvalsSnapshot();
  let pushed = 0;
  b.subscribeApprovals(() => { pushed++; });
  const a1 = before.approvals.find((a) => a.id === 'fx-a1')!;
  const commands: ApprovalCommand[] = [
    merge(a1),
    { type: 'approval.ask-changes', approvalId: 'fx-a1', repo: 'example/fixture', pr: 7, headSha: head(a1), text: 'Rename the test' },
    { type: 'approval.hold', approvalId: 'fx-a1', reason: 'later' },
    { type: 'approval.release', approvalId: 'fx-a3' },
  ];
  for (const c of commands) {
    const r = await b.approvalCommand(c);
    assert.deepEqual(r, { ok: false, code: 'not-available', message: NOT_WIRED, reasons: [] }, c.type);
  }
  assert.equal(pushed, 0);
  assert.equal(b.approvalsSnapshot(), before);
});

test('handleApprovalsMessage: snapshot, resume, gap, version, invalid input and command results', async () => {
  const b = createFixtureApprovalsBackend();
  const [snap] = await handleApprovalsMessage(b, { type: 'approvals-hello', id: 'h1', approvalsVersion: APPROVALS_VERSION, resume: null });
  assert.equal(snap.type, 'approvals-snapshot');
  const [res] = await handleApprovalsMessage(b, approvalsHello('h2', { epoch: 'fixture-approvals-1', seq: 3 }));
  assert.ok(res.type === 'approvals-resumed' && res.id === 'h2');
  assert.deepEqual(res.events.map((e) => e.seq), [4, 5]);
  const [other] = await handleApprovalsMessage(b, approvalsHello('h3', { epoch: 'another', seq: 3 }));
  assert.equal(other.type, 'approvals-snapshot');
  const [ahead] = await handleApprovalsMessage(b, approvalsHello('h4', { epoch: 'fixture-approvals-1', seq: 99 }));
  assert.equal(ahead.type, 'approvals-snapshot');
  assert.deepEqual(await handleApprovalsMessage(b, { type: 'approvals-hello', id: 'h', approvalsVersion: 2, resume: null }),
    [{ type: 'approvals-error', code: 'unsupported-version', message: 'Server speaks approvals v1, client sent v2.' }]);
  assert.deepEqual(await handleApprovalsMessage(b, { type: 'approval-command', id: 'c', command: { type: 'approval.merge', approvalId: 'fx-a1' } }),
    [{ type: 'approvals-error', code: 'invalid-message', message: 'Not a valid Icathos approvals message.' }]);
  const [result] = await handleApprovalsMessage(b, { type: 'approval-command', id: 'c1', command: { type: 'approval.release', approvalId: 'fx-a1' } });
  assert.deepEqual(result, { type: 'approval-command-result', id: 'c1', result: { ok: false, code: 'invalid-transition', message: 'It is not held.', reasons: [] } });
  // A throwing adapter still answers.
  const broken = new FakeApprovalsBackend({ epoch: 'x', now: () => FIXTURE_NOW });
  broken.approvalCommand = async () => { throw new Error('boom'); };
  const [failed] = await handleApprovalsMessage(broken, { type: 'approval-command', id: 'c2', command: { type: 'approval.release', approvalId: 'a' } });
  assert.deepEqual(failed, { type: 'approval-command-result', id: 'c2', result: { ok: false, code: 'not-available', message: 'The command could not be run.', reasons: [] } });
});

test('a source without approvals says so: inFeed false and an empty list is not "none waiting"', () => {
  const b = new FakeApprovalsBackend({ epoch: 'x', now: () => FIXTURE_NOW, inFeed: false });
  assert.equal(b.approvalsSnapshot().inFeed, false);
  assert.deepEqual(b.approvalsSnapshot().approvals, []);
});

test('no secret-shaped value is in the fixtures or the contract', () => {
  const text = JSON.stringify(FIXTURE_APPROVALS);
  for (const re of [/gh[pousr]_[A-Za-z0-9]{20,}/, /github_pat_/, /token=/i, /password/i, /Bearer /, /sk-[A-Za-z0-9]{20,}/]) {
    assert.equal(re.test(text), false, String(re));
  }
});
