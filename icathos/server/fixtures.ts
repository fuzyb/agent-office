// FIXTURE DATA. Sample workers, tasks and usage for building the Scene and board without a
// live office. Names echo the approved mockup's units so screens are comparable, but none of
// this describes a real worker, a real task or a real usage reading. Every snapshot built from
// it says `origin.kind: 'fixture'`, and no Stage 2 acceptance claim may rest on it.

import { applyApprovalEvent, approvalIdOf, emptyApprovals, type Approval, type ReadonlyApprovalsSnapshot } from '../api/approvals.js';
import { checkApprovalCommand, parseApprovalCommand, type ApprovalCommandResult } from '../api/approvals-protocol.js';
import type { Task, Worker } from '../api/model.js';
import { own } from '../api/own.js';
import { FakeBackend, FIXTURE_ORIGIN } from './fake-adapter.js';

/** The fixed "now" the fixtures are written against: 2026-12-01 12:30 in New York. */
export const FIXTURE_NOW = Date.parse('2026-12-01T17:30:00.000Z');
export const FIXTURE_TIME_ZONE = 'America/New_York';

const at = (minutesAgo: number): string => new Date(FIXTURE_NOW - minutesAgo * 60_000).toISOString();

function worker(p: Pick<Worker, 'id' | 'name' | 'role' | 'provider' | 'taskId'> & Partial<Worker>): Worker {
  return {
    district: 'icathos', state: 'starting', stateSince: at(30), stateSource: 'fixture', blocker: null,
    lastMessage: null, hiredAt: at(60), ...p,
  };
}

export const FIXTURE_WORKERS = own<Worker[]>([
  worker({ id: 'fx-chief', name: 'Claude Chief', role: 'chief', provider: 'claude', taskId: 'fx-t1', state: 'working', lastMessage: 'Stage 2 plan is ready for you' }),
  worker({ id: 'fx-builder', name: 'Builder 2', role: 'builder', provider: 'claude', taskId: 'fx-t2', state: 'working', lastMessage: 'Ruins pass done, lighting next' }),
  worker({
    id: 'fx-codex-chief', name: 'Codex Chief', role: 'chief', provider: 'codex', taskId: 'fx-t3', state: 'needs-you',
    blocker: { kind: 'needs-owner', text: 'Needs your OK on a package', since: at(12), waitingOn: null },
    lastMessage: 'Need your OK on a package',
  }),
  worker({ id: 'fx-reviewer', name: 'Reviewer H', role: 'reviewer', provider: 'codex', taskId: 'fx-t4', state: 'working', lastMessage: 'Reviewing 6 files' }),
  worker({ id: 'fx-designer', name: 'Designer', role: 'designer', provider: 'claude', taskId: 'fx-t5', state: 'done', lastMessage: 'Unit art is in review' }),
  worker({ id: 'fx-paused', name: 'Galexii R1', role: 'builder', provider: 'claude', taskId: null, district: 'galexii', state: 'paused', lastMessage: 'Paused, work saved' }),
]);

function task(p: Pick<Task, 'id' | 'title' | 'column' | 'ownerWorkerId'> & Partial<Task>): Task {
  return { district: 'icathos', progress: null, pr: null, checks: 'unknown', blockers: [], updatedAt: at(5), ...p };
}

export const FIXTURE_TASKS = own<Task[]>([
  task({ id: 'fx-t1', title: 'Plan Icathos stage 2 desks', column: 'in-progress', ownerWorkerId: 'fx-chief', progress: { done: 2, planned: 5, label: 'Drafting handoffs' } }),
  task({ id: 'fx-t2', title: 'World scene: citadel tiles and ruins', column: 'in-progress', ownerWorkerId: 'fx-builder', progress: { done: 3, planned: 5, label: 'Lighting' }, checks: 'pending' }),
  task({
    id: 'fx-t3', title: 'Package approval', column: 'in-progress', ownerWorkerId: 'fx-codex-chief', progress: { done: 4, planned: 5, label: 'Waiting on owner' },
    blockers: [{ kind: 'needs-owner', text: 'Needs your OK on a package', since: at(12), waitingOn: null }],
  }),
  task({ id: 'fx-t4', title: 'Review the scene skeleton PR', column: 'in-review', ownerWorkerId: 'fx-reviewer', progress: { done: 1, planned: 3, label: 'Reading diff' }, pr: { repo: 'example/fixture', number: 1 }, checks: 'passing' }),
  task({ id: 'fx-t5', title: 'Unit card art pass', column: 'in-review', ownerWorkerId: 'fx-designer', progress: { done: 4, planned: 4, label: null } }),
  // Progress never reported: stays null, the board shows "no progress reported", not 0%.
  task({ id: 'fx-t6', title: 'Galexii glass cards, option B', column: 'todo', ownerWorkerId: null, district: 'galexii' }),
]);

/**
 * A fake backend loaded with the fixtures. Claude has session and weekly readings (two weekly
 * readings, so today's share is known); Codex has none, so every Codex number stays unknown.
 */
export function createFixtureBackend(now: () => number = () => FIXTURE_NOW): FakeBackend {
  const b = new FakeBackend({
    epoch: 'fixture-epoch-1', now, timeZone: FIXTURE_TIME_ZONE, origin: FIXTURE_ORIGIN,
    workers: FIXTURE_WORKERS, tasks: FIXTURE_TASKS,
  });
  const source = { kind: 'fixture' as const, label: 'FIXTURE reading' };
  const weeklyReset = '2026-12-04T15:00:00.000Z';
  // 23:55 the night before (New York) and now: today's share = 16 - 11 = 5 points.
  b.reportUsage('claude', { observedAt: '2026-12-01T04:55:00.000Z', source, weekly: { usedPct: 11, resetsAt: weeklyReset } });
  b.reportUsage('claude', { observedAt: at(1), source, session: { usedPct: 34, resetsAt: '2026-12-01T20:10:00.000Z' }, weekly: { usedPct: 16, resetsAt: weeklyReset } });
  return b;
}

// ── Approvals (API v2, S4-M2): FIXTURE cards for the tray ──────────────────────
//
// Pull requests on `example/fixture` (not a real repository), heads that are made-up SHAs, a decision and a
// spend card. One of each state the tray must show: ready, owner-only, held, and the read-only kinds.

const FX_REPO = 'example/fixture';
function pr(n: number, head: string, p: Partial<Approval>): Approval {
  return {
    id: approvalIdOf(FX_REPO, n), kind: 'pr', repo: FX_REPO, pr: n, headSha: head, title: `PR ${n}`, summary: null, verdict: null,
    checks: 'unknown', risk: [], ownerOnly: [], mergeOrder: null, heldBy: null, media: [], source: 'fixture', updatedAt: at(5), ...p,
  };
}

export const FIXTURE_APPROVALS = own<Approval[]>([
  pr(101, '1f3e5a7c9b2d4f6e8a0c1b3d5f7e9a2c4b6d8f0e', {
    title: 'Units walk to their stations', summary: 'Units walk to their station when they start work, and back when they finish.',
    verdict: { state: 'approve', reviews: [{ reviewer: 'Reviewer H', provider: 'codex', at: at(20) }] },
    checks: 'passing', mergeOrder: 1, media: ['fx-media-2'],
  }),
  pr(102, '2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c', {
    title: 'Record worker-to-worker messages for the team channel', summary: 'Two lines in the worker route hand each delivered message to the team channel.',
    verdict: { state: 'approve', reviews: [{ reviewer: 'Reviewer C', provider: 'claude', at: at(30) }, { reviewer: 'Reviewer D', provider: 'claude', at: at(25) }] },
    checks: 'passing', risk: ['Security-sensitive: a worker-facing route'], ownerOnly: ['Touches a GOVERNANCE path: src/server/hooks/office-workers.ts'], mergeOrder: 2,
  }),
  pr(103, '3b5d7f9a1c2e4b6d8f0a3c5e7b9d1f2a4c6e8b0d', {
    title: 'Citadel lighting pass', summary: 'Warmer torches, cooler conduits.',
    checks: 'pending', heldBy: { by: 'Sky', at: at(15), reason: 'Wait for the art review' },
  }),
  {
    id: 'fx-decision-1', kind: 'decision', repo: null, pr: null, headSha: null, title: 'Desk split: does Galexii get 1 to 2 desks?',
    summary: 'Galexii is paused while Icathos is built. The Chief asks whether to give it desks again.', verdict: null, checks: 'none',
    risk: [], ownerOnly: [], mergeOrder: null, heldBy: null, media: [], source: 'fixture', updatedAt: at(40),
  },
  {
    id: 'fx-spend-1', kind: 'spend', repo: null, pr: null, headSha: null, title: 'Higgsfield 3D batch: 120 credits (quoted)',
    summary: 'Four unit models for the hooded look, quoted before generation.', verdict: null, checks: 'none',
    risk: [], ownerOnly: ['Spending: credits on a paid service'], mergeOrder: null, heldBy: null, media: [], source: 'fixture', updatedAt: at(45),
  },
]);

/** The fixture approvals as a stream snapshot (built through the reducer, so every record is checked). */
export function createFixtureApprovals(): ReadonlyApprovalsSnapshot {
  let s = emptyApprovals('fixture-approvals-1', at(60), FIXTURE_ORIGIN, true);
  for (const a of FIXTURE_APPROVALS) {
    s = applyApprovalEvent(s, { epoch: s.epoch, seq: s.seq + 1, at: a.updatedAt, event: { type: 'approval.upsert', approval: a as Approval } });
  }
  return s;
}

/**
 * How the fixtures answer an approval command: refused with the rule it breaks, or `not-available` when it
 * is valid, because nothing in icathos/ executes approvals (the office does, in S4-M4). Never acts.
 */
export function answerFixtureApprovalCommand(s: ReadonlyApprovalsSnapshot, raw: unknown): ApprovalCommandResult {
  const c = parseApprovalCommand(raw);
  if (!c) return { ok: false, code: 'invalid', message: 'Not a valid approval command.' };
  const no = checkApprovalCommand(s, c);
  if (no) return { ok: false, ...no };
  return { ok: false, code: 'not-available', message: 'Valid, but nothing runs approvals yet: in-app merge comes with the office change (Stage 4, S4-M4).' };
}
