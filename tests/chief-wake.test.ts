import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChiefWake, ChiefWaker, MAX_WAIT_MS, QUICK_TURN_MS, START_WAKE_GAP_MS, START_WAKE_MS, StartWakes, WAKE_AFTER_MS, WAKE_PROMPT, WAKE_TICK_MS, openWork, shouldWake, type WakeFloor, type WakeTarget } from '../src/server/chief-wake.js';
import { BOOT_HINT, claude } from '../src/server/providers/claude.js';
import type { WorkerHandle } from '../src/server/workers/types.js';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';

const MIN = 60_000;

function worker(id: string, status: WorkerStatus = 'done', more: Partial<WorkerInfo> = {}): WorkerInfo {
  return { id, kind: 'agent', deskId: 'desk-1', name: id, color: '#fff', status, acked: false, createdBy: 'test', createdAt: 0, cols: 80, rows: 24, viewers: [], ...more };
}
const chief = (status: WorkerStatus = 'done', more: Partial<WorkerInfo> = {}) => worker('chief', status, { role: 'chief-of-staff', name: 'Galexii Chief', ...more });

type TestFloor = WakeFloor & { list: WorkerInfo[]; open: boolean; held: boolean; refuse?: string; typed: { id: string; text: string; stillMay: () => boolean }[]; notes: string[] };

/** A floor for the waker: its workers, whether work is open and usage holds, and what it typed and said. */
function floor(workers: WorkerInfo[], open = true, held = false): TestFloor {
  const f: TestFloor = {
    list: workers,
    open,
    held,
    typed: [],
    notes: [],
    workers: () => f.list,
    openWork: () => f.open,
    limited: () => f.held,
    prompt: (id, text, stillMay) => {
      if (f.refuse) return f.refuse;
      f.typed.push({ id, text, stillMay });
      return undefined;
    },
    note: (text) => f.notes.push(text),
  };
  return f;
}

/** A waker over some floors, the named Chief `target` (null: off), and a hand-turned clock. */
function waker(floors: Record<string, TestFloor>, target: WakeTarget | null = { floor: 'a', worker: 'chief', name: 'Boss' }, starts?: Pick<StartWakes, 'recent' | 'note'>, from = 1_000_000) {
  const clock = { now: from, target };
  const w = new ChiefWaker({ target: () => clock.target, floor: (id) => floors[id], starts, now: () => clock.now });
  const run = (ms: number) => {
    const woke: string[] = [];
    for (let t = 0; t < ms; t += WAKE_TICK_MS) {
      clock.now += WAKE_TICK_MS;
      const id = w.tick();
      if (id) woke.push(id);
    }
    return woke;
  };
  return { w, clock, run };
}

test('the named Chief, at rest with work open on its floor, is woken after 10 to 15 minutes with the wake prompt', () => {
  assert.equal(WAKE_PROMPT, 'Read issue #26 and continue');
  assert.ok(WAKE_AFTER_MS >= 10 * MIN && WAKE_AFTER_MS + WAKE_TICK_MS <= 15 * MIN);
  const a = floor([chief(), worker('dev', 'working')]);
  const { run } = waker({ a });
  assert.deepEqual(run(WAKE_AFTER_MS), []); // the first look starts the wait
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
  assert.deepEqual(a.typed.map((t) => [t.id, t.text]), [['chief', WAKE_PROMPT]]);
  assert.match(a.notes[0], /Sent Galexii Chief/);
});

test('two floors: only the named Chief is ever woken, and only for open work on its own floor', () => {
  // Floor b has a chief of staff too, and open work; floor a, the named Chief's, has none yet.
  const otherChief = worker('other', 'done', { role: 'chief-of-staff', name: 'Other Chief' });
  const engineering = worker('eng', 'done', { role: 'engineering-chief' });
  const a = floor([engineering, chief()], false);
  const b = floor([otherChief, worker('dev', 'working')], true);
  const { run } = waker({ a, b });
  assert.deepEqual(run(60 * MIN), [], "another floor's open work wakes nobody");
  assert.deepEqual(b.typed, []);
  // Work opens on the named Chief's floor: it alone is woken; the engineering chief beside it isn't.
  a.open = true;
  const woke = run(WAKE_AFTER_MS + WAKE_TICK_MS);
  assert.deepEqual(woke, ['chief']);
  assert.deepEqual(a.typed.map((t) => t.id), ['chief']);
  assert.deepEqual(b.typed, []);
});

test('a Chief named on another floor is the one woken there, and nobody on this floor', () => {
  const a = floor([chief()]);
  const b = floor([worker('other', 'done', { name: 'Other Chief' })]);
  const { run } = waker({ a, b }, { floor: 'b', worker: 'other', name: 'Other Chief' });
  assert.deepEqual(run(WAKE_AFTER_MS + WAKE_TICK_MS), ['other']);
  assert.deepEqual(a.typed, []);
});

test('off, nobody named, the named worker gone or not an agent: nothing is typed anywhere', () => {
  const a = floor([chief(), worker('sh', 'done', { kind: 'shell' })]);
  assert.deepEqual(waker({ a }, null).run(30 * MIN), []);
  assert.deepEqual(waker({ a }, { floor: 'a', worker: 'nobody', name: 'x' }).run(30 * MIN), []);
  assert.deepEqual(waker({ a }, { floor: 'a', worker: 'sh', name: 'sh' }).run(30 * MIN), []);
  assert.deepEqual(waker({ a }, { floor: 'closed', worker: 'chief', name: 'x' }).run(30 * MIN), []);
  assert.deepEqual(a.typed, []);
});

test('a Chief that is busy, paused or at the meeting table is never woken', () => {
  for (const c of [chief('working'), chief('needs_input'), chief('starting'), chief('exited'), chief('offline'), chief('done', { paused: { by: 'Sky', at: 0 } }), chief('done', { meeting: 'm1' })]) {
    assert.deepEqual(waker({ a: floor([c]) }).run(30 * MIN), [], `${c.status} ${c.paused ? 'paused' : ''}${c.meeting ? 'meeting' : ''}`);
  }
});

test('no open work, or usage that holds, keeps the Chief at rest', () => {
  assert.deepEqual(waker({ a: floor([chief()], false) }).run(30 * MIN), []);
  assert.deepEqual(waker({ a: floor([chief()], true, true) }).run(30 * MIN), []);
});

test('back-off: wake after wake that finds nothing to do doubles the wait, up to an hour', () => {
  assert.ok(QUICK_TURN_MS >= MIN && MAX_WAIT_MS === 60 * MIN);
  const c = chief('done', { workedMs: 0 });
  const { run } = waker({ a: floor([c]) });
  // Every wake ends with the Chief doing nothing (its worked time never grows): 12, 24, 48, 60, 60… minutes.
  const woke = run(180 * MIN).length;
  assert.ok(woke >= 3 && woke <= 5, `woken ${woke} times in 3 hours of nothing to do (15 without back-off)`);
});

test('back-off resets: a wake that leads to real work, or someone typing to the Chief, brings the wait back to 12 minutes', () => {
  const c = chief('done', { workedMs: 0 });
  const a = floor([c]);
  const { run, clock } = waker({ a });
  run(13 * MIN); // the first wake
  run(30 * MIN); // nothing done: the next comes after a doubled wait, at about 25 minutes
  assert.equal(a.typed.length, 2);
  // The second wake leads to 10 minutes of work: the wait is 12 minutes again.
  c.workedMs = 10 * MIN;
  run(13 * MIN);
  assert.equal(a.typed.length, 3, 'woken 12–13 minutes later, not 48');
  // Someone types to it: the next wait is back at 12 minutes, counted from the typing.
  c.lastInput = { by: 'Sky', at: clock.now };
  run(14 * MIN);
  assert.equal(a.typed.length, 4);
});

test('a turn restarts the wait: a Chief that worked is woken a whole wait after it came back to rest', () => {
  const c = chief();
  const a = floor([c]);
  const { run } = waker({ a });
  run(8 * MIN);
  c.status = 'working';
  run(5 * MIN);
  c.status = 'done';
  assert.deepEqual(run(WAKE_AFTER_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
});

test('someone typing restarts the wait; at the Enter, typing, a busy Chief or the switch turned off stops the wake', () => {
  const c = chief();
  const a = floor([c]);
  const { run, clock } = waker({ a });
  run(10 * MIN);
  c.lastInput = { by: 'Sky', at: clock.now };
  assert.deepEqual(run(WAKE_AFTER_MS - WAKE_TICK_MS), []);
  assert.deepEqual(run(2 * WAKE_TICK_MS), ['chief']);
  const { stillMay } = a.typed[0];
  assert.equal(stillMay(), true);
  c.status = 'working'; // another prompt got in first
  assert.equal(stillMay(), false);
  c.status = 'done';
  c.lastInput = { by: 'Sky', at: clock.now + 1 };
  assert.equal(stillMay(), false);
  c.lastInput = { by: 'Sky', at: clock.now - 1 };
  const t = clock.target;
  clock.target = null;
  assert.equal(stillMay(), false);
  clock.target = t;
});

test('a prompt the terminal refuses is not counted, and is tried again only a whole wait later', () => {
  const a = floor([chief()]);
  a.refuse = 'Worker is not running';
  const { run } = waker({ a });
  assert.deepEqual(run(WAKE_AFTER_MS + WAKE_TICK_MS), []);
  assert.deepEqual(a.notes, []);
  a.refuse = undefined;
  assert.deepEqual(run(WAKE_AFTER_MS - WAKE_TICK_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
});

test('a tick that throws is caught: the office timer it runs on never crashes the office', () => {
  const a = floor([chief()]);
  a.openWork = () => {
    throw new Error('boom');
  };
  const { run } = waker({ a });
  const errors: unknown[] = [];
  const was = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    assert.doesNotThrow(() => run(30 * MIN));
  } finally {
    console.error = was;
  }
  assert.ok(errors.length > 0);
});

// --- After an office start ---------------------------------------------------------------------------------

const CHIEF: WakeTarget = { floor: 'a', worker: 'chief', name: 'Boss' };
/** The record of start wakes, in memory. */
const record = (writable = true) => {
  const sent: number[] = [];
  return { sent, recent: (now: number) => sent.length > 0 && now - sent.at(-1)! < START_WAKE_GAP_MS, note: (now: number) => (writable && sent.push(now), writable) };
};

test('after an office start the Chief is woken once, about 2 minutes after it comes to rest, and then by the usual wait', () => {
  assert.ok(START_WAKE_MS === 2 * MIN && START_WAKE_GAP_MS === 10 * MIN);
  const c = chief('starting', { workedMs: 0 });
  const a = floor([c, worker('dev')]);
  const { run } = waker({ a }, CHIEF, record());
  assert.deepEqual(run(5 * MIN), [], 'still starting');
  c.status = 'idle';
  assert.deepEqual(run(START_WAKE_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
  assert.deepEqual(a.typed.map((x) => x.text), [WAKE_PROMPT]);
  // It worked on that: the next is a whole 12 minutes after, as ever.
  c.workedMs = 10 * MIN;
  assert.deepEqual(run(WAKE_AFTER_MS - WAKE_TICK_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
});

test('the wake after a start waits for open work and known usage, and is never sent to a paused Chief or to anyone else', () => {
  const c = chief('done', { paused: { by: 'Ann', at: 0 } });
  const a = floor([c, worker('dev')], false, true);
  const { run } = waker({ a }, CHIEF, record());
  assert.deepEqual(run(5 * MIN), [], 'paused');
  c.paused = undefined;
  assert.deepEqual(run(4 * MIN), [], 'no open work');
  a.open = true;
  assert.deepEqual(run(2 * MIN), [], 'usage unknown');
  a.held = false;
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
  assert.deepEqual(a.typed.map((x) => x.id), ['chief']);
});

test('a person typing to the Chief after the start gets the usual wait; typing from before it, or another worker, changes nothing', () => {
  const c = chief('done', { lastInput: { by: 'Ann', at: 999_999 } });
  const { run, clock } = waker({ a: floor([c]) }, CHIEF, record());
  run(2 * MIN);
  c.lastInput = { by: 'Ann', at: clock.now };
  assert.deepEqual(run(WAKE_AFTER_MS - WAKE_TICK_MS), []);
  assert.deepEqual(run(WAKE_TICK_MS), ['chief']);
  const before = waker({ a: floor([chief('done', { lastInput: { by: 'Ann', at: 999_999 } })]) }, CHIEF, record());
  assert.deepEqual(before.run(3 * MIN), ['chief']);
  const told = chief();
  const other = waker({ a: floor([told]) }, CHIEF, record());
  other.run(MIN);
  told.lastInput = { by: 'dev', at: other.clock.now, worker: true };
  assert.deepEqual(other.run(2 * MIN), ['chief']);
});

test('switched on, or another Chief named, while the office runs: the usual wait, no wake after a start', () => {
  const late = waker({ a: floor([chief()]) }, null, record());
  late.run(MIN);
  late.clock.target = CHIEF;
  assert.deepEqual(late.run(WAKE_AFTER_MS), []);
  assert.deepEqual(late.run(WAKE_TICK_MS), ['chief']);
  const moved = waker({ a: floor([chief(), worker('other')]) }, CHIEF, record());
  moved.run(MIN);
  moved.clock.target = { floor: 'a', worker: 'other', name: 'other' };
  assert.deepEqual(moved.run(MIN), []);
  moved.clock.target = CHIEF;
  assert.deepEqual(moved.run(WAKE_AFTER_MS), []);
  assert.deepEqual(moved.run(WAKE_TICK_MS), ['chief']);
});

test('an office that starts again within 10 minutes of that wake does not send it again; one that crashed before it still does', () => {
  const starts = record();
  const boot = (from: number) => waker({ a: floor([chief()]) }, CHIEF, starts, from);
  const one = boot(0);
  assert.deepEqual(one.run(MIN), []);
  const two = boot(one.clock.now);
  assert.deepEqual(two.run(3 * MIN), ['chief'], 'the first start crashed before sending any');
  const sent = two.clock.now;
  for (const from of [sent + MIN, sent + 9 * MIN]) assert.deepEqual(boot(from).run(WAKE_AFTER_MS), []);
  assert.deepEqual(boot(sent + START_WAKE_GAP_MS).run(3 * MIN), ['chief']);
});

test('a start wake that cannot be noted is left to the usual wait; one the terminal refuses is tried again', () => {
  const a = floor([chief()]);
  const unkept = waker({ a }, CHIEF, record(false));
  assert.deepEqual(unkept.run(WAKE_AFTER_MS), []);
  assert.deepEqual(unkept.run(WAKE_TICK_MS), ['chief']);
  const b = floor([chief()]);
  b.refuse = 'Worker is not running';
  const refused = waker({ a: b }, CHIEF, record());
  assert.deepEqual(refused.run(3 * MIN), []);
  b.refuse = undefined;
  assert.deepEqual(refused.run(2 * MIN), ['chief']);
});

test('when the last start wake was sent is kept on disk', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chief-start-'));
  try {
    const now = 100 * MIN;
    assert.equal(new StartWakes(dir).recent(now), false);
    assert.equal(new StartWakes(dir).note(now), true);
    const again = new StartWakes(dir);
    assert.deepEqual([now, now + START_WAKE_GAP_MS - 1, now + START_WAKE_GAP_MS, now - 1].map((x) => again.recent(x)), [true, true, false, false]);
    writeFileSync(path.join(dir, 'chief-wake-start.json'), 'not json');
    assert.equal(again.recent(now), false);
    assert.equal(new StartWakes(path.join(dir, 'gone')).note(now), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shouldWake says why not', () => {
  const now = 100 * MIN;
  assert.deepEqual(shouldWake(chief('working'), 0, true, false, now), { wake: false, why: 'busy' });
  assert.deepEqual(shouldWake(chief(), 0, false, false, now), { wake: false, why: 'no open work' });
  assert.deepEqual(shouldWake(chief(), 0, true, true, now), { wake: false, why: 'usage limit' });
  assert.deepEqual(shouldWake(chief(), now - MIN, true, false, now), { wake: false, why: 'resting' });
  assert.deepEqual(shouldWake(chief(), now - WAKE_AFTER_MS, true, false, now), { wake: true });
});

test('open work: an open or draft pull request, a task not done, or a worker other than the Chief busy', () => {
  const c = chief();
  assert.equal(openWork([], [], [c], 'chief'), false);
  assert.equal(openWork([{ state: 'MERGED' }, { state: 'CLOSED' }], [{ status: 'done' }], [c, worker('d', 'done')], 'chief'), false);
  assert.equal(openWork([{ state: 'OPEN' }], [], [c], 'chief'), true);
  assert.equal(openWork([{ state: 'DRAFT' }], [], [c], 'chief'), true);
  assert.equal(openWork([], [{ status: 'queued' }], [c], 'chief'), true);
  assert.equal(openWork([], [], [c, worker('d', 'working')], 'chief'), true);
  // The Chief's own turn isn't open work.
  assert.equal(openWork([], [], [chief('working')], 'chief'), false);
});

test('the setting is off with nobody named until an admin picks a Chief, and is kept across restarts', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chief-wake-'));
  try {
    const states: unknown[] = [];
    const s = new ChiefWake(dir, (state) => states.push(state));
    assert.equal(s.on, false);
    assert.equal(s.target(), null);
    assert.deepEqual(s.state(), { on: false });
    s.set({ floor: 'ao-hq-001', worker: '9cd58cb6f385', name: 'Galexii Chief' }, 'Sky');
    assert.equal(states.length, 1);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'chief-wake.json'), 'utf8')).worker, '9cd58cb6f385');
    const again = new ChiefWake(dir, () => {});
    assert.deepEqual(again.target(), { floor: 'ao-hq-001', worker: '9cd58cb6f385', name: 'Galexii Chief' });
    assert.equal(again.state().by, 'Sky');
    again.set(null, 'Sky');
    assert.equal(new ChiefWake(dir, () => {}).on, false);
    // A file that says on but names nobody (an older one) is off.
    writeFileSync(path.join(dir, 'chief-wake.json'), JSON.stringify({ on: true, by: 'x', at: 1 }));
    assert.equal(new ChiefWake(dir, () => {}).on, false);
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
