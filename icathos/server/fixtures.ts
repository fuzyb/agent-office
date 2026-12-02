// FIXTURE DATA. Sample workers, tasks and usage for building the Scene and board without a
// live office. Names echo the approved mockup's units so screens are comparable, but none of
// this describes a real worker, a real task or a real usage reading. Every snapshot built from
// it says `origin.kind: 'fixture'`, and no Stage 2 acceptance claim may rest on it.

import type { Task, Worker } from '../api/model.js';
import type { Approval } from '../api/approvals.js';
import { own } from '../api/own.js';
import { FakeApprovalsBackend } from './approvals-adapter.js';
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

// ── Stage 4: the Approvals tray (FIXTURE) ────────────────────────────────────
// Sample approvals for the tray, written against the same FIXTURE_NOW, workers and tasks. The pull
// requests are on `example/fixture`, the SHAs are made up, and none of it describes a real review,
// check or decision. Media ids point at the track fixtures (track-fixtures.ts).

const sha = (c: string): string => c.repeat(40 / c.length);
const head1 = sha('fa11');
const head2 = sha('b0a7');
const head3 = sha('c0de');

function approval(p: Pick<Approval, 'id' | 'kind' | 'title'> & Partial<Approval>): Approval {
  return {
    repo: null, pr: null, headSha: null, summary: null, authorWorkerId: null, author: null, verdict: null,
    checks: { state: 'none', sha: null, items: [] }, risk: [], ownerOnly: [], mergeOrder: null, heldBy: null,
    media: [], link: null, updatedAt: at(5), source: 'fixture', ...p,
  };
}

function passing(head: string): Approval['checks'] {
  return { state: 'passing', sha: head, items: [{ name: 'test', state: 'pass' }, { name: 'typecheck', state: 'pass' }] };
}

export const FIXTURE_APPROVALS = own<Approval[]>([
  approval({
    id: 'fx-a1', kind: 'pr', repo: 'example/fixture', pr: 7, headSha: head1, title: 'World scene: citadel lighting pass',
    summary: 'Warm light on the citadel tiles, and the ruins lit from the obelisk. Two files, with screenshots.',
    authorWorkerId: 'fx-builder', author: 'Builder 2',
    verdict: { state: 'approve', needed: 1, reviews: [{ reviewerId: 'fx-reviewer', reviewer: 'Reviewer H', provider: 'codex', kind: 'worker', verdict: 'approve', sha: head1, at: at(15) }] },
    checks: passing(head1), risk: ['source', 'tests'], mergeOrder: 1, media: ['fx-media-1', 'fx-media-2'],
    link: 'https://github.com/example/fixture/pull/7',
  }),
  approval({
    id: 'fx-a2', kind: 'pr', repo: 'example/fixture', pr: 8, headSha: head2, title: 'Merge safeguards: accept real base branches',
    summary: 'A governance file: the base-branch pattern in the merge diff read, and a test with a real base.',
    authorWorkerId: 'fx-chief', author: 'Claude Chief',
    verdict: {
      state: 'approve', needed: 2, reviews: [
        { reviewerId: 'fx-reviewer', reviewer: 'Reviewer H', provider: 'codex', kind: 'worker', verdict: 'approve', sha: head2, at: at(25) },
        { reviewerId: null, reviewer: 'Owner (fixture)', provider: null, kind: 'human', verdict: 'approve', sha: head2, at: at(20) },
      ],
    },
    checks: passing(head2), risk: ['security', 'source'], mergeOrder: 2,
    ownerOnly: ['It changes a governance path: the merge safeguards.'],
    link: 'https://github.com/example/fixture/pull/8',
  }),
  approval({
    id: 'fx-a3', kind: 'pr', repo: 'example/fixture', pr: 9, headSha: head3, title: 'Unit card art pass',
    authorWorkerId: 'fx-designer', author: 'Designer',
    verdict: { state: 'approve', needed: 1, reviews: [{ reviewerId: 'fx-reviewer', reviewer: 'Reviewer H', provider: 'codex', kind: 'worker', verdict: 'approve', sha: head3, at: at(30) }] },
    checks: passing(head3), risk: ['other'], mergeOrder: 3, media: ['fx-media-3'],
    heldBy: { by: 'Owner (fixture)', at: at(10), reason: 'Wait for the lighting pass to land first.' },
  }),
  approval({
    id: 'fx-a4', kind: 'decision', repo: 'example/fixture', title: 'Package approval: a new test helper',
    summary: 'Codex Chief asks for your OK to add one development package.',
    authorWorkerId: 'fx-codex-chief', author: 'Codex Chief', risk: ['dependencies'],
    ownerOnly: ['Packages and installs need the owner.'], link: 'https://github.com/example/fixture/issues/3',
  }),
  approval({
    id: 'fx-a5', kind: 'spend', title: 'Spending: a paid search connector for the docs desk',
    summary: null, checks: { state: 'unknown', sha: null, items: [] },
    ownerOnly: ['Spending needs the owner.'], link: 'https://github.com/example/fixture/issues/4',
  }),
]);

/** A fake approvals backend loaded with the fixture approvals. Every command is refused or `not-available`. */
export function createFixtureApprovalsBackend(now: () => number = () => FIXTURE_NOW): FakeApprovalsBackend {
  const b = new FakeApprovalsBackend({ epoch: 'fixture-approvals-1', now, origin: FIXTURE_ORIGIN });
  for (const a of FIXTURE_APPROVALS) b.put(a as Approval);
  return b;
}
