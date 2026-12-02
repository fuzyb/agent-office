// S4-M3: the owner's own merge from the Icathos desktop app (server/merge/owner.ts), built to
// icathos/docs/stage4-m3-design.md. Entirely against a mocked GitHub: nothing here can reach GitHub, run `gh`,
// merge a real pull request or change a repository. QA is the real QaService over a fake GitHub.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { OwnerState } from '../src/server/accounts.js';
import type { PullExtra, ShaChecks } from '../src/server/gh-checks.js';
import { MergeOps, type FreshPull } from '../src/server/gh-merge.js';
import { ownerGate, OWNER_ONLY_CONFIRM } from '../src/server/http/routes/icathos-owner.js';
import { OWNER_BASES, OwnerMergeService, type OwnerMergeRequest } from '../src/server/merge/owner.js';
import { MergeService } from '../src/server/merge/service.js';
import { FloorMergeStore, MergePolicyStore } from '../src/server/merge/store.js';
import { QaService, type QaFloor, type QaGitHub } from '../src/server/qa/service.js';
import { TaskQueue, type QueueEvents, type QueueWorkers } from '../src/server/queue.js';
import type { AuditEntry } from '../src/shared/protocol/merge.js';
import type { GhCheck, GhPull, WorkerInfo } from '../src/shared/protocol.js';

const root = mkdtempSync(path.join(tmpdir(), 'ao-owner-merge-'));
test.after(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows keeps a folder while a process that was in it is still going.
  }
});
let seq = 0;
const tmp = (name: string) => {
  const dir = path.join(root, `${name}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const SHA1 = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const BASE_TIP = 'e'.repeat(40);
const TREE = '1'.repeat(40);
const OWNER = 'acct-sky';
const pass = (name = 'test'): GhCheck => ({ name, state: 'pass', url: `https://ci.example/${name}` });

// --- A floor with real QA, a mocked GitHub, and the owner's merge ----------------------------------------------------------------

class FakeGh implements QaGitHub {
  pulls = { items: [] as GhPull[] };
  extra = new Map<number, PullExtra>();
  required: string[] | null = ['test'];
  bySha = new Map<string, ShaChecks>();
  hook?: (name: string) => void;
  extras(n: number) {
    return this.extra.get(n);
  }
  async requiredChecks(_base: string, fresh?: boolean) {
    if (fresh) this.hook?.('requiredChecks');
    return this.required;
  }
  async shaChecks(sha: string) {
    return this.bySha.get(sha) ?? { sha, checks: [pass()], exact: true, at: Date.now() };
  }
  async pullHead(n: number) {
    return this.pulls.items.find((p) => p.number === n)?.headRefOid ?? '';
  }
  open(n: number, o: { sha?: string; files?: string[]; title?: string } = {}) {
    const sha = o.sha ?? SHA1;
    const p = { number: n, title: o.title ?? `PR ${n}`, state: 'OPEN', isDraft: false, url: `https://github.com/o/r/pull/${n}`, author: 'the-shared-bot', labels: [], reviewDecision: '', headRefName: `feature-${n}`, headRefOid: sha, baseRefName: 'main', createdAt: '', updatedAt: '', additions: 3, deletions: 1, checks: 'pass', body: '', closes: [] } as unknown as GhPull;
    this.pulls.items = [...this.pulls.items.filter((x) => x.number !== n), p];
    this.extra.set(n, { sha, mergeable: 'MERGEABLE', mergeState: 'CLEAN', files: o.files ?? ['docs/guide.md'], fork: false, checks: [pass()] });
  }
}

class FakeOps {
  pulls = new Map<number, FreshPull>();
  canMergeResult = true;
  merges: [number, string, string][] = [];
  mergeError?: string;
  diffs = new Map<string, string>();
  diffFor?: (sha: string) => string;
  diffError?: string;
  enforced: boolean | 'throw' = true;
  cmp = { status: 'ahead', aheadBy: 1, behindBy: 0, baseSha: BASE_TIP };
  trees = new Map<string, string>();
  treeError?: string;
  pullError?: string;
  calls: string[] = [];
  hook?: (name: string) => void;
  /** Runs inside merge(), before it answers: the structural test asserts the last look happened in the same tick. */
  onMerge?: () => void;
  async pull(n: number) {
    this.calls.push('pull');
    if (this.pullError) throw new Error(this.pullError);
    this.hook?.('pull');
    return { ...this.pulls.get(n)! };
  }
  async diff(_base: string, sha: string) {
    this.calls.push('diff');
    if (this.diffError) throw new Error(this.diffError);
    this.hook?.('diff');
    return this.diffs.get(sha) ?? this.diffFor?.(sha) ?? '';
  }
  async canMerge() {
    this.calls.push('canMerge');
    this.hook?.('canMerge');
    return this.canMergeResult;
  }
  async adminsEnforced() {
    this.calls.push('adminsEnforced');
    if (this.enforced === 'throw') throw new Error('protection unreadable');
    this.hook?.('adminsEnforced');
    return this.enforced;
  }
  async compare() {
    this.calls.push('compare');
    this.hook?.('compare');
    return { ...this.cmp };
  }
  async treeOf(sha: string) {
    this.calls.push('treeOf');
    if (this.treeError) throw new Error(this.treeError);
    return this.trees.get(sha) ?? TREE;
  }
  async merge(n: number, sha: string, method: string) {
    this.calls.push('merge');
    this.merges.push([n, sha, method]);
    this.onMerge?.();
    if (this.mergeError) throw new Error(this.mergeError);
    this.pulls.set(n, { ...this.pulls.get(n)!, state: 'MERGED', mergeCommit: MERGE_COMMIT });
  }
  fresh(n: number, o: Partial<FreshPull> = {}) {
    this.pulls.set(n, { state: 'OPEN', draft: false, head: SHA1, base: 'main', mergeable: 'MERGEABLE', mergeState: 'CLEAN', fork: false, repo: 'o/r', ...o });
  }
}

let wn = 0;
function worker(over: Partial<WorkerInfo> & { name: string }): WorkerInfo {
  return { id: `w${String(++wn).padStart(11, '0')}`, kind: 'agent', provider: 'claude', role: 'qa-engineer', color: '#fff', status: 'idle', acked: true, createdBy: 't', createdAt: 1000, deskId: `desk-${wn}`, cols: 80, rows: 24, viewers: [], viewerIds: [], ...over };
}

interface Rig {
  gh: FakeGh;
  ops: FakeOps;
  qa: QaService;
  merge: MergeService;
  policy: MergePolicyStore;
  owner: OwnerMergeService;
  gate: { open: boolean };
  /** What `recheck` reads: the terminal's owner designation and whether the request is the desktop app's. */
  who: { owner: OwnerState; desktop: boolean };
  dir: string;
  toasts: string[];
  author: WorkerInfo;
  reviewers: WorkerInfo[];
  recheck: () => ReturnType<typeof ownerGate>;
  audit(): AuditEntry[];
  owned(): AuditEntry[];
}

function rig(t: { after(fn: () => void): void }): Rig {
  const dir = tmp('floor');
  const officeDir = tmp('office');
  const author = worker({ name: 'Author', role: 'developer', worktree: { path: 'wt', branch: 'feature-7', base: 'main' } });
  const reviewers = [worker({ name: 'Quinn' }), worker({ name: 'Rae', provider: 'codex' })];
  const workers = [author, ...reviewers];
  const events: QueueEvents = { update() {}, toast() {}, claimIssue: async () => undefined, refreshGitHub() {}, hiringPaused: () => undefined, emptied() {} };
  const qworkers: QueueWorkers = { defaultProvider: 'claude', list: () => workers, deskOccupied: () => false, spawn: () => 'the test does not hire', kill: async () => ({}) };
  const queue = new TaskQueue(dir, qworkers, false, events);
  t.after(() => queue.shutdown());
  const gh = new FakeGh();
  const ops = new FakeOps();
  const floor = { id: 'f1', dir, def: { name: 'Floor' }, workers: { list: () => workers, get: (id: string) => workers.find((w) => w.id === id), ownerOf: () => undefined, prompt: () => undefined }, queue, github: gh } as unknown as QaFloor;
  const qa = new QaService(dir, floor, () => ({ floors: () => [floor], planLimits: () => ({ windows: [], at: 0 }) }), gh, { emit() {}, toast() {} });
  const policy = new MergePolicyStore(officeDir);
  const gate = { open: false };
  const toasts: string[] = [];
  const merge = new MergeService(dir, { floorId: 'f1', repo: () => 'o/r', gate: () => gate.open, policy, qa, pulls: () => gh.pulls.items, extras: (n) => gh.extras(n), ops: ops as never, checks: gh, emit() {}, toast: (x) => toasts.push(x) });
  qa.autopilot = { on: () => merge.on(), allows: (n, sha) => merge.allows(n, sha), note: (kind, n, sha, reasons) => merge.record(kind, n, sha, reasons) };
  ops.diffFor = (sha) => {
    const p = gh.pulls.items.find((x) => x.headRefOid === sha);
    return (gh.extra.get(p?.number ?? -1)?.files ?? []).map((f) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-a\n+b\n`).join('');
  };
  const who = { owner: { kind: 'named', id: OWNER } as OwnerState, desktop: true };
  // The route's own rule, exactly as the route builds it (http/routes/icathos.ts runOwnerMerge), over state a test can change.
  const recheck = () => ownerGate('approval.merge', who.owner, OWNER, who.desktop);
  // QA's reassess is awaited too: a test can change the world while it runs.
  const qaWithHook = { reassess: async (n: number) => { ops.calls.push('reassess'); const a = await qa.reassess(n); ops.hook?.('reassess'); return a; } };
  const owner = new OwnerMergeService({ floorId: 'f1', repo: () => 'o/r', store: merge.store, policy, qa: qaWithHook, pulls: () => gh.pulls.items, ops: ops as never, checks: gh, toast: (x) => toasts.push(x), push: () => merge.push() });
  const audit = () => merge.store.recent(1000);
  return { gh, ops, qa, merge, policy, owner, gate, who, dir, toasts, author, reviewers, recheck, audit, owned: () => audit().filter((e) => e.kind.startsWith('owner-') || e.kind.startsWith('tree-')) };
}

/** PR `n` that QA calls ready, reviewed by `workers` reviewing workers (through the office's own assignment and tool call). */
async function ready(r: Rig, o: { n?: number; sha?: string; files?: string[]; title?: string; workers?: number; person?: { by: string; reference?: string } } = {}) {
  const n = o.n ?? 7;
  const sha = o.sha ?? SHA1;
  r.gh.open(n, { sha, files: o.files, title: o.title });
  r.ops.fresh(n, { head: sha });
  await r.qa.onPulls(r.gh.pulls.items);
  for (const w of r.reviewers.slice(0, o.workers ?? 1)) {
    const given = r.qa.assign(n, sha, w.id, 'Sky');
    assert.equal(given.ok, true, `the review is given: ${given.message}`);
    assert.equal((await r.qa.submit(w.id, n, sha, 'approve', 'read the diff at that commit; fine')).ok, true);
  }
  if (o.person) r.qa.attest(n, sha, 'approve', o.person.reference, 'looked at it', o.person.by);
  await r.qa.onPulls(r.gh.pulls.items);
  assert.equal(r.qa.state().prs.find((p) => p.number === n)?.state, 'ready', 'QA calls it ready');
}

const ask = (r: Rig, over: Partial<OwnerMergeRequest> = {}): OwnerMergeRequest => ({
  repo: 'o/r', pr: 7, headSha: SHA1, confirm: '7', ownerOnlyConfirm: null, by: { id: OWNER, name: 'Sky' }, source: 'icathos-desktop', recheck: r.recheck, ...over,
});
const diffOf = (...files: string[]) => files.map((f) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-a\n+b\n`).join('');
const refusals = (r: Rig) => r.audit().filter((e) => e.kind === 'owner-refused');

// --- The whole flow ----------------------------------------------------------------------------------------------------------------

test('the whole flow: checks, merge exactly once at the head (squash), verify the tree, record every step, with no operator gate or policy', async (t) => {
  const r = rig(t);
  await ready(r);
  assert.equal(r.gate.open, false, 'the operator gate is closed');
  assert.equal(r.policy.repos.size, 0, 'no repository policy');
  const res = await r.owner.merge(ask(r));
  assert.deepEqual(res, { ok: true, mergeCommit: MERGE_COMMIT, tree: 'verified', message: `Merged PR 7 at ${SHA1.slice(0, 7)}; the merged tree is exactly the head you approved.` });
  assert.deepEqual(r.ops.merges, [[7, SHA1, 'squash']]);
  assert.deepEqual(r.owned().map((e) => e.kind), ['owner-approve-click', 'owner-merging', 'owner-merged', 'tree-verified']);
  for (const e of r.owned()) assert.deepEqual([e.by, e.byId, e.pr, e.sha, e.repo], ['Sky', OWNER, 7, SHA1, 'o/r'], e.kind);
  const merging = r.owned().find((e) => e.kind === 'owner-merging')!;
  assert.deepEqual([merging.base, merging.baseSha, merging.requiredChecks], ['main', BASE_TIP, ['test']]);
  assert.deepEqual(merging.reviews?.map((v) => [v.reviewer, v.kind]), [['Quinn', 'worker']]);
  assert.equal(r.owned()[0].source, 'icathos-desktop');
  assert.equal(r.owned().find((e) => e.kind === 'owner-merged')?.mergeCommit, MERGE_COMMIT);
  assert.ok(r.merge.store.merged.has(`7@${SHA1}`));
  assert.equal(r.merge.store.inFlight.size, 0, 'the claim is released');
  // The order of the reads, as the design lists them.
  assert.deepEqual(r.ops.calls, ['pull', 'diff', 'canMerge', 'adminsEnforced', 'compare', 'reassess', 'merge', 'pull', 'treeOf', 'treeOf']);
  // It changed no policy, gate or approval.
  assert.deepEqual([r.policy.repos.size, r.policy.stopped, r.merge.store.approvals.size, r.gate.open], [0, undefined, 0, false]);
  assert.deepEqual(OWNER_BASES, ['main'], 'M3-a: main only');
});

test("MergeOps's exact gh arguments: the merge, and the three reads; nothing else, and no bypass", async () => {
  const runs: string[][] = [];
  let answer = '';
  const ops = new MergeOps(async (args) => (runs.push(args), answer), '/repo');
  await ops.merge(7, SHA1, 'squash');
  assert.deepEqual(runs.pop(), ['pr', 'merge', '7', '--squash', '--match-head-commit', SHA1]);
  answer = JSON.stringify({ status: 'ahead', ahead_by: 2, behind_by: 0, base: BASE_TIP });
  assert.deepEqual(await ops.compare('main', SHA1), { status: 'ahead', aheadBy: 2, behindBy: 0, baseSha: BASE_TIP });
  assert.deepEqual(runs.pop(), ['api', `repos/{owner}/{repo}/compare/main...${SHA1}`, '--jq', '{status: .status, ahead_by: .ahead_by, behind_by: .behind_by, base: .base_commit.sha}']);
  for (const bad of [{ ahead_by: 1 }, { ahead_by: -1, behind_by: 0, base: BASE_TIP }, { ahead_by: 1, behind_by: 0, base: 'nope' }]) {
    answer = JSON.stringify(bad);
    await assert.rejects(ops.compare('main', SHA1), JSON.stringify(bad));
  }
  await assert.rejects(ops.compare('main; rm', SHA1));
  await assert.rejects(ops.compare('main', 'not-a-sha'));
  answer = `${TREE}\n`;
  assert.equal(await ops.treeOf(SHA1), TREE);
  assert.deepEqual(runs.pop(), ['api', `repos/{owner}/{repo}/git/commits/${SHA1}`, '--jq', '.tree.sha']);
  answer = 'nope';
  await assert.rejects(ops.treeOf(SHA1));
  answer = 'true\n';
  assert.equal(await ops.adminsEnforced('main'), true);
  assert.deepEqual(runs.pop(), ['api', 'repos/{owner}/{repo}/branches/main/protection/enforce_admins', '--jq', '.enabled']);
  for (const a of ['false', '', 'TRUE', 'null']) {
    answer = a;
    assert.equal(await ops.adminsEnforced('main'), false, a);
  }
  assert.equal(await new MergeOps(async () => { throw new Error('403'); }, '/r').adminsEnforced('main'), false, 'unreadable is false');
  assert.equal(await ops.adminsEnforced('ma in'), false);
  for (const args of runs) assert.ok(!args.some((a) => /--admin|--auto|--delete-branch|--force|--method|-X/.test(a)), args.join(' '));
});

// --- Every refusal, one each: one owner-refused line with its code, and no merge call ---------------------------------------------

const REFUSALS: [string, string, (r: Rig) => Promise<Partial<OwnerMergeRequest> | void> | Partial<OwnerMergeRequest> | void][] = [
  ['the emergency stop is on', 'stopped', (r) => void r.policy.stop('Sky', 'checking something')],
  ['no owner is named any more', 'not-owner', (r) => void (r.who.owner = { kind: 'none' })],
  ['not from the desktop app', 'desktop-only', (r) => void (r.who.desktop = false)],
  ['another repository', 'unknown-approval', () => ({ repo: 'o/other' })],
  ['a leading hash sign', 'confirm-mismatch', () => ({ confirm: '#7' })],
  ['another number', 'confirm-mismatch', () => ({ confirm: '8' })],
  ['already merged', 'already-merged', (r) => void r.merge.store.add({ at: 1, repo: 'o/r', kind: 'merged', by: 'office', pr: 7, sha: SHA1 })],
  ['another merge is running on the floor', 'busy', (r) => void r.merge.store.inFlight.add(`9@${SHA2}`)],
  ['the head moved', 'head-moved', (r) => void r.ops.fresh(7, { head: SHA2 })],
  ['a draft', 'not-open', (r) => void r.ops.fresh(7, { draft: true })],
  ['closed', 'not-open', (r) => void r.ops.fresh(7, { state: 'CLOSED' })],
  ['a fork', 'fork', (r) => void r.ops.fresh(7, { fork: true })],
  ['a base that is not main', 'base', (r) => void r.ops.fresh(7, { base: 'develop' })],
  ['an unreadable diff', 'diff-unreadable', (r) => void (r.ops.diffError = 'boom')],
  ['100 files (cut off)', 'files-unseen', (r) => void r.ops.diffs.set(SHA1, diffOf(...Array.from({ length: 100 }, (_, i) => `docs/f${i}.md`)))],
  ['an empty diff', 'files-unseen', (r) => void r.ops.diffs.set(SHA1, '')],
  ['a GOVERNANCE path without the line', 'owner-only-confirm', (r) => void r.ops.diffs.set(SHA1, diffOf('docs/guide.md', 'src/server/merge/service.ts'))],
  ['a billing path without the line', 'owner-only-confirm', (r) => void r.ops.diffs.set(SHA1, diffOf('src/billing/invoice.ts'))],
  ['the line one character off', 'owner-only-confirm', (r) => (r.ops.diffs.set(SHA1, diffOf('AGENTS.md')), { ownerOnlyConfirm: OWNER_ONLY_CONFIRM.slice(0, -1) })],
  ['the login may not merge', 'no-permission', (r) => void (r.ops.canMergeResult = false)],
  ['no readable required checks', 'no-required-checks', (r) => void (r.gh.required = null)],
  ['no required checks at all', 'no-required-checks', (r) => void (r.gh.required = [])],
  ['protection not enforced for administrators (M3-e)', 'not-enforced', (r) => void (r.ops.enforced = false)],
  ['admin enforcement unreadable', 'not-enforced', (r) => void (r.ops.enforced = 'throw')],
  ['GitHub says BEHIND', 'behind', (r) => void r.ops.fresh(7, { mergeState: 'BEHIND' })],
  ['GitHub says DIRTY', 'not-mergeable', (r) => void r.ops.fresh(7, { mergeState: 'DIRTY', mergeable: 'CONFLICTING' })],
  ['GitHub says UNKNOWN', 'not-mergeable', (r) => void r.ops.fresh(7, { mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' })],
  ['behind by one (the tree pre-check)', 'behind', (r) => void (r.ops.cmp.behindBy = 1)],
  ['nothing ahead', 'refused', (r) => void (r.ops.cmp.aheadBy = 0)],
  ['QA no longer ready (a check failed at this commit)', 'not-ready', (r) => void r.gh.bySha.set(SHA1, { sha: SHA1, checks: [{ name: 'test', state: 'fail', url: 'https://ci.example/test' }], exact: true, at: Date.now() })],
];

test('every refusal in the design, one each: its code, one owner-refused line, and no merge call', async (t) => {
  for (const [why, code, set] of REFUSALS) {
    const r = rig(t);
    await ready(r);
    const over = (await set(r)) ?? {};
    const res = await r.owner.merge(ask(r, over));
    assert.equal(res.ok, false, why);
    assert.equal(!res.ok && res.code, code, `${why}: ${!res.ok && res.message}`);
    assert.deepEqual(r.ops.merges, [], `${why}: no merge`);
    assert.deepEqual(refusals(r).map((e) => e.code), [code], `${why}: one refusal line`);
    assert.equal(r.merge.store.inFlight.has(`7@${SHA1}`), false, `${why}: no claim left`);
    if (!res.ok) assert.match(res.message, /Nothing was merged|Merge it on GitHub|merge it on GitHub|Try again|ask for changes/, why);
    // The fresh read's refusals come right after it: nothing else is asked of GitHub.
    if (['head-moved', 'not-open', 'fork', 'base'].includes(code)) assert.deepEqual(r.ops.calls, ['pull'], `${why}: refused at the fresh read`);
  }
});

test('owner-only: the line is needed for GOVERNANCE or billing, judged from the head-pinned diff and not the card; with the exact line it merges', async (t) => {
  const r = rig(t);
  await ready(r);
  r.ops.diffs.set(SHA1, diffOf('docs/guide.md', 'src/server/merge/service.ts'));
  const no = await r.owner.merge(ask(r));
  assert.equal(!no.ok && no.code, 'owner-only-confirm');
  assert.match(refusals(r)[0].reasons!.join(' '), /rules or the safeguards \(src\/server\/merge\/service\.ts\)/);
  const yes = await r.owner.merge(ask(r, { ownerOnlyConfirm: `  ${OWNER_ONLY_CONFIRM} ` }));
  assert.equal(yes.ok, true, 'the exact line, after trimming spaces');
  const title = rig(t);
  await ready(title, { title: 'Add Stripe checkout' });
  assert.equal((await title.owner.merge(ask(title))).ok, false, "the PR's own title counts too");
});

test("M3-c (a): workers' reviews only. A person's recorded review never counts, under any name or reference", async (t) => {
  for (const person of [{ by: 'Sky' }, { by: 'Reviewer' }, { by: 'QA Director', reference: 'qa:review-42' }]) {
    const r = rig(t);
    await ready(r, { workers: 0, person });
    const res = await r.owner.merge(ask(r));
    assert.equal(!res.ok && res.code, 'no-review', person.by);
    assert.match(!res.ok ? res.message : '', /A person's recorded review doesn't count/);
    assert.deepEqual(r.ops.merges, []);
  }
});

test('a sensitive change needs two different reviewing workers; a person plus one worker is not enough', async (t) => {
  const one = rig(t);
  await ready(one, { files: ['package.json'], workers: 1, person: { by: 'Sky' } });
  assert.equal((await one.owner.merge(ask(one))).ok === false && refusals(one)[0].code, 'strict-reviews');
  // QA itself asks for one review here; a second reviewing worker's verdict, recorded as the office records one, makes two.
  const two = rig(t);
  await ready(two, { files: ['package.json'], workers: 1, person: { by: 'Sky' } });
  const rae = two.reviewers[1];
  two.qa.store.evidence.push({ id: 'e-rae', pr: 7, sha: SHA1, kind: 'worker', verdict: 'approve', summary: 'lockfile only', at: Date.now(), reviewerId: rae.id, reviewerName: rae.name, reviewerProvider: rae.provider });
  await two.qa.onPulls(two.gh.pulls.items);
  assert.equal((await two.owner.merge(ask(two))).ok, true);
  assert.equal(two.owned().find((e) => e.kind === 'owner-merging')?.reviews?.length, 2);
});

test("reviews that don't count: one about the previous commit, and one by the worker that wrote it", async (t) => {
  const stale = rig(t);
  await ready(stale);
  stale.gh.open(7, { sha: SHA2 });
  stale.ops.fresh(7, { head: SHA2 });
  await stale.qa.onPulls(stale.gh.pulls.items);
  const s = await stale.owner.merge(ask(stale, { headSha: SHA2 }));
  assert.equal(!s.ok && s.code, 'not-ready', 'the review was of SHA1');
  const own = rig(t);
  own.gh.open(7);
  own.ops.fresh(7);
  await own.qa.onPulls(own.gh.pulls.items);
  own.qa.store.evidence.push({ id: 'e1', pr: 7, sha: SHA1, kind: 'worker', verdict: 'approve', summary: 'mine', at: Date.now(), reviewerId: own.author.id, reviewerName: 'Author', reviewerProvider: 'claude' });
  await own.qa.onPulls(own.gh.pulls.items);
  const o = await own.owner.merge(ask(own));
  assert.equal(o.ok, false, "the author's own review doesn't make it ready or count");
  assert.deepEqual(own.ops.merges, []);
});

// --- Races: anything changing while the checks wait -------------------------------------------------------------------------------

const WAITS = ['pull', 'diff', 'canMerge', 'requiredChecks', 'adminsEnforced', 'compare', 'reassess'];
const at = (r: Rig, place: string, fire: () => void) => {
  const h = (name: string) => {
    if (name === place) fire();
  };
  r.ops.hook = h;
  r.gh.hook = h;
};

/** The read that comes after each wait: refused right after the wait, it is never asked. */
const NEXT: Record<string, string> = { pull: 'diff', diff: 'canMerge', canMerge: 'adminsEnforced', requiredChecks: 'adminsEnforced', adminsEnforced: 'compare', compare: 'reassess', reassess: 'merge' };

test('the stop pressed during each wait, or a stop then a resume: the attempt is void, with no merge', async (t) => {
  for (const place of WAITS) {
    const r = rig(t);
    await ready(r);
    at(r, place, () => r.policy.stop('Sky'));
    const res = await r.owner.merge(ask(r));
    assert.equal(!res.ok && res.code, 'stopped', place);
    assert.deepEqual(r.ops.merges, [], place);
    assert.equal(r.ops.calls.includes(NEXT[place]), false, `refused right after ${place}: ${NEXT[place]} is never asked`);
    const v = rig(t);
    await ready(v);
    at(v, place, () => (v.policy.stop('Sky'), v.policy.resume()));
    const res2 = await v.owner.merge(ask(v));
    assert.equal(!res2.ok && res2.code, 'void', `${place}: stop then resume`);
    assert.deepEqual(v.ops.merges, []);
  }
});

test("the owner changes during each wait (Reviewer C): changed, cleared, revoked, or the desktop half off: refused with no merge", async (t) => {
  const changes: [string, string, (r: Rig) => void][] = [
    ['changed to another account', 'not-owner', (r) => void (r.who.owner = { kind: 'named', id: 'acct-other' })],
    ['cleared', 'not-owner', (r) => void (r.who.owner = { kind: 'none' })],
    ['revoked', 'not-owner', (r) => void (r.who.owner = { kind: 'missing', id: OWNER })],
    ['the desktop half turns false', 'desktop-only', (r) => void (r.who.desktop = false)],
  ];
  for (const place of WAITS) {
    for (const [what, code, change] of changes) {
      const r = rig(t);
      await ready(r);
      at(r, place, () => change(r));
      const res = await r.owner.merge(ask(r));
      assert.equal(!res.ok && res.code, code, `${what} during ${place}`);
      assert.deepEqual(r.ops.merges, [], `${what} during ${place}: no merge`);
      assert.deepEqual(refusals(r).map((e) => e.code), [code]);
      assert.equal(r.ops.calls.includes(NEXT[place]), false, `${what}: refused right after ${place}, before ${NEXT[place]}`);
    }
  }
});

test('the owner rule is asked at the start, after each of the 7 waits, and in the last look; refusing only at the last look still stops the merge', async (t) => {
  const r = rig(t);
  await ready(r);
  let asked = 0;
  assert.equal((await r.owner.merge(ask(r, { recheck: () => (asked++, r.recheck()) }))).ok, true);
  assert.equal(asked, 1 + WAITS.length + 1, 'once at the start, once after every wait, once in the last look');
  const last = rig(t);
  await ready(last);
  let n = 0;
  const res = await last.owner.merge(ask(last, { recheck: () => (++n === asked ? { code: 'not-owner', message: 'Only the owner can do this.' } : null) }));
  assert.equal(!res.ok && res.code, 'not-owner', 'the last look alone refuses');
  assert.deepEqual(last.ops.merges, []);
});

test('the head moves between the fresh read and the reassess: refused', async (t) => {
  const r = rig(t);
  await ready(r);
  at(r, 'compare', () => r.gh.open(7, { sha: SHA2 }));
  const res = await r.owner.merge(ask(r));
  assert.equal(!res.ok && res.code, 'head-moved');
  assert.deepEqual(r.ops.merges, []);
});

test('structural: the stop, the revision and the owner rule are read in the same tick as the merge call (nothing awaited between)', async (t) => {
  const r = rig(t);
  await ready(r);
  const flags = { stopped: false, revision: false, recheck: false };
  const mark = (k: keyof typeof flags) => {
    flags[k] = true;
    queueMicrotask(() => void (flags[k] = false));
  };
  const real = r.policy;
  const policy = { get stopped() { mark('stopped'); return real.stopped; }, get revision() { mark('revision'); return real.revision; } };
  let checked = false;
  r.ops.onMerge = () => {
    checked = true;
    assert.deepEqual(flags, { stopped: true, revision: true, recheck: true }, 'every re-check ran in the same tick as the merge call');
  };
  const owner = new OwnerMergeService({ floorId: 'f1', repo: () => 'o/r', store: r.merge.store, policy, qa: r.qa, pulls: () => r.gh.pulls.items, ops: r.ops as never, checks: r.gh, toast() {}, push() {} });
  const res = await owner.merge(ask(r, { recheck: () => (mark('recheck'), r.recheck()) }));
  assert.equal(checked, true, 'the merge was called');
  assert.equal(res.ok, true);
});

// --- One at a time ---------------------------------------------------------------------------------------------------------------

test('one at a time: two clicks at once give one merge; the owner and the automatic merge never run together', async (t) => {
  const r = rig(t);
  await ready(r);
  const [a, b] = await Promise.all([r.owner.merge(ask(r)), r.owner.merge(ask(r))]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal([a, b].find((x) => !x.ok && x.code === 'busy') !== undefined, true, 'the second is busy');
  assert.deepEqual(r.ops.merges, [[7, SHA1, 'squash']]);

  // An automatic attempt while the owner's merge is in flight: refused, "another merge on this floor is running".
  const s = rig(t);
  await ready(s);
  s.gh.open(8, { sha: SHA2 });
  s.ops.fresh(8, { head: SHA2 });
  await s.merge.scan(s.gh.pulls.items);
  await s.qa.onPulls(s.gh.pulls.items);
  s.qa.attest(8, SHA2, 'approve', 'QA-1', 'fine', 'Ada');
  await s.qa.onPulls(s.gh.pulls.items);
  s.gate.open = true;
  assert.equal(s.merge.setPolicy('Owner', { mode: 'auto', authorization: 'HQ governance PR, approved by the owner' }).ok, true);
  let auto: { merged: boolean; message: string } | undefined;
  s.ops.hook = (name) => {
    if (name === 'compare' && !auto) void s.merge.attempt(8).then((x) => (auto = x));
  };
  const owned = await s.owner.merge(ask(s));
  assert.equal(owned.ok, true);
  assert.deepEqual(auto, { merged: false, message: 'another merge on this floor is running' });
  assert.deepEqual(s.ops.merges.map((m) => m[0]), [7], 'only the owner merged');
  // And afterwards the automatic merge never tries the commit the owner merged.
  s.ops.hook = undefined;
  assert.equal((await s.merge.attempt(7)).message, 'duplicate: this commit was already merged');
});

test('an owner click while an automatic attempt is in flight is busy', async (t) => {
  const r = rig(t);
  await ready(r);
  r.merge.store.inFlight.add(`8@${SHA2}`);
  const res = await r.owner.merge(ask(r));
  assert.equal(!res.ok && res.code, 'busy');
  assert.equal(r.merge.store.inFlight.size, 1, "the automatic attempt's claim is untouched");
});

test('a thrown error releases the claim and writes exactly one refusal; the next click is not busy', async (t) => {
  const r = rig(t);
  await ready(r);
  r.ops.pullError = 'socket hang up';
  const first = await r.owner.merge(ask(r));
  assert.equal(!first.ok && first.code, 'refused');
  assert.equal(refusals(r).length, 1);
  assert.equal(r.merge.store.inFlight.size, 0);
  r.ops.pullError = undefined;
  assert.equal((await r.owner.merge(ask(r))).ok, true, 'merged on the next click');

  // Something unexpected inside the checks (not one of the reads): still one refusal, claim released.
  const u = rig(t);
  await ready(u);
  const owner = new OwnerMergeService({ floorId: 'f1', repo: () => 'o/r', store: u.merge.store, policy: u.policy, qa: u.qa, pulls: () => { throw new TypeError('boom'); }, ops: u.ops as never, checks: u.gh, toast() {}, push() {} });
  const res = await owner.merge(ask(u));
  assert.equal(!res.ok && res.code, 'refused');
  assert.equal(refusals(u).length, 1);
  assert.equal(u.merge.store.inFlight.size, 0);
  assert.deepEqual(u.ops.merges, []);
});

// --- The record ----------------------------------------------------------------------------------------------------------------

test('a record that cannot be written before the merge means no merge: at the click and right before GitHub is asked', async (t) => {
  for (const kind of ['owner-approve-click', 'owner-merging']) {
    const r = rig(t);
    await ready(r);
    const add = r.merge.store.add.bind(r.merge.store);
    r.merge.store.add = (e) => {
      if (e.kind === kind) throw new Error('The merge audit file could not be written');
      return add(e);
    };
    const res = await r.owner.merge(ask(r));
    assert.equal(!res.ok && res.code, 'audit-failed', kind);
    assert.deepEqual(r.ops.merges, [], kind);
    assert.equal(r.merge.store.inFlight.size, 0);
  }
});

test('after a restart the merged commit is known; new fields are bounded; nothing secret is in the record', async (t) => {
  const r = rig(t);
  await ready(r);
  assert.equal((await r.owner.merge(ask(r))).ok, true);
  assert.ok(new FloorMergeStore(r.dir).merged.has(`7@${SHA1}`), 'reloaded: owner-merged counts as merged');
  r.merge.store.add({ at: 1, repo: 'o/r', kind: 'owner-refused', by: 'Sky', byId: 'x'.repeat(500), code: 'y'.repeat(500), requiredChecks: Array.from({ length: 50 }, () => 'z'.repeat(500)), reviews: Array.from({ length: 20 }, () => ({ reviewer: 'r'.repeat(500), provider: 'p'.repeat(50), kind: 'worker' as const, at: 1 })), reason: 'q'.repeat(900), headTree: 'h'.repeat(200) });
  const last = r.merge.store.recent(1)[0];
  assert.deepEqual([last.byId!.length, last.code!.length, last.requiredChecks!.length, last.requiredChecks![0].length, last.reviews!.length, last.reviews![0].reviewer.length, last.reason!.length, last.headTree!.length], [64, 40, 20, 100, 6, 64, 300, 64]);
  const text = readFileSync(path.join(r.dir, 'merge-audit.jsonl'), 'utf8');
  assert.doesNotMatch(text, /gh[pousr]_|github_pat_|cookie|session|desktop-proof|Bearer/i);
});

// --- The tree, and GitHub refusing ------------------------------------------------------------------------------------------------

test('the tree post-check: a mismatch is recorded, alerted and said, never reverted; an unreadable tree is unverified', async (t) => {
  const r = rig(t);
  await ready(r);
  r.ops.trees.set(MERGE_COMMIT, '2'.repeat(40));
  const res = await r.owner.merge(ask(r));
  assert.equal(res.ok, true, 'it merged');
  assert.equal(res.ok && res.tree, 'mismatch');
  assert.match(res.ok ? res.message : '', /isn't the head you approved.*Nothing was reverted\. Open a revert PR/);
  assert.equal(r.owned().at(-1)?.kind, 'tree-mismatch');
  assert.deepEqual([r.owned().at(-1)?.headTree, r.owned().at(-1)?.mergeTree], [TREE, '2'.repeat(40)]);
  assert.equal(r.toasts.length, 1);
  assert.deepEqual(r.ops.calls.slice(-3), ['pull', 'treeOf', 'treeOf'], 'no revert, no other write after the merge');
  assert.equal(r.ops.merges.length, 1);

  const u = rig(t);
  await ready(u);
  u.ops.treeError = 'gone';
  const ru = await u.owner.merge(ask(u));
  assert.equal(ru.ok && ru.tree, 'unverified');
  assert.equal(u.owned().at(-1)?.kind, 'tree-unverified');
});

test("GitHub refuses the merge: its words, cut to 200 characters; nothing recorded as merged. GitHub doesn't report it merged: said", async (t) => {
  const r = rig(t);
  await ready(r);
  r.ops.mergeError = `Head branch was modified. ${'x'.repeat(400)}`;
  const res = await r.owner.merge(ask(r));
  assert.equal(!res.ok && res.code, 'github-refused');
  assert.equal(!res.ok && res.message.length, 'GitHub refused the merge: '.length + 200);
  assert.equal(r.audit().some((e) => e.kind === 'owner-merged'), false);
  assert.equal(r.merge.store.merged.has(`7@${SHA1}`), false);

  const n = rig(t);
  await ready(n);
  n.ops.merge = async (pr, sha, method) => void n.ops.merges.push([pr, sha, method]);
  const nr = await n.owner.merge(ask(n));
  assert.equal(!nr.ok && nr.code, 'not-merged-after');
  // A merge commit alone isn't enough: GitHub must say MERGED.
  const o = rig(t);
  await ready(o);
  o.ops.merge = async (pr, sha, method) => void (o.ops.merges.push([pr, sha, method]), o.ops.pulls.set(pr, { ...o.ops.pulls.get(pr)!, mergeCommit: MERGE_COMMIT }));
  const or = await o.owner.merge(ask(o));
  assert.equal(!or.ok && or.code, 'not-merged-after', 'still OPEN');
});

// --- What the code may never do -------------------------------------------------------------------------------------------------

test('owner.ts never calls GitHub.merge(), never bypasses, waits on a timer, runs a process, fetches or calls a model', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'merge', 'owner.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  assert.ok(!/from '\.\.\/github\.js'|\bGitHub\.merge|new GitHub\b|:\s*GitHub\b/.test(src), 'no GitHub class: only MergeOps');
  assert.ok(!/--admin|--auto\b|--force|--delete-branch|push -f|--no-verify/.test(src), 'no bypass');
  assert.ok(!/\b(setInterval|setTimeout|child_process|execFile|spawn|fetch)\b/.test(src), 'no timer, process or network call');
  assert.ok(!/anthropic|openai|\bmodels?\b/i.test(src), 'no model');
  assert.equal((src.match(/\.merge\(/g) ?? []).length, 1, 'one merge call: ops.merge');
  assert.match(src, /this\.d\.ops\.merge\(r\.pr, sha, 'squash'\)/);
});
