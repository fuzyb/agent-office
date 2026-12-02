// The office's read-only feed (src/server/observer.ts) and its route (GET /api/observer).
// Proves: only whitelisted fields leave the office, connecting and reconnecting touch nothing but
// two read-only lists (no wake, no arrival, no join, no broadcast), GET only with the session
// check, and resume/snapshot semantics. No real office, process or network is used.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Meeting, QueueTask, WorkerInfo } from '../../../src/shared/protocol.js';
import { Observer, type ObservableFloor } from '../../../src/server/observer.js';
import { handleObserver, observerRoutes, OBSERVER_PATH, parseResume, type ObserverCtx } from '../../../src/server/http/routes/observer.js';

const SECRET = 'SENTINEL-do-not-leak';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const src = (p: string) => readFileSync(join(root, p), 'utf8');

function worker(p: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    id: 'w1', kind: 'agent', provider: 'codex', deskId: 'desk-3', name: 'Builder', role: 'developer', color: '#fff',
    status: 'working', acked: false, createdBy: SECRET, createdAt: 1000, workingSince: 2000, cols: 80, rows: 24,
    viewers: [SECRET], viewerIds: [SECRET],
    // Everything below must never leave the office.
    prompt: `${SECRET} prompt`, sessionId: `${SECRET}-session`, title: SECRET, activity: `${SECRET} activity`,
    worktree: { path: `C:/${SECRET}`, branch: SECRET, base: 'main' }, task: { name: 'Board columns', summary: SECRET },
    usage: { model: SECRET } as WorkerInfo['usage'], lastInput: { by: SECRET, at: 1 }, pr: { number: 1, url: SECRET },
    ...p,
  } as WorkerInfo;
}

function task(p: Partial<QueueTask> = {}): QueueTask {
  return {
    id: 't1', title: 'Plan the board', prompt: `${SECRET} prompt`, addedBy: SECRET, addedAt: 1, status: 'running', workerId: 'w1',
    workerName: SECRET, branch: SECRET, pr: { number: 1, url: SECRET, state: 'open', title: SECRET }, ...p,
  } as QueueTask;
}

/**
 * A floor that allows ONLY its name (def), workers.list() and the two Icathos reads
 * (workers.icathos.lastSaid, .checklist), queue.state(), meetings.state(), qa.state() and github.extras(). Touching
 * anything else (wakeAll, arrived, workers.get, spawn, prompt, meetings.start or .stop, qa.assign or .attest, github.ops,
 * …) throws, so a test passing proves it wasn't touched.
 */
function guardedFloor(id: string, workers: WorkerInfo[], tasks: QueueTask[] = [], touched: string[] = [], meeting: Meeting | null = null): ObservableFloor {
  const trap = (name: string, allowed: Record<string, unknown>) =>
    new Proxy(allowed, {
      get(t, k) {
        if (typeof k === 'string' && !(k in t)) throw new Error(`observer touched ${name}.${k}`);
        if (typeof k === 'string') touched.push(`${name}.${k}`);
        return (t as any)[k];
      },
    });
  return trap('floor', {
    id,
    def: { name: `Floor ${id}`, repo: `example/${id}` },
    workers: trap('workers', { list: () => workers, icathos: trap('icathos', { lastSaid: () => null, checklist: () => null }) }),
    queue: trap('queue', { state: () => ({ tasks, maxWorkers: 1 }) }),
    meetings: trap('meetings', { state: () => ({ current: meeting, past: [] }) }),
    qa: trap('qa', { state: () => ({ floorId: id, prs: [], policy: { merge: 'human', autoReview: false, requiredKnown: false }, at: 0 }) }),
    github: trap('github', { extras: () => undefined }),
  }) as unknown as ObservableFloor;
}

/** A ctx that throws on any property the route isn't allowed to use (clients, broadcast, toFloor, …). */
function guardedCtx(observer: Observer, floors: ObservableFloor[], ownClaudeKey = false) {
  const refreshed = { claude: 0, codex: 0 };
  const allowed: ObserverCtx = {
    observer,
    floors: new Map(floors.map((f) => [f.id, f])) as unknown as ObserverCtx['floors'],
    limits: { refresh: () => { refreshed.claude++; } } as unknown as ObserverCtx['limits'],
    codexLimits: { refresh: () => { refreshed.codex++; } } as unknown as ObserverCtx['codexLimits'],
    signins: { claudeKey: () => (ownClaudeKey ? 'own-key' : undefined) } as unknown as ObserverCtx['signins'],
  };
  const ctx = new Proxy(allowed, {
    get(t, k) {
      if (typeof k === 'string' && !(k in t)) throw new Error(`route touched ctx.${k}`);
      return (t as any)[k];
    },
  });
  return { ctx, refreshed };
}

/** A fake SSE request/response pair; `frames()` parses what was written. */
function sse(query = '') {
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), {
    status: 0, headers: {} as Record<string, string>, body: '',
    writeHead(s: number, h: Record<string, string>) { this.status = s; this.headers = h; return this; },
    write(chunk: string) { this.body += chunk; return true; },
  });
  const url = new URL(`http://x${OBSERVER_PATH}${query}`);
  const frames = () =>
    res.body.split('\n\n').filter((b) => b.startsWith('event:')).map((b) => {
      const [ev, data] = b.split('\n');
      return { event: ev.slice(7), data: JSON.parse(data.slice(6)) };
    });
  return { req, res, url, frames };
}

function connect(ctx: ObserverCtx, query = '', session = {}) {
  const s = sse(query);
  handleObserver(ctx, { req: s.req, res: s.res, url: s.url, path: OBSERVER_PATH, session } as any);
  return s;
}

// ── The whitelist ──────────────────────────────────────────────────────────────

test('only whitelisted worker and task fields are kept: no prompt, summary, terminal, path, session, usage or credential', () => {
  const o = new Observer(500, 'e1');
  o.see('floor-a', { t: 'worker.update', worker: worker() });
  o.see('floor-a', { t: 'queue', state: { tasks: [task()], maxWorkers: 1 } });
  o.see('floor-a', { t: 'term.data', workerId: 'w1', data: `${SECRET} terminal` } as any);
  o.see('floor-a', { t: 'screen', workerId: 'w1', cols: 1, rows: 1, lines: { 0: [[SECRET, 0, 0, 0]] }, full: true, cursor: [0, 0] } as any);
  const s = o.snapshot();
  const everything = JSON.stringify([s, o.since('e1', 0)]);
  assert.equal(everything.includes(SECRET), false, 'no sentinel anywhere in the snapshot or the log');
  assert.deepEqual(Object.keys(s.workers[0]).sort(), [
    'checklist', 'createdAt', 'exitCode', 'floor', 'id', 'lastSaid', 'name', 'paused', 'pr', 'provider', 'role', 'status', 'taskName', 'waitingSince', 'workingSince',
  ]);
  assert.deepEqual(s.tasks, [{ id: 't1', floor: 'floor-a', status: 'running', workerId: 'w1', title: 'Plan the board', pr: 1 }]);
  assert.equal(s.workers[0].taskName, 'Board columns', 'the task name only (Stage 3, owner decision A), never its summary');
  assert.equal(s.workers[0].pr, 1, 'the number only, never the URL');
  assert.equal(s.workers[0].lastSaid, null, 'nobody watching and no sync: nothing read');
  assert.equal(s.seq, 2, 'terminal and screen messages are not observed at all');
});

test('plain shells are not observed; limits keep only windows and time (no plan name)', () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'worker.update', worker: worker({ kind: 'shell' }) });
  assert.equal(o.snapshot().workers.length, 0);
  o.setLimits('claude', { plan: SECRET, windows: [{ label: '5h session', pct: 34, resetsAt: 9 }], at: 5 });
  o.setLimits('claude', { plan: SECRET, windows: [{ label: '5h session', pct: 34, resetsAt: 9 }], at: 5 });
  assert.deepEqual(o.snapshot().limits.claude, { windows: [{ label: '5h session', pct: 34, resetsAt: 9 }], at: 5 });
  assert.equal(o.snapshot().seq, 1, 'an unchanged reading is not a new event');
  o.setLimits('codex', { windows: [], at: 0 });
  assert.equal(o.snapshot().limits.codex, null, 'never read: unknown, not 0%');
});

// ── Ordering and resume ─────────────────────────────────────────────────────────

test('events are numbered +1 per change; resume returns exactly the missed ones; trimmed or foreign gets null', () => {
  const o = new Observer(3, 'e1');
  for (const status of ['starting', 'working', 'needs_input', 'done', 'idle'] as const) o.see('f', { t: 'worker.update', worker: worker({ status }) });
  o.see('f', { t: 'worker.update', worker: worker({ status: 'idle' }) }); // no change: no event
  assert.equal(o.snapshot().seq, 5);
  assert.deepEqual(o.since('e1', 3)!.map((e) => e.seq), [4, 5]);
  assert.deepEqual(o.since('e1', 5), []);
  assert.equal(o.since('e1', 1), null, 'trimmed');
  assert.equal(o.since('other', 4), null, 'another epoch');
  assert.equal(o.since('e1', 9), null, 'ahead of the feed');
  o.see('f', { t: 'worker.remove', workerId: 'w1' });
  assert.equal(o.snapshot().workers.length, 0);
  // What it hands out is a copy.
  const snap = o.snapshot();
  snap.workers.push({} as any);
  assert.equal(o.snapshot().workers.length, 0);
});

test('sync() learns workers that never changed, drops vanished ones, and reads nothing but the name, the lists and the two reads', () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'worker.update', worker: worker({ id: 'gone' }) });
  const touched: string[] = [];
  o.sync([guardedFloor('f', [worker({ id: 'w1' }), worker({ id: 'sh', kind: 'shell' })], [task()], touched)]);
  assert.deepEqual(o.snapshot().workers.map((w) => w.id), ['w1']);
  assert.deepEqual([...new Set(touched)].sort(), [
    'floor.def', 'floor.github', 'floor.id', 'floor.meetings', 'floor.qa', 'floor.queue', 'floor.workers', 'icathos.checklist', 'icathos.lastSaid', 'meetings.state', 'qa.state', 'queue.state', 'workers.icathos', 'workers.list',
  ]);
});

// ── The route ───────────────────────────────────────────────────────────────────

test('connect: a snapshot, then live events; no wake, arrival, join or broadcast; disconnect unsubscribes', () => {
  const o = new Observer(500, 'e1');
  const touched: string[] = [];
  const { ctx, refreshed } = guardedCtx(o, [guardedFloor('f', [worker()], [task()], touched)]);
  const c = connect(ctx);
  assert.equal(c.res.status, 200);
  assert.match(c.res.headers['content-type'], /^text\/event-stream/);
  assert.equal(c.res.headers['cache-control'], 'no-store');
  const [first] = c.frames();
  assert.equal(first.event, 'snapshot');
  assert.equal(first.data.workers[0].id, 'w1');
  assert.equal(o.watching(), true);
  assert.deepEqual(refreshed, { claude: 1, codex: 1 }, 'limits asked to refresh (each reader rate-limits itself)');

  o.see('f', { t: 'worker.update', worker: worker({ status: 'done' }) });
  const last = c.frames().at(-1)!;
  assert.equal(last.event, 'events');
  assert.equal(last.data[0].event.worker.status, 'done');

  c.req.emit('close');
  assert.equal(o.watching(), false, 'the reader is gone; limit polls stop');
  assert.ok(touched.every((t) => /^(floor\.(id|def|workers|queue|meetings|qa|github)|workers\.(list|icathos)|icathos\.(lastSaid|checklist)|(queue|meetings|qa)\.state|github\.extras)$/.test(t)), touched.join());
  assert.equal(c.res.body.includes(SECRET), false);
});

test('reconnect with resume gets only the missed events, still without touching anything else', () => {
  const o = new Observer(500, 'e1');
  const live = [worker()]; // the floor's own list, kept in step with what the tap reports
  const floor = guardedFloor('f', live, []);
  const { ctx } = guardedCtx(o, [floor]);
  const first = connect(ctx);
  const at = first.frames()[0].data.seq;
  first.req.emit('close');
  live[0] = worker({ status: 'needs_input' });
  o.see('f', { t: 'worker.update', worker: live[0] });
  const again = connect(ctx, `?resume=e1:${at}`);
  const [frame] = again.frames();
  assert.equal(frame.event, 'events');
  assert.deepEqual(frame.data.map((e: any) => e.seq), [at + 1]);
  // A restarted office (other epoch), a trimmed log or junk: a snapshot instead.
  for (const q of ['?resume=old-epoch:3', '?resume=e1:999', '?resume=%3Cscript%3E', '']) {
    assert.equal(connect(ctx, q).frames()[0].event, 'snapshot', q);
  }
  assert.equal(o.watching(), true);
});

test("a reader on an account with its own Claude sign-in never gets the office's Claude plan", () => {
  const o = new Observer(500, 'e1');
  o.setLimits('claude', { windows: [{ label: 'Week', pct: 50 }], at: 7 });
  o.setLimits('codex', { windows: [{ label: 'Week', pct: 20 }], at: 7 });
  const { ctx } = guardedCtx(o, [], true);
  const c = connect(ctx, '', { account: { id: 'acct-1' } });
  const [snap] = c.frames();
  assert.equal(snap.data.limits.claude, null);
  assert.equal(snap.data.limits.codex.windows[0].pct, 20);
  o.setLimits('claude', { windows: [{ label: 'Week', pct: 60 }], at: 8 });
  assert.equal(c.frames().at(-1)!.data[0].event.limits, null);
  // The office's own readers (no account, or no own sign-in) do see it.
  const { ctx: shared } = guardedCtx(o, [], false);
  assert.equal(connect(shared).frames()[0].data.limits.claude.windows[0].pct, 60);
});

test('the route is GET-only behind the session check; no other observer route exists; resume is strictly parsed', async () => {
  assert.equal(observerRoutes.feed.method, 'GET');
  assert.equal(observerRoutes.feed.auth, 'session');
  assert.equal(observerRoutes.feed.path, '/api/observer');
  assert.deepEqual(Object.keys(observerRoutes), ['feed']);
  const { routes } = await import('../../../src/server/http/routes/index.js');
  const ours = routes.filter((r: any) => (r.path ?? r.prefix ?? '') !== '/' && String(r.path ?? r.prefix).startsWith('/api/observer'));
  assert.equal(ours.length, 1);
  assert.equal(ours[0], observerRoutes.feed);
  const firstSession = routes.findIndex((r: any) => r.auth === 'session');
  assert.ok(routes.indexOf(observerRoutes.feed) >= firstSession, 'listed among the signed-in routes');
  assert.deepEqual(parseResume('ab12:7'), { epoch: 'ab12', seq: 7 });
  for (const bad of [null, '', 'ab12', 'ab12:-1', 'a b:1', 'ab12:1e9', `${'x'.repeat(65)}:1`]) assert.equal(parseResume(bad), null, String(bad));
});

test('source checks: the feed and route never wake, arrive, join, broadcast, take commands or read credentials', () => {
  const files = { observer: src('src/server/observer.ts'), route: src('src/server/http/routes/observer.ts') };
  for (const [name, text] of Object.entries(files)) {
    for (const banned of ['wakeAll', 'arrived(', 'arrivalFloor', 'peer.join', 'broadcast(', 'toFloor(', 'sendTo(', 'clients', "'POST'", 'readFile', 'auth.json', 'process.env', 'spawn(']) {
      assert.equal(text.includes(banned), false, `${name} mentions ${banned}`);
    }
  }
  // The tap is exactly one line in office/floors.ts, after the normal send.
  const floors = src('src/server/office/floors.ts');
  assert.equal((floors.match(/observer/g) ?? []).length, 1);
  assert.match(floors, /emit: \(floor, msg, droppable\) => \(ctx\.toFloor\(floor, msg, droppable\), ctx\.observer\.see\(floor\.id, msg\)\),/);
  // The Codex reader polls only while Icathos watches.
  assert.match(src('src/server/office/services.ts'), /wanted: \(\) => observer\.watching\(\),/);
});
