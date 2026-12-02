// Stage 3 read data through the observer and into the live adapter (owner decisions A, E and F,
// fuzyb/ai-operations-hq#26 7331868919): floors, pull requests, task titles, the last reply and the
// handoff checklist. Still whitelisted, still read-only; an older observer still works.

import test from 'node:test';
import assert from 'node:assert/strict';
import type { GhPull, QueueTask, WorkerInfo } from '../../../src/shared/protocol.js';
import { Observer, projectChecklist, projectSaid, type ObservableFloor } from '../../../src/server/observer.js';
import { LiveAdapter } from '../../server/live-adapter.js';

const SECRET = 'SENTINEL-do-not-leak';
const NOW = Date.parse('2026-12-01T17:30:00Z');

function worker(p: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    id: 'w1', kind: 'agent', provider: 'claude', deskId: 'd', name: 'Builder', role: 'developer', color: '#fff', status: 'working',
    acked: false, createdBy: SECRET, createdAt: 1000, cols: 80, rows: 24, viewers: [], viewerIds: [], prompt: SECRET,
    task: { name: 'Board columns', summary: SECRET }, pr: { number: 7, url: SECRET }, ...p,
  } as WorkerInfo;
}
const qtask = (p: Partial<QueueTask> = {}): QueueTask =>
  ({ id: 't1', title: 'Plan the board', prompt: SECRET, addedBy: SECRET, addedAt: 1, status: 'running', workerId: 'w1', pr: { number: 7, url: SECRET, state: 'OPEN', title: SECRET }, ...p }) as QueueTask;
const pull = (p: Partial<GhPull> = {}): GhPull => ({
  number: 7, title: 'Board columns', state: 'OPEN', isDraft: false, url: SECRET, author: SECRET, labels: [{ name: SECRET } as never],
  reviewDecision: SECRET, headRefName: 'board-columns', baseRefName: 'main', createdAt: 'x', updatedAt: '2026-12-01T17:00:00Z',
  additions: 1, deletions: 1, checks: 'pass', body: SECRET, closes: [], ...p,
} as GhPull);

/** A floor whose reads count how often they are asked. */
function floor(id: string, workers: WorkerInfo[], reads: { said?: unknown; list?: unknown } = {}) {
  const asked = { lastSaid: 0, checklist: 0 };
  const f: ObservableFloor = {
    id,
    def: { name: `Floor ${id}`, repo: 'example/fixture', ...({ dir: SECRET, branch: SECRET } as object) } as ObservableFloor['def'],
    workers: {
      list: () => workers,
      icathos: {
        lastSaid: () => { asked.lastSaid++; return (reads.said ?? null) as never; },
        checklist: () => { asked.checklist++; return (reads.list ?? null) as never; },
      },
    },
    queue: { state: () => ({ tasks: [qtask()] }) },
  };
  return { f, asked };
}

test('floors: name and repository only; a floor that goes away is announced', () => {
  const o = new Observer(500, 'e1');
  const a = floor('a', [worker()]);
  o.sync([a.f]);
  assert.deepEqual(o.snapshot().floors, [{ id: 'a', name: 'Floor a', repo: 'example/fixture' }]);
  o.sync([]);
  assert.deepEqual(o.snapshot().floors, []);
  assert.equal(o.since('e1', 0)!.some((e) => e.event.t === 'floor.gone'), true);
  assert.equal(JSON.stringify([o.snapshot(), o.since('e1', 0)]).includes(SECRET), false);
});

test('pull requests: number, title, state, draft, checks, branch and update time; never body, author, labels or URL', () => {
  const o = new Observer(500, 'e1');
  o.see('a', { t: 'gh.pulls', state: { items: [pull(), pull({ number: 8, checks: 'weird' as never }), pull({ number: -1 })], fetchedAt: 1, loading: false } });
  const s = o.snapshot();
  assert.deepEqual(s.pulls, [
    { floor: 'a', number: 7, title: 'Board columns', state: 'OPEN', isDraft: false, checks: 'pass', headRefName: 'board-columns', updatedAt: '2026-12-01T17:00:00Z' },
    { floor: 'a', number: 8, title: 'Board columns', state: 'OPEN', isDraft: false, checks: 'none', headRefName: 'board-columns', updatedAt: '2026-12-01T17:00:00Z' },
  ]);
  assert.equal(JSON.stringify([s, o.since('e1', 0)]).includes(SECRET), false);
  o.see('a', { t: 'gh.pulls', state: { items: [pull(), pull({ number: 8, checks: 'weird' as never })], fetchedAt: 2, loading: false } });
  assert.equal(o.snapshot().seq, 1, 'unchanged: no event');
  o.see('a', { t: 'gh.pulls', state: { items: [], fetchedAt: 3, loading: false } });
  assert.deepEqual(o.snapshot().pulls, []);
});

test('the last reply and the checklist are read on sync and while someone watches, never otherwise', () => {
  const o = new Observer(500, 'e1');
  const a = floor('a', [worker()], { said: { text: 'Columns done.', at: 5 }, list: { done: 2, total: 5 } });
  // Nobody watching, no sync: a live update reads nothing.
  o.see('a', { t: 'worker.update', worker: worker() });
  assert.deepEqual(a.asked, { lastSaid: 0, checklist: 0 });
  assert.equal(o.snapshot().workers[0].lastSaid, null);
  o.sync([a.f]);
  assert.deepEqual(a.asked, { lastSaid: 1, checklist: 1 });
  assert.deepEqual(o.snapshot().workers[0].lastSaid, { text: 'Columns done.', at: 5 });
  assert.deepEqual(o.snapshot().workers[0].checklist, { done: 2, total: 5 });
  // Still nobody watching: an update keeps what is known and reads nothing.
  o.see('a', { t: 'worker.update', worker: worker({ status: 'done' }) });
  assert.deepEqual(a.asked, { lastSaid: 1, checklist: 1 });
  assert.deepEqual(o.snapshot().workers[0].lastSaid, { text: 'Columns done.', at: 5 });
  // Someone watching: updates read again.
  const off = o.subscribe(() => {});
  o.see('a', { t: 'worker.update', worker: worker({ status: 'idle' }) });
  assert.deepEqual(a.asked, { lastSaid: 2, checklist: 2 });
  off();
});

test('what a read returns is bounded and validated before it is kept', () => {
  assert.equal(projectSaid({ text: 'x'.repeat(900), at: 1 })!.text.length, 500);
  assert.equal(projectSaid({ text: 'line\u0000\u001b[31m', at: 1 })!.text, 'line[31m');
  for (const bad of [null, {}, { text: '', at: 1 }, { text: 'a' }, { text: 'a', at: Number.NaN }, 'text']) assert.equal(projectSaid(bad), null, JSON.stringify(bad));
  assert.deepEqual(projectChecklist({ done: 0, total: 3 }), { done: 0, total: 3 });
  for (const bad of [null, { done: 4, total: 3 }, { done: -1, total: 3 }, { done: 1, total: 0 }, { done: 1.5, total: 3 }, { done: '1', total: 3 }]) {
    assert.equal(projectChecklist(bad), null, JSON.stringify(bad));
  }
});

// ── Into the live adapter ───────────────────────────────────────────────────────

const OLD_WORKER = { id: 'w1', floor: 'a', name: 'Builder', role: 'developer', provider: 'claude', status: 'working', waitingSince: null, workingSince: 1, exitCode: null, createdAt: 1 };
const OLD_TASK = { id: 'task-0001-abcd', floor: 'a', status: 'running', workerId: 'w1' };

test('an older observer (no Stage 3 fields or lists) still works: neutral title, unknown progress, PR and reply', () => {
  const live = new LiveAdapter({ now: () => NOW, timeZone: 'America/New_York' });
  assert.equal(live.ingest('snapshot', { epoch: 'o1', seq: 2, workers: [OLD_WORKER], tasks: [OLD_TASK], limits: { claude: null, codex: null } }), 'ok');
  const s = live.snapshot();
  assert.equal(s.tasks[0].title, 'Queue task task-000');
  assert.equal(s.tasks[0].progress, null);
  assert.equal(s.tasks[0].pr, null);
  assert.equal(s.tasks[0].checks, 'unknown');
  assert.equal(s.workers[0].lastMessage, null);
});

test('Stage 3 fields map onto v1: title, PR with repository and checks, progress from the checklist, the last reply', () => {
  const live = new LiveAdapter({ now: () => NOW, timeZone: 'America/New_York' });
  const w = { ...OLD_WORKER, taskName: 'Board columns', pr: 7, lastSaid: { text: 'Columns done.', at: 5 }, checklist: { done: 2, total: 5 } };
  const t = { ...OLD_TASK, title: 'Plan the board', pr: 7 };
  assert.equal(live.ingest('snapshot', {
    epoch: 'o1', seq: 3, workers: [w], tasks: [t], limits: { claude: null, codex: null },
    floors: [{ id: 'a', name: 'Icathos', repo: 'example/fixture' }],
    pulls: [{ floor: 'a', number: 7, title: 'x', state: 'OPEN', isDraft: false, checks: 'pending', headRefName: 'b', updatedAt: 'x' }],
  }), 'ok');
  let task = live.snapshot().tasks[0];
  assert.equal(task.title, 'Plan the board');
  assert.deepEqual(task.pr, { repo: 'example/fixture', number: 7 });
  assert.equal(task.checks, 'pending');
  assert.deepEqual(task.progress, { done: 2, planned: 5, label: 'Definition of done' });
  assert.equal(live.snapshot().workers[0].lastMessage, 'Columns done.');

  // Checks turn green; a box is ticked; a new reply; then the reply goes unknown (it is kept, never erased).
  const ev = (seq: number, event: unknown) => live.ingest('events', [{ epoch: 'o1', seq, event }]);
  assert.equal(ev(4, { t: 'pulls', floor: 'a', pulls: [{ floor: 'a', number: 7, title: 'x', state: 'OPEN', isDraft: false, checks: 'pass', headRefName: 'b', updatedAt: 'y' }] }), 'ok');
  assert.equal(live.snapshot().tasks[0].checks, 'passing');
  assert.equal(ev(5, { t: 'worker', worker: { ...w, checklist: { done: 3, total: 5 }, lastSaid: { text: 'PR is open.', at: 6 } } }), 'ok');
  task = live.snapshot().tasks[0];
  assert.deepEqual(task.progress, { done: 3, planned: 5, label: 'Definition of done' });
  assert.equal(live.snapshot().workers[0].lastMessage, 'PR is open.');
  assert.equal(ev(6, { t: 'worker', worker: { ...w, checklist: null, lastSaid: null } }), 'ok');
  assert.equal(live.snapshot().tasks[0].progress, null, 'no checklist any more: unknown');
  assert.equal(live.snapshot().workers[0].lastMessage, 'PR is open.');
  // A floor without a repository: the PR number alone can't make a link.
  assert.equal(ev(7, { t: 'floor', floor: { id: 'a', name: 'Icathos', repo: null } }), 'ok');
  assert.equal(live.snapshot().tasks[0].pr, null);
  assert.equal(ev(8, { t: 'floor.gone', id: 'a' }), 'ok');
});

test('malformed Stage 3 fields are refused like any malformed frame', () => {
  const live = new LiveAdapter({ now: () => NOW, timeZone: 'America/New_York' });
  const base = { epoch: 'o1', seq: 1, workers: [OLD_WORKER], tasks: [OLD_TASK], limits: { claude: null, codex: null } };
  for (const bad of [
    { ...base, workers: [{ ...OLD_WORKER, lastSaid: { text: 'x'.repeat(501), at: 1 } }] },
    { ...base, workers: [{ ...OLD_WORKER, checklist: { done: 6, total: 5 } }] },
    { ...base, workers: [{ ...OLD_WORKER, pr: -3 }] },
    { ...base, tasks: [{ ...OLD_TASK, title: 'x'.repeat(201) }] },
    { ...base, floors: [{ id: 'a' }] },
    { ...base, pulls: [{ floor: 'a', number: 7, checks: 'green' }] },
    { ...base, pulls: 'none' },
  ]) assert.equal(live.ingest('snapshot', bad), 'invalid', JSON.stringify(bad).slice(0, 120));
  assert.equal(live.ingest('snapshot', base), 'ok');
  assert.equal(live.ingest('events', [{ epoch: 'o1', seq: 2, event: { t: 'pulls', floor: 'a', pulls: [{ floor: 'a', number: 0, checks: 'pass' }] } }]), 'invalid');
  assert.equal(live.ingest('events', [{ epoch: 'o1', seq: 2, event: { t: 'floor.gone' } }]), 'invalid');
});
