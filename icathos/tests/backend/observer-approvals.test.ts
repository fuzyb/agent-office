// S4-M5, approvals in the feed (icathos/docs/stage4-m5-shape.md, approved in fuzyb/ai-operations-hq#26 7338967549):
// the observer's `qa` list from the floor's QA service, and the live adapter turning the ready ones into Approval
// events. Proves: only the approved fields leave the office (a sentinel in every private field is found nowhere),
// the reads are read-only, only reviews that count are named, the owner-only reasons are the office's own, and the
// approvals stream is true, contiguous and read-only. No office, process, network or file is used.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvidenceView, GhPull, PrAssessment, QaViewState, WorkerInfo } from '../../../src/shared/protocol.js';
import { financialReasons } from '../../../src/shared/financial.js';
import { isGovernance } from '../../../src/shared/merge.js';
import { FILES_SEEN_MAX } from '../../../src/shared/qa.js';
import { Observer, PERSON_REVIEWER, ownerOnlyReasons, projectQaPr, type ObservableFloor, type ObservedExtras } from '../../../src/server/observer.js';
import { approvalIdOf, approvalProblem, trayView } from '../../api/approvals.js';
import { LiveAdapter } from '../../server/live-adapter.js';
import { LiveApprovalsAdapter, RISK_WORDS, approvalFromQa } from '../../server/live-approvals.js';
import { LiveTrackAdapter } from '../../server/live-track.js';

const SECRET = 'SENTINEL-qa-do-not-leak';
const T0 = Date.parse('2026-12-02T15:00:00.000Z');
const HEAD = '1f3e5a7c9b2d4f6e8a0c1b3d5f7e9a2c4b6d8f0e';
const NEXT = '2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c';
const OLD = '9'.repeat(40);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function review(p: Partial<EvidenceView> = {}): EvidenceView {
  return {
    id: `${SECRET}-id`, pr: 7, sha: HEAD, kind: 'worker', verdict: 'approve', summary: `${SECRET} summary`, at: T0,
    reviewerId: `${SECRET}-reviewer-id`, reviewerName: 'Reviewer C', reviewerProvider: 'claude', status: 'counts', ...p,
  } as EvidenceView;
}

/** A ready pull request whose every private field holds the sentinel. */
function assessment(p: Partial<PrAssessment> = {}): PrAssessment {
  return {
    number: 7, title: 'Add the board panel', url: `https://example.invalid/${SECRET}`, author: SECRET, sha: HEAD, base: 'main',
    state: 'ready', reasons: [`${SECRET} reasons`],
    checks: { passed: 3, failed: 0, pending: 0, skipped: 1, missing: [], items: [{ name: SECRET, state: 'pass', url: `https://${SECRET}` }], source: 'commit' },
    draft: false, conflicts: false, fork: false, risk: ['source', 'tests'], authors: [SECRET], authorsKnown: true,
    evidence: [
      review(),
      review({ kind: 'human', by: SECRET, reference: `${SECRET}-qa-director`, reviewerName: undefined, reviewerProvider: undefined, reviewerId: undefined, at: T0 + 1000 }),
      review({ status: 'stale', sha: OLD, reviewerName: SECRET, why: `${SECRET} why` }),
      review({ status: 'not-independent', reviewerName: SECRET, why: `${SECRET} why` }),
      review({ status: 'unverifiable', reviewerName: SECRET, why: `${SECRET} why` }),
      review({ status: 'not-approval', verdict: 'comment', reviewerName: SECRET }),
    ],
    assigned: { workerName: SECRET, at: 1 }, needsHuman: false, reviewsNeeded: 1, updatedAt: '2026-12-02T14:55:00Z', ...p,
  } as PrAssessment;
}

const qaState = (prs: PrAssessment[], floorId = 'a'): QaViewState => ({ floorId, prs, policy: { merge: 'human', autoReview: false, requiredKnown: true }, at: T0 });
const plainExtras: ObservedExtras & Record<string, unknown> = { files: ['src/client/board.ts', `src/client/${SECRET}.ts`], fork: false, mergeable: SECRET, mergeState: SECRET, sha: HEAD, checks: [] };

/** A floor that allows only what the observer may read; anything else throws. `touched` records each read. */
function guardedFloor(id: string, prs: PrAssessment[], opts: { repo?: string | null; extras?: ObservedExtras; touched?: string[] } = {}): ObservableFloor {
  const touched = opts.touched ?? [];
  const trap = (name: string, allowed: Record<string, unknown>) =>
    new Proxy(allowed, {
      get(t, k) {
        if (typeof k === 'string' && !(k in t)) throw new Error(`observer touched ${name}.${k}`);
        if (typeof k === 'string') touched.push(`${name}.${k}`);
        return (t as any)[k];
      },
    });
  const def = opts.repo === null ? { name: `Floor ${id}` } : { name: `Floor ${id}`, repo: opts.repo ?? `example/${id}` };
  return trap('floor', {
    id, def,
    workers: trap('workers', { list: () => [] as WorkerInfo[], icathos: trap('icathos', { lastSaid: () => null, checklist: () => null }) }),
    queue: trap('queue', { state: () => ({ tasks: [], maxWorkers: 1 }) }),
    meetings: trap('meetings', { state: () => ({ current: null, past: [] }) }),
    qa: trap('qa', { state: () => qaState(prs, id) }),
    github: trap('github', { extras: (n: number) => (n > 0 ? opts.extras ?? plainExtras : undefined) }),
  }) as unknown as ObservableFloor;
}

const pull = (n: number, title: string): GhPull => ({ number: n, title, state: 'OPEN', isDraft: false, checks: 'pass', headRefName: 'b', updatedAt: '2026-12-02T14:55:00Z', author: SECRET, url: SECRET, body: SECRET } as unknown as GhPull);
const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** An observer feeding the approvals adapter (and the v1 and track adapters), frame by frame. */
function feed(o: Observer) {
  const approvals = new LiveApprovalsAdapter({ epoch: 'approvals-1', now: () => T0 });
  const live = new LiveAdapter({ now: () => T0, timeZone: 'America/New_York' });
  const track = new LiveTrackAdapter({ epoch: 'track-1', now: () => T0 });
  const results: string[] = [];
  const send = (event: string, data: unknown) => {
    for (const a of [approvals, live, track]) results.push(a.ingest(event, wire(data)));
  };
  send('snapshot', o.snapshot());
  o.subscribe((env) => send('events', [env]));
  return { approvals, live, track, results, send };
}

// ── 1. The whitelist ─────────────────────────────────────────────────────────────

test('only the approved fields leave the office: a sentinel in every private QA, GitHub and review field is found nowhere', () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [assessment()])]);
  o.see('a', { t: 'qa.state', state: qaState([assessment()]) });
  const s = o.snapshot();
  assert.equal(JSON.stringify([s, o.since('e1', 0)]).includes(SECRET), false, 'no sentinel in the snapshot or the log');
  assert.deepEqual(Object.keys(s.qa[0]).sort(), ['changesAsked', 'checks', 'floor', 'number', 'ownerOnly', 'reviews', 'reviewsNeeded', 'risk', 'sha', 'state', 'updatedAt']);
  assert.deepEqual(s.qa[0], {
    floor: 'a', number: 7, sha: HEAD, state: 'ready', reviewsNeeded: 1,
    reviews: [{ reviewer: 'Reviewer C', provider: 'claude', at: T0 }, { reviewer: PERSON_REVIEWER, provider: null, at: T0 + 1000 }],
    changesAsked: false, checks: { passed: 3, failed: 0, pending: 0, missing: 0, exact: true },
    risk: ['source', 'tests'], ownerOnly: [], updatedAt: '2026-12-02T14:55:00Z',
  });
  assert.deepEqual(Object.keys(s.qa[0].checks).sort(), ['exact', 'failed', 'missing', 'passed', 'pending'], 'counts only, never check names or links');
});

// ── 2. Read-only ─────────────────────────────────────────────────────────────────

test('read-only: sync and the tap read only qa.state and github.extras of a floor\'s QA and GitHub; nothing is assigned, attested, reassessed or merged', () => {
  const o = new Observer(500, 'e1');
  const touched: string[] = [];
  o.sync([guardedFloor('a', [assessment()], { touched })]);
  o.see('a', { t: 'qa.state', state: qaState([assessment({ updatedAt: '2026-12-02T14:56:00Z' })]) });
  const qaReads = [...new Set(touched.filter((t) => /^(qa|github)\./.test(t) || t === 'floor.qa' || t === 'floor.github'))].sort();
  assert.deepEqual(qaReads, ['floor.github', 'floor.qa', 'github.extras', 'qa.state']);
  // The source never names a command of the QA service, GitHub or the merge service.
  const src = readFileSync(join(root, 'src/server/observer.ts'), 'utf8');
  for (const call of ['.assign(', '.attest(', '.reassess(', '.offer(', '.submit(', '.requestCorrection(', '.ops', '.merge(', '.approve(']) assert.equal(src.includes(call), false, `observer.ts mentions ${call}`);
});

// ── 3. Only counting reviews ─────────────────────────────────────────────────────

test('only reviews that count at this head are named; a person is never named by the self-asserted `by`; changes asked at this head are flagged', () => {
  const p = projectQaPr('a', assessment(), plainExtras)!;
  assert.deepEqual(p.reviews.map((r) => r.reviewer), ['Reviewer C', PERSON_REVIEWER]);
  const asked = projectQaPr('a', assessment({ state: 'blocked', evidence: [review({ status: 'not-approval', verdict: 'changes' })] }), plainExtras)!;
  assert.deepEqual([asked.changesAsked, asked.reviews], [true, []]);
  const old = projectQaPr('a', assessment({ evidence: [review({ status: 'not-approval', verdict: 'changes', sha: OLD })] }), plainExtras)!;
  assert.equal(old.changesAsked, false, 'changes asked of an earlier head are not this head\'s');
  const counted = projectQaPr('a', assessment({ evidence: [review({ sha: OLD })] }), plainExtras)!;
  assert.deepEqual(counted.reviews, [], 'a review marked as counting but about another commit is not named');
  assert.equal(projectQaPr('a', assessment({ evidence: Array.from({ length: 12 }, (_, i) => review({ at: T0 + i })) }), plainExtras)!.reviews.length, 8, 'at most 8');
  for (const bad of [{ sha: 'abc' }, { sha: HEAD.toUpperCase() }, { number: 0 }, { state: 'merged' as never }, { reviewsNeeded: 0 }, { reviewsNeeded: 9 }]) {
    assert.equal(projectQaPr('a', assessment(bad), plainExtras), null, JSON.stringify(bad));
  }
  assert.deepEqual(projectQaPr('a', assessment({ risk: ['source', 'made-up' as never, 'source'] }), plainExtras)!.risk, ['source'], 'unknown risk values dropped, never guessed');
});

// ── 4. Owner-only reasons ────────────────────────────────────────────────────────

test("owner-only reasons are the office's own (isGovernance, financialReasons), from the file list it holds; the list itself never leaves", () => {
  const plain = assessment({ title: 'Tidy the board' });
  assert.deepEqual(ownerOnlyReasons(plain, { files: ['src/client/board.ts'], fork: false }), []);
  assert.equal(isGovernance('src/server/floor.ts'), true);
  assert.deepEqual(ownerOnlyReasons(plain, { files: ['src/server/floor.ts', 'src/client/a.ts'] }), ['it changes files only the owner merges: src/server/floor.ts']);
  const money = { files: ['src/billing/invoice.ts'] };
  assert.ok(financialReasons({ files: money.files }).length > 0);
  assert.deepEqual(ownerOnlyReasons(plain, money), financialReasons({ files: money.files, title: plain.title }));
  const stripe = assessment({ title: 'Add Stripe checkout to the shop' });
  assert.ok(ownerOnlyReasons(stripe, { files: ['src/client/a.ts'] }).length > 0, 'a money title');
  assert.deepEqual(ownerOnlyReasons(stripe, { files: ['src/client/a.ts'] }), financialReasons({ files: ['src/client/a.ts'], title: stripe.title }));
  assert.deepEqual(ownerOnlyReasons(assessment({ fork: true }), { files: ['src/client/a.ts'] }), ['it comes from a fork: merge it on GitHub']);
  const incomplete = ['its file list is incomplete: merge it on GitHub'];
  assert.deepEqual(ownerOnlyReasons(plain, undefined), incomplete, 'no facts at all');
  assert.deepEqual(ownerOnlyReasons(plain, { files: [] }), incomplete, 'an empty list');
  assert.deepEqual(ownerOnlyReasons(plain, { files: Array.from({ length: FILES_SEEN_MAX }, (_, i) => `src/client/f${i}.ts`) }), incomplete, 'a list cut off');
  assert.ok(ownerOnlyReasons(plain, { files: Array.from({ length: 30 }, () => 'src/server/floor.ts') }).every((r) => r.length <= 300), 'each at most 300 characters');
  // Imported, never copied: no money or governance pattern is written out in the observer.
  const src = readFileSync(join(root, 'src/server/observer.ts'), 'utf8');
  assert.match(src, /import \{ financialReasons \} from '\.\.\/shared\/financial\.js';/);
  assert.match(src, /import \{ isGovernance \} from '\.\.\/shared\/merge\.js';/);
  assert.equal(/stripe|paypal|invoices?\b|AGENTS\.md|CODEOWNERS/i.test(src), false, 'no pattern copied into observer.ts');
});

// ── 5. Change detection ──────────────────────────────────────────────────────────

test('change detection: an unchanged list is no event, private changes are no event, a new head, state or review is one', () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [assessment()])]);
  const seq = o.snapshot().seq;
  o.see('a', { t: 'qa.state', state: qaState([assessment()]) });
  o.see('a', { t: 'qa.state', state: qaState([assessment({ reasons: ['other words'], assigned: undefined, authors: ['x'], url: 'y' })]) });
  assert.equal(o.snapshot().seq, seq, 'reasons, assignment, authors and URL are not observed, so they are no change');
  o.see('a', { t: 'qa.state', state: qaState([assessment({ state: 'needs-review', evidence: [] })]) });
  o.see('a', { t: 'qa.state', state: qaState([assessment({ sha: NEXT, state: 'awaiting', evidence: [] })]) });
  o.see('a', { t: 'qa.state', state: qaState([assessment({ sha: NEXT, evidence: [review({ sha: NEXT })] })]) });
  assert.deepEqual(o.since('e1', seq)!.map((e) => e.event.t), ['qa', 'qa', 'qa']);
  o.see('a', { t: 'qa.state', state: qaState([]) });
  assert.deepEqual(o.snapshot().qa, [], 'no open pull requests: none');
  // A floor that goes away takes its QA list with it, said as an empty list for that floor.
  o.sync([guardedFloor('a', [assessment()]), guardedFloor('b', [])]);
  const before = o.snapshot().seq;
  o.sync([guardedFloor('b', [])]);
  assert.deepEqual(o.snapshot().qa, []);
  assert.ok(o.since('e1', before)!.some((e) => e.event.t === 'qa' && e.event.floor === 'a' && e.event.prs.length === 0));
});

// ── 6. Live approvals ────────────────────────────────────────────────────────────

test('live: a ready pull request is an Approval card with every field as the doc says, and a true record', () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [assessment()])]);
  o.see('a', { t: 'gh.pulls', state: { items: [pull(7, 'Add the board panel')] } } as never);
  const { approvals, results } = feed(o);
  const s = approvals.approvalsSnapshot();
  assert.equal(s.inFeed, true);
  assert.equal(s.origin.kind, 'live');
  assert.deepEqual(s.approvals, [{
    id: approvalIdOf('example/a', 7), kind: 'pr', repo: 'example/a', pr: 7, headSha: HEAD, title: 'Add the board panel', summary: null,
    verdict: { state: 'approve', reviews: [{ reviewer: 'Reviewer C', provider: 'claude', at: new Date(T0).toISOString() }, { reviewer: PERSON_REVIEWER, provider: null, at: new Date(T0 + 1000).toISOString() }] },
    checks: 'passing', risk: [RISK_WORDS.source, RISK_WORDS.tests], ownerOnly: [], mergeOrder: null, heldBy: null, media: [], source: 'office', updatedAt: '2026-12-02T14:55:00Z',
  }]);
  assert.ok(s.approvals.every((a) => approvalProblem(a) === null));
  assert.equal(JSON.stringify(s).includes(SECRET), false);
  assert.ok(results.every((r) => r === 'ok'), results.join());
});

test('live: leaving ready, closing, a new head, the floor going, or no repository each take the card away; it comes back only when ready again', () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [assessment()]), guardedFloor('n', [assessment({ number: 9 })], { repo: null })]);
  const { approvals, results } = feed(o);
  const ids = () => approvals.approvalsSnapshot().approvals.map((a) => `${a.id}@${(a.headSha ?? '').slice(0, 4)}`);
  assert.deepEqual(ids(), [`${approvalIdOf('example/a', 7)}@1f3e`], 'the floor without a repository gives no card');
  o.see('a', { t: 'qa.state', state: qaState([assessment({ state: 'needs-review', evidence: [] })]) });
  assert.deepEqual(ids(), [], 'left ready');
  o.see('a', { t: 'qa.state', state: qaState([assessment()]) });
  assert.equal(ids().length, 1);
  o.see('a', { t: 'qa.state', state: qaState([]) });
  assert.deepEqual(ids(), [], 'closed');
  o.see('a', { t: 'qa.state', state: qaState([assessment()]) });
  o.see('a', { t: 'qa.state', state: qaState([assessment({ sha: NEXT, state: 'awaiting', evidence: [] })]) });
  assert.deepEqual(ids(), [], 'a new head is a new assessment');
  o.see('a', { t: 'qa.state', state: qaState([assessment({ sha: NEXT, evidence: [review({ sha: NEXT })] })]) });
  assert.deepEqual(ids(), [`${approvalIdOf('example/a', 7)}@2a4c`], 'a new card once ready again, at the new head');
  // Ready, but its checks weren't counted on the exact commit (or one is missing): not a card.
  o.see('a', { t: 'qa.state', state: qaState([assessment({ sha: NEXT, evidence: [review({ sha: NEXT })], checks: { passed: 3, failed: 0, pending: 0, skipped: 0, missing: [], items: [], source: 'list' } })]) });
  assert.deepEqual(ids(), []);
  o.see('a', { t: 'qa.state', state: qaState([assessment()]) });
  o.sync([guardedFloor('n', [], { repo: null })]);
  assert.deepEqual(ids(), [], 'the floor went away');
  assert.ok(results.every((r) => r === 'ok'), results.join());
  const seqs = approvals.approvalsEventsSince(approvals.approvalsSnapshot().epoch, 0)!.map((e) => e.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'contiguous');
});

test('live: an office restart is reconciled under the same epoch; an older observer without the QA list is "not in the feed", and coming in starts a new epoch', () => {
  const a = new Observer(500, 'obs-a');
  a.sync([guardedFloor('a', [assessment(), assessment({ number: 8, state: 'failed' })])]);
  const { approvals } = feed(a);
  const epoch = approvals.approvalsSnapshot().epoch;
  const seq = approvals.approvalsSnapshot().seq;
  const b = new Observer(500, 'obs-b');
  b.sync([guardedFloor('a', [assessment(), assessment({ number: 8 })])]);
  assert.equal(approvals.ingest('snapshot', wire(b.snapshot())), 'ok');
  assert.equal(approvals.approvalsSnapshot().epoch, epoch, 'the same epoch');
  assert.deepEqual(approvals.approvalsSnapshot().approvals.map((x) => x.pr), [7, 8]);
  assert.deepEqual(approvals.approvalsEventsSince(epoch, seq)!.map((e) => e.event.type), ['approval.upsert'], 'only the difference');
  // An older observer (no `qa` in its snapshot): not in the feed, never "no approvals".
  const old = new LiveApprovalsAdapter({ epoch: 'x', now: () => T0 });
  let resets = 0;
  old.subscribeApprovals(() => {}, () => resets++);
  const legacy = { ...wire(b.snapshot()) } as Record<string, unknown>;
  delete legacy.qa;
  assert.equal(old.ingest('snapshot', legacy), 'ok');
  assert.deepEqual(trayView(old.approvalsSnapshot()), { kind: 'not-in-feed' });
  assert.equal(old.ingest('snapshot', wire(b.snapshot())), 'ok');
  assert.equal(old.approvalsSnapshot().inFeed, true);
  assert.notEqual(old.approvalsSnapshot().epoch, 'x', 'a new epoch');
  assert.equal(resets, 1, 'the transport is told to send a fresh snapshot');
  assert.equal(old.approvalsSnapshot().approvals.length, 2);
  // Junk is refused whole.
  assert.equal(old.ingest('snapshot', { ...wire(b.snapshot()), qa: [{ floor: 'a', number: 7 }] }), 'invalid');
  const e = { epoch: 'obs-b', seq: b.snapshot().seq + 1, event: { t: 'qa', floor: 'a', prs: [{ ...wire(b.snapshot()).qa[0], floor: 'other' }] } };
  assert.equal(old.ingest('events', [e]), 'invalid', "another floor's entry");
  const far = { epoch: 'obs-b', seq: b.snapshot().seq + 1, event: { t: 'qa', floor: 'a', prs: [{ ...wire(b.snapshot()).qa[0], reviews: [{ reviewer: 'R', provider: null, at: 9e15 }] }] } };
  assert.equal(old.ingest('events', [far]), 'invalid', 'a review time past the latest date is refused, never thrown');
});

test('live: read-only: a command is checked against the cards and answered not-available; nothing changes', async () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [assessment()])]);
  const { approvals } = feed(o);
  const before = approvals.approvalsSnapshot();
  const merge = { type: 'approval.merge', repo: 'example/a', pr: 7, headSha: HEAD, method: 'squash', confirm: '7', ownerOnlyConfirm: null };
  assert.deepEqual(await approvals.approvalCommand({ type: 'nope' }), { ok: false, code: 'invalid', message: 'Not a valid approval command.' });
  assert.equal(((await approvals.approvalCommand({ ...merge, headSha: NEXT })) as { code: string }).code, 'head-moved');
  for (const c of [merge, { type: 'approval.hold', approvalId: approvalIdOf('example/a', 7) }, { type: 'approval.ask-changes', approvalId: approvalIdOf('example/a', 7), text: 'Rename it.' }]) {
    const r = await approvals.approvalCommand(c);
    assert.equal(r.ok === false && r.code, 'not-available', c.type);
  }
  assert.equal(approvals.approvalsSnapshot(), before, 'answering changed nothing');
  const src = readFileSync(join(root, 'icathos/server/live-approvals.ts'), 'utf8');
  for (const banned of ['node:', 'child_process', 'fetch(', 'spawn(', 'gh pr', 'writeFile']) assert.equal(src.includes(banned), false, `live-approvals.ts mentions ${banned}`);
});

test('a card is only ever a true record: not ready, no repository, unexact or failing checks, or no review gives none', () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [assessment()])]);
  const q = wire(o.snapshot()).qa[0];
  assert.ok(approvalFromQa(q, 'example/a', 'T'));
  assert.equal(approvalFromQa({ ...q, state: 'needs-review' }, 'example/a', 'T'), null);
  assert.equal(approvalFromQa(q, null, 'T'), null);
  assert.equal(approvalFromQa(q, '../x', 'T'), null, 'not a repository');
  assert.equal(approvalFromQa({ ...q, checks: { ...q.checks, exact: false } }, 'example/a', 'T'), null);
  assert.equal(approvalFromQa({ ...q, checks: { ...q.checks, missing: 1 } }, 'example/a', 'T'), null);
  assert.equal(approvalFromQa({ ...q, reviews: [] }, 'example/a', 'T'), null);
  assert.equal(approvalFromQa({ ...q, updatedAt: 'yesterday' }, 'example/a', 'T'), null, 'refused by approvalProblem, never repaired');
  assert.equal(approvalFromQa(q, 'example/a', undefined)!.title, 'Pull request 7', 'no title seen yet: a neutral one');
});

// ── 7. v1 and track unchanged ────────────────────────────────────────────────────

test('v1 and track: qa events are read and skipped (their seq stays in step); an older observer without qa still works', () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [])]);
  const { live, track, results } = feed(o);
  const v1 = live.snapshot().seq;
  const t = track.trackSnapshot().seq;
  o.see('a', { t: 'qa.state', state: qaState([assessment()]) });
  o.see('a', { t: 'qa.state', state: qaState([assessment({ state: 'needs-review', evidence: [] })]) });
  assert.ok(results.every((r) => r === 'ok'), results.join());
  assert.deepEqual([live.snapshot().seq, track.trackSnapshot().seq], [v1, t], 'no v1 or track event from the QA list');
  assert.equal(live.observerResume(), `e1:${o.snapshot().seq}`);
  assert.equal(track.observerResume(), `e1:${o.snapshot().seq}`);
  const legacy = { ...wire(o.snapshot()) } as Record<string, unknown>;
  delete legacy.qa;
  assert.equal(new LiveAdapter({ now: () => T0, timeZone: 'America/New_York' }).ingest('snapshot', legacy), 'ok');
});
