// The live adapter end to end: office floor messages → the real Observer → the real
// GET /api/observer handler (SSE) → LiveAdapter → ClientStore. Fake floors and a fake request;
// no real office, process or network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { WorkerInfo, QueueTask } from '../../../src/shared/protocol.js';
import { Observer } from '../../../src/server/observer.js';
import { handleObserver, OBSERVER_PATH } from '../../../src/server/http/routes/observer.js';
import { ClientStore } from '../../api/client.js';
import { linkProblems } from '../../api/events.js';
import { handleClientMessage } from '../../server/adapter.js';
import { LiveAdapter } from '../../server/live-adapter.js';

const NOW = Date.parse('2026-12-01T17:30:00Z');
const NY = 'America/New_York';

function info(p: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    id: 'w1', kind: 'agent', provider: 'claude', deskId: 'd', name: 'Builder 2', role: 'developer', color: '#fff', status: 'starting',
    acked: false, createdBy: 'x', createdAt: NOW - 60_000, cols: 80, rows: 24, viewers: [], viewerIds: [], prompt: 'SECRET prompt', ...p,
  } as WorkerInfo;
}
const qtask = (p: Partial<QueueTask> = {}): QueueTask =>
  ({ id: 'task-0001-abcd', title: 'Plan the task board', prompt: 'SECRET', addedBy: 'x', addedAt: 1, status: 'running', workerId: 'w1', ...p }) as QueueTask;

/** The office side: an observer, a mutable floor, and a connected SSE reader feeding a LiveAdapter. */
function pipeline() {
  const observer = new Observer(500, 'obs1');
  const floor = { id: 'icathos', workers: [] as WorkerInfo[], tasks: [] as QueueTask[] };
  const ctx = {
    observer,
    floors: new Map([[floor.id, { id: floor.id, workers: { list: () => floor.workers }, queue: { state: () => ({ tasks: floor.tasks }) } }]]),
    limits: { refresh() {} }, codexLimits: { refresh() {} }, signins: { claudeKey: () => undefined },
  } as any;
  const live = new LiveAdapter({ now: () => NOW, timeZone: NY });
  let req = new EventEmitter();
  let consumed = 0;
  let body = '';
  const results: string[] = [];
  const res = Object.assign(new EventEmitter(), {
    writeHead() { return this; },
    write(chunk: string) {
      body += chunk;
      // Feed every complete frame to the adapter, as the browser's EventSource would.
      const frames = body.split('\n\n');
      for (const f of frames.slice(consumed, -1)) {
        if (!f.startsWith('event:')) continue;
        const [ev, data] = f.split('\n');
        results.push(live.ingest(ev.slice(7), JSON.parse(data.slice(6))));
      }
      consumed = frames.length - 1;
      return true;
    },
  });
  const open = (resume: string | null) => {
    req = new EventEmitter();
    body = ''; consumed = 0;
    const url = new URL(`http://x${OBSERVER_PATH}${resume ? `?resume=${resume}` : ''}`);
    handleObserver(ctx, { req, res, url, path: OBSERVER_PATH, session: {} } as any);
  };
  /** What the floor tap does: update the floor and tell the observer. */
  const report = (w: WorkerInfo) => {
    floor.workers = [...floor.workers.filter((x) => x.id !== w.id), w];
    observer.see(floor.id, { t: 'worker.update', worker: w });
  };
  const store = new ClientStore({ send: (m) => handleClientMessage(live, m).forEach((r) => store.receive(r)) });
  live.subscribe((env) => store.receive({ type: 'events', events: [env] }));
  return { observer, floor, live, store, open, report, results, close: () => req.emit('close') };
}

const unit = (s: ClientStore, id = 'w1') => s.state!.workers.find((w) => w.id === id);

test('real office states reach the Icathos store: starting → working → needs-you → working → done', () => {
  const p = pipeline();
  p.report(info({ status: 'starting' }));
  p.open(null);
  p.store.connect();
  assert.equal(p.store.status, 'live');
  assert.equal(p.store.state!.origin.kind, 'live');
  assert.equal(unit(p.store)?.state, 'starting');

  p.report(info({ status: 'working', workingSince: NOW - 5_000 }));
  assert.equal(unit(p.store)?.state, 'working');
  assert.equal(unit(p.store)?.stateSource, 'hook');

  p.report(info({ status: 'needs_input', waitingSince: NOW - 1_000 }));
  assert.equal(unit(p.store)?.state, 'needs-you');
  assert.equal(unit(p.store)?.blocker?.kind, 'needs-owner');

  p.report(info({ status: 'working', workingSince: NOW }));
  assert.equal(unit(p.store)?.blocker, null);
  p.report(info({ status: 'done', waitingSince: NOW }));
  assert.equal(unit(p.store)?.state, 'done');
  assert.ok(p.results.every((r) => r === 'ok'), p.results.join());
  assert.equal(JSON.stringify(p.store.state).includes('SECRET'), false, 'no prompt or title reaches Icathos');
});

test('not running is unknown (never busy); a worker sent home leaves; with no pause set, no paused state', () => {
  const p = pipeline();
  p.open(null);
  p.store.connect();
  p.report(info({ status: 'exited', exitCode: 1 }));
  assert.equal(unit(p.store)?.state, 'unknown');
  assert.equal(unit(p.store)?.blocker?.kind, 'environment');
  p.report(info({ status: 'offline' }));
  assert.equal(unit(p.store)?.state, 'unknown');
  for (const status of ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'] as const) {
    p.report(info({ status }));
    assert.notEqual(unit(p.store)?.state, 'paused', status);
  }
  p.observer.see('icathos', { t: 'worker.remove', workerId: 'w1' });
  assert.equal(unit(p.store), undefined);
});

test("every command is not-available (read-only; pause goes to the office's own route), and nothing changes", () => {
  const p = pipeline();
  p.report(info({ status: 'working' }));
  p.open(null);
  const before = p.live.snapshot();
  for (const c of [
    { type: 'worker.pause', workerId: 'w1' }, { type: 'worker.resume', workerId: 'w1' }, { type: 'worker.talk', workerId: 'w1', text: 'hi' },
    { type: 'worker.assign', workerId: 'w1', taskId: 't' }, { type: 'worker.send-home', workerId: 'w1' },
  ] as const) {
    const r = p.live.command(c);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.code, 'not-available');
    if (c.type === 'worker.pause') assert.match(!r.ok ? r.message : '', /office's own route/);
  }
  assert.equal(p.live.snapshot(), before);
});

test('queue task links: running links worker and task; done unlinks; removal clears; invariant after every event', () => {
  const p = pipeline();
  p.report(info({ status: 'working' }));
  p.open(null);
  p.store.connect();
  const states: unknown[] = [];
  p.live.subscribe(() => states.push(linkProblems(p.live.snapshot())));

  p.floor.tasks = [qtask()];
  p.observer.see('icathos', { t: 'queue', state: { tasks: p.floor.tasks, maxWorkers: 1 } });
  assert.equal(unit(p.store)?.taskId, 'task-0001-abcd');
  const t = p.store.state!.tasks[0];
  assert.equal(t.ownerWorkerId, 'w1');
  assert.equal(t.column, 'in-progress');
  assert.equal(t.progress, null, 'no checklist reported: unknown, never 0');
  assert.equal(t.title, 'Plan the task board', 'the queue title (Stage 3, owner decision A); never the prompt');
  assert.equal(JSON.stringify(p.store.state).includes('SECRET'), false);

  p.floor.tasks = [qtask({ status: 'done' })];
  p.observer.see('icathos', { t: 'queue', state: { tasks: p.floor.tasks, maxWorkers: 1 } });
  assert.equal(unit(p.store)?.taskId, null);
  assert.equal(p.store.state!.tasks[0].column, 'done');

  p.floor.tasks = [];
  p.observer.see('icathos', { t: 'queue', state: { tasks: [], maxWorkers: 1 } });
  assert.equal(p.store.state!.tasks.length, 0);
  assert.ok(states.every((s) => (s as string[]).length === 0), JSON.stringify(states));
});

test('usage: real readings with source and time; Codex never read stays unknown; weekly readings give today', () => {
  const p = pipeline();
  p.open(null);
  p.store.connect();
  p.observer.setLimits('claude', { windows: [{ label: '5h session', pct: 34, resetsAt: NOW + 3600_000 }, { label: 'Week', pct: 11 }], at: Date.parse('2026-12-01T04:55:00Z') });
  p.observer.setLimits('claude', { windows: [{ label: '5h session', pct: 35 }, { label: 'Week', pct: 16 }], at: NOW - 60_000 });
  const claude = p.store.state!.usage.find((u) => u.provider === 'claude')!;
  assert.equal(claude.session.usedPct, 35);
  assert.equal(claude.weekly.usedPct, 16);
  assert.equal(claude.weekly.source.kind, 'provider');
  assert.equal(claude.weekly.observedAt, new Date(NOW - 60_000).toISOString());
  assert.equal(claude.today.usedPctOfWeekly, 5, '16 - 11 since local midnight');
  const codex = p.store.state!.usage.find((u) => u.provider === 'codex')!;
  assert.equal(codex.session.usedPct, null);
  assert.equal(codex.weekly.source.kind, 'none');
});

test('reconnect resumes the observer; another observer epoch or a gap asks for a resync; junk is dropped', () => {
  const p = pipeline();
  p.report(info({ status: 'working' }));
  p.open(null);
  p.store.connect();
  const resume = p.live.observerResume();
  assert.match(resume ?? '', /^obs1:\d+$/);
  p.close();
  p.report(info({ status: 'needs_input' }));       // while disconnected
  p.open(resume);                                   // resumes with the missed event only
  assert.equal(unit(p.store)?.state, 'needs-you');

  const before = p.live.snapshot();
  assert.equal(p.live.ingest('events', [{ epoch: 'obs2', seq: 1, event: { t: 'worker.gone', id: 'w1' } }]), 'resync');
  assert.equal(p.live.ingest('events', [{ epoch: 'obs1', seq: 999, event: { t: 'worker.gone', id: 'w1' } }]), 'resync');
  assert.equal(p.live.ingest('events', [{ epoch: 'obs1', seq: 1, event: { t: 'nonsense' } }]), 'invalid');
  assert.equal(p.live.ingest('snapshot', { epoch: 'x' }), 'invalid');
  assert.equal(p.live.ingest('nope', {}), 'invalid');
  assert.equal(p.live.snapshot(), before, 'nothing applied');
});

test('an office restart (new observer snapshot) moves Icathos to a new epoch, and connected clients follow it', () => {
  const p = pipeline();
  p.report(info({ status: 'working' }));
  p.open(null);
  p.store.connect();
  const oldEpoch = p.store.state!.epoch;
  // A new office lifetime: a fresh observer with different workers.
  const restarted = new Observer(500, 'obs2');
  restarted.see('icathos', { t: 'worker.update', worker: info({ id: 'w9', name: 'Reviewer', provider: 'codex', status: 'needs_input' }) });
  assert.equal(p.live.ingest('snapshot', JSON.parse(JSON.stringify(restarted.snapshot()))), 'ok');
  assert.notEqual(p.store.state!.epoch, oldEpoch);
  assert.equal(p.store.status, 'live');
  assert.deepEqual(p.store.state!.workers.map((w) => [w.id, w.state]), [['w9', 'needs-you']]);
  assert.deepEqual(p.store.state, p.live.snapshot());
});

test('extra fields in a frame never get through; workers of other providers (or none) are not shown', () => {
  const live = new LiveAdapter({ now: () => NOW, timeZone: NY });
  const w = { id: 'w1', floor: 'f', name: 'A', role: null, provider: 'claude', status: 'working', waitingSince: null, workingSince: null, exitCode: null, createdAt: 1, prompt: 'SECRET', token: 'SECRET' };
  const snap = { epoch: 'o', seq: 0, workers: [w, { ...w, id: 'w2', provider: 'grok' }, { ...w, id: 'w3', provider: null }], tasks: [], limits: { claude: null, codex: null } };
  assert.equal(live.ingest('snapshot', snap), 'ok');
  assert.deepEqual(live.snapshot().workers.map((x) => x.id), ['w1']);
  assert.equal(JSON.stringify(live.snapshot()).includes('SECRET'), false);
  assert.equal(live.snapshot().workers[0].role, 'general-worker');
});
