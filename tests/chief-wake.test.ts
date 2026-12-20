import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChiefWake, ChiefWaker, WAKE_AFTER_MS, WAKE_PROMPT, WAKE_TICK_MS, chiefsOf, openWork, shouldWake, type WakeFloor } from '../src/server/chief-wake.js';
import { BOOT_HINT, claude } from '../src/server/providers/claude.js';
import type { WorkerHandle } from '../src/server/workers/types.js';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';

const MIN = 60_000;

function worker(id: string, status: WorkerStatus = 'done', more: Partial<WorkerInfo> = {}): WorkerInfo {
  return { id, kind: 'agent', deskId: 'desk-1', name: id, color: '#fff', status, acked: false, createdBy: 'test', createdAt: 0, cols: 80, rows: 24, viewers: [], ...more };
}
const chief = (status: WorkerStatus = 'done', more: Partial<WorkerInfo> = {}) => worker('chief', status, { role: 'chief-of-staff', name: 'Galexii Chief', ...more });

/** A floor for the waker: its workers, whether work is open and usage holds, and what it typed and said. */
function floor(workers: WorkerInfo[], open = true, limited = false) {
  const typed: { id: string; text: string; stillMay: () => boolean }[] = [];
  const notes: string[] = [];
  const f: WakeFloor & { typed: typeof typed; notes: string[]; list: WorkerInfo[]; refuse?: string } = {
    id: 'floor-1',
    list: workers,
    workers: () => f.list,
    openWork: () => open,
    limited: () => limited,
    prompt: (id, text, stillMay) => {
      if (f.refuse) return f.refuse;
      typed.push({ id, text, stillMay });
      return undefined;
    },
    note: (text) => notes.push(text),
    typed,
    notes,
  };
  return f;
}

/** A waker over one floor with a hand-turned clock. */
function waker(f: WakeFloor, on = true) {
  const clock = { now: 1_000_000, on };
  const w = new ChiefWaker({ on: () => clock.on, floors: () => [f], now: () => clock.now });
  const run = (ms: number) => {
    const woke: string[] = [];
    for (let t = 0; t < ms; t += WAKE_TICK_MS) {
      clock.now += WAKE_TICK_MS;
      woke.push(...w.tick());
    }
    return woke;
  };
  return { w, clock, run };
}

test('a Chief at rest with work open is woken after 10 to 15 minutes, with the wake prompt, and told to the floor', () => {
  assert.equal(WAKE_PROMPT, 'Read issue #26 and continue');
  assert.ok(WAKE_AFTER_MS >= 10 * MIN && WAKE_AFTER_MS + WAKE_TICK_MS <= 15 * MIN);
  const f = floor([chief(), worker('dev', 'working')]);
  const { run } = waker(f);
  assert.deepEqual(run(WAKE_AFTER_MS), []); // the first look starts the wait
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
  assert.deepEqual(f.typed.map((t) => [t.id, t.text]), [['chief', WAKE_PROMPT]]);
  assert.match(f.notes[0], /Woke Galexii Chief/);
});

test('a Chief that stays at rest is woken again once per wait, not every tick', () => {
  const f = floor([chief()]);
  const { run } = waker(f);
  const woke = run(40 * MIN);
  assert.equal(woke.length, 3, `woken ${woke.length} times in 40 minutes`);
});

test('a Chief that is busy, paused, at the meeting table or not a Chief is never woken', () => {
  for (const w of [chief('working'), chief('needs_input'), chief('starting'), chief('exited'), chief('offline'), chief('done', { paused: { by: 'Sky', at: 0 } }), chief('done', { meeting: 'm1' }), worker('dev', 'done', { role: 'developer' }), worker('shell', 'done', { kind: 'shell', role: 'chief-of-staff' })]) {
    const f = floor([w]);
    assert.deepEqual(waker(f).run(30 * MIN), [], `${w.id} ${w.status} ${w.role}`);
  }
  // An engineering chief counts too.
  assert.deepEqual(chiefsOf([worker('e', 'done', { role: 'engineering-chief' }), worker('d', 'done', { role: 'developer' })]).map((w) => w.id), ['e']);
});

test('no open work, or usage that holds, keeps the Chief at rest', () => {
  assert.deepEqual(waker(floor([chief()], false)).run(30 * MIN), []);
  assert.deepEqual(waker(floor([chief()], true, true)).run(30 * MIN), []);
});

test('a turn restarts the wait: a Chief that worked is woken a whole wait after it came back to rest', () => {
  const c = chief();
  const f = floor([c]);
  const { run } = waker(f);
  run(8 * MIN);
  c.status = 'working';
  run(5 * MIN);
  c.status = 'done';
  assert.deepEqual(run(WAKE_AFTER_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
});

test('someone typing to the Chief restarts the wait, and typing at the Enter stops the wake from submitting', () => {
  const c = chief();
  const f = floor([c]);
  const { run, clock } = waker(f);
  run(10 * MIN);
  c.lastInput = { by: 'Sky', at: clock.now };
  assert.deepEqual(run(WAKE_AFTER_MS - WAKE_TICK_MS), []);
  assert.deepEqual(run(2 * WAKE_TICK_MS), ['chief']);
  const { stillMay } = f.typed[0];
  assert.equal(stillMay(), true);
  c.lastInput = { by: 'Sky', at: clock.now + 1 };
  assert.equal(stillMay(), false);
});

test('off: nothing is woken, and turning it on starts the wait over', () => {
  const f = floor([chief()]);
  const { run, clock } = waker(f, false);
  assert.deepEqual(run(30 * MIN), []);
  clock.on = true;
  assert.deepEqual(run(WAKE_AFTER_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
});

test('a prompt the terminal refuses is not counted, and is tried again only a whole wait later', () => {
  const f = floor([chief()]);
  f.refuse = 'Worker is not running';
  const { run } = waker(f);
  assert.deepEqual(run(WAKE_AFTER_MS + WAKE_TICK_MS), []);
  assert.deepEqual(f.notes, []);
  f.refuse = undefined;
  assert.deepEqual(run(WAKE_AFTER_MS - WAKE_TICK_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
});

test('shouldWake says why not', () => {
  const now = 100 * MIN;
  assert.deepEqual(shouldWake(chief('working'), 0, true, false, now), { wake: false, why: 'busy' });
  assert.deepEqual(shouldWake(chief(), 0, false, false, now), { wake: false, why: 'no open work' });
  assert.deepEqual(shouldWake(chief(), 0, true, true, now), { wake: false, why: 'usage limit' });
  assert.deepEqual(shouldWake(chief(), now - MIN, true, false, now), { wake: false, why: 'resting' });
  assert.deepEqual(shouldWake(chief(), now - WAKE_AFTER_MS, true, false, now), { wake: true });
});

test('open work: an open or draft pull request, a task not done, or another worker busy', () => {
  const c = chief();
  assert.equal(openWork([], [], [c]), false);
  assert.equal(openWork([{ state: 'MERGED' }, { state: 'CLOSED' }], [{ status: 'done' }], [c, worker('d', 'done')]), false);
  assert.equal(openWork([{ state: 'OPEN' }], [], [c]), true);
  assert.equal(openWork([{ state: 'DRAFT' }], [], [c]), true);
  assert.equal(openWork([], [{ status: 'queued' }], [c]), true);
  assert.equal(openWork([], [], [c, worker('d', 'working')]), true);
  // The Chief's own turn isn't open work.
  assert.equal(openWork([], [], [chief('working')]), false);
});

test('the setting is off until someone turns it on, and is kept across restarts', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chief-wake-'));
  try {
    const states: unknown[] = [];
    const s = new ChiefWake(dir, (state) => states.push(state));
    assert.equal(s.on, false);
    assert.deepEqual(s.state(), { on: false });
    s.set(true, 'Sky');
    assert.equal(states.length, 1);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'chief-wake.json'), 'utf8')).on, true);
    const again = new ChiefWake(dir, () => {});
    assert.equal(again.on, true);
    assert.equal(again.state().by, 'Sky');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A Claude worker's handle, as its hooks see it. */
function handle(info: WorkerInfo, bootBlocked: boolean) {
  const h = {
    info,
    state: undefined,
    running: true,
    bootBlocked,
    leftNeedsInputAt: 0,
    failStreak: 0,
    tracker: {} as WorkerHandle['tracker'],
    setStatus: (s: WorkerStatus) => {
      info.status = s;
    },
    emit: () => {},
    persist: () => {},
    notePrompt: () => {},
    noteTool: () => {},
    notePr: () => {},
    clearTask: () => {},
    scheduleScan: () => {},
    prompt: () => undefined,
  };
  return h as WorkerHandle;
}

test('a Claude worker flagged as stuck on a setup prompt loses that line once its session starts', () => {
  // The boot timer's flag: 12 s without SessionStart (a slow resume after a restart).
  const info = worker('slow', 'needs_input', { provider: 'claude', activity: BOOT_HINT });
  const h = handle(info, true);
  assert.equal(claude.bootHint, BOOT_HINT);
  claude.hook!.handle(h, 'SessionStart', { session_id: 's1', source: 'resume' });
  assert.equal(info.status, 'idle');
  assert.equal(h.bootBlocked, false);
  assert.equal(info.activity, undefined);
});

test('a session starting on time keeps what the desk last did', () => {
  const info = worker('quick', 'starting', { provider: 'claude', activity: 'Bash: npm test' });
  claude.hook!.handle(handle(info, false), 'SessionStart', { session_id: 's2', source: 'resume' });
  assert.equal(info.status, 'idle');
  assert.equal(info.activity, 'Bash: npm test');
});
