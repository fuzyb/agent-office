import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SwapRecord } from '../src/server/auto-swap.js';
import { BY_HAND_MS, DOWN_MS, HELD_MS, MAX_TRIES, REPLACE_MS, STEADY_MS, UP_MS, WAITS } from '../src/server/chief-rescue.js';
import { WAKE_PROMPT } from '../src/server/chief-wake.js';
import { HOUR_MS, READY_MS, SWAP_TICK_MS } from '../src/server/swap-runner.js';
import { PtyHost, endCode, type Pty, type PtyExit, type SpawnOpts } from '../src/server/ptys.js';
import { Ledger } from '../src/server/usage.js';
import { WorkerManager, type WorkerEvents } from '../src/server/workers.js';
import { clockWork } from '../src/server/workers/clock.js';
import type { WorkerInfo } from '../src/shared/protocol.js';
import { MIN, T0, office, worker } from './support/swap-office.js';

type Office = ReturnType<typeof office>;
type T = Parameters<typeof office>[0];
const TICK = SWAP_TICK_MS;
/** From stopping until the office does something about it. */
const NOTICED = DOWN_MS + TICK;

/** An office whose Chief has just stopped, and whose resumes fail in the given way. */
function down(t: T, how: 'crashes' | 'silent' | 'refused' | 'works' = 'works', more: Parameters<typeof worker>[2] = {}) {
  const o = office(t, [worker('chief', 10_000, more), worker('desk', 1000)]);
  fails(o, how);
  o.stops('chief');
  return o;
}
function fails(o: Office, how: 'crashes' | 'silent' | 'refused' | 'works') {
  o.onResume = (w) => {
    if (how === 'refused') return void o.stops(w.id, undefined) ?? 'its worktree is gone';
    if (how === 'crashes') o.stops(w.id, 1);
    if (how === 'silent') Object.assign(w, { status: 'needs_input', blocked: true });
    if (how === 'works') w.status = 'working';
  };
}
const ids = (o: Office) => o.workers.map((w) => w.id).sort();
const counts = (o: Office, event: string) => o.events().filter((e) => e === event).length;
/** The same office, started again on the same folder. */
function restarted(t: T, o: Office): Office {
  o.runner.stop();
  const again = office(t, o.workers, { dir: o.dir, chief: o.chief?.worker });
  again.now = o.now;
  return again;
}

// --- 1. Resumed ---------------------------------------------------------------------------------------

test('a stopped Chief with work open is resumed with the wake-up prompt, and nobody is told', async (t) => {
  for (const status of ['exited', 'offline'] as const) {
    const o = down(t);
    o.get('chief').status = status;
    if (status === 'offline') Object.assign(o.get('chief'), { exitCode: undefined, exitedAt: undefined });
    await o.run(DOWN_MS);
    assert.deepEqual(o.resumed, [], 'not at once: someone may be restarting it');
    await o.run(TICK);
    assert.deepEqual(o.resumed, [{ id: 'chief', prompt: WAKE_PROMPT }]);
    assert.equal(o.runner.swapping('chief'), true, 'the wake-up leaves it alone meanwhile');
    await o.run(TICK);
    assert.equal(o.runner.swapping('chief'), false);
    await o.run(HOUR_MS);
    assert.deepEqual(o.events(), ['resuming', 'resumed']);
    assert.deepEqual([o.hires, o.notes, o.alerts, o.outcomes], [[], [], [], []]);
  }
});

test('nothing is done without open work, with usage used up, with auto-swap off, or for anyone but the named Chief', async (t) => {
  const idle = down(t);
  idle.openWork = false;
  const spent = down(t);
  spent.limited = true;
  const off = down(t);
  off.set = { ...off.set, on: false };
  const none = down(t);
  none.chief = null;
  const other = office(t, [worker('chief'), worker('desk', 1000, { role: 'chief-of-staff' })]);
  other.stops('desk');
  for (const o of [idle, spent, off, none, other]) {
    await o.run(HOUR_MS);
    assert.deepEqual(o.did, []);
    assert.deepEqual(o.alerts, []);
  }
  idle.openWork = true;
  await idle.run(TICK);
  assert.equal(idle.resumed.length, 1);
});

// --- 2. Replaced --------------------------------------------------------------------------------------

for (const [how, wait] of [['crashes', TICK], ['silent', UP_MS], ['refused', 0]] as const) {
  test(`a Chief whose resume fails (${how}) is replaced: the wake-up moves once the new one is ready, and only then does the old one go`, async (t) => {
    const o = down(t, how, { model: 'fable', said: { text: 'Done.\nHANDOFF\nPR #7 waits.', at: 1 }, unsaved: '1 uncommitted change', worktree: { path: 'trees/chief', branch: 'chief-1' } as WorkerInfo['worktree'] });
    await o.run(NOTICED);
    if (wait > TICK) {
      await o.run(wait - TICK);
      assert.equal(o.hires.length, 0);
    }
    if (wait) await o.run(TICK);
    assert.equal(o.hires.length, 1);
    assert.match(o.hires[0].prompt, /Brief of chief[\s\S]*PR #7 waits\./);
    assert.match(o.hires[0].prompt, /only READY/);
    assert.equal(o.get('chief-2').model, 'fable');
    await o.run(5 * MIN);
    assert.equal(o.chief?.worker, 'chief');
    assert.ok(o.get('chief'), 'the old one stays until the new one is ready');
    o.says('chief-2', 'READY');
    await o.run(TICK);
    assert.deepEqual(o.did, ['resume chief', 'hire chief-2', 'wake chief-2', 'inherit chief chief-2', 'home chief', 'prompt chief-2']);
    assert.match(o.last('chief-2'), /you're the Chief now\. Read issue #26 and continue\.[\s\S]*1 uncommitted change[\s\S]*trees\/chief[\s\S]*chief-1/);
    assert.deepEqual(o.events(), ['resuming', 'hired', 'swapped']);
    assert.match(o.log().at(-1).reason, /worktree was kept: 1 uncommitted change/);
    assert.deepEqual([o.notes, o.alerts, o.outcomes], [[], [], []], 'a recovery that worked is only in the log');
    assert.deepEqual(new SwapRecord(o.dir).open, []);
  });
}

test('one that came back with an empty conversation is replaced, however it was started, unless a person took it in hand', async (t) => {
  const o = down(t);
  o.get('chief').said = { text: 'PR #9 is mine.', at: 1 };
  o.onResume = (w) => void Object.assign(w, { status: 'idle', forgotAt: o.now, said: undefined });
  await o.run(NOTICED + TICK);
  assert.equal(o.hires.length, 1);
  assert.match(o.hires[0].prompt, /gave no handoff\. The last thing it said was:\n\nPR #9 is mine\./);
  // Started by the office itself, after a restart.
  const p = office(t, [worker('chief', 0, { status: 'idle', forgotAt: 1_699_999_999_000 })]);
  await p.run(TICK);
  assert.equal(p.hires.length, 1);
  const q = office(t, [worker('chief', 0, { status: 'idle', forgotAt: 1_699_999_999_000, lastInput: { by: 'Ada', at: 1_699_999_999_500 } })]);
  await q.run(HOUR_MS);
  assert.deepEqual(q.did, []);
});

test('one that runs again before its replacement is ready stays, and the replacement goes, quietly', async (t) => {
  const o = down(t, 'crashes');
  await o.run(NOTICED + TICK);
  o.get('chief').status = 'working';
  await o.run(TICK);
  assert.deepEqual(ids(o), ['chief', 'desk']);
  assert.equal(o.chief?.worker, 'chief');
  await o.run(HOUR_MS);
  assert.deepEqual([o.alerts, o.notes, o.typed], [[], [], []]);
});

test('a Chief that stops in the middle of its own swap: the fresh one takes over all the same', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  await o.run(TICK);
  o.says('chief', 'HANDOFF\nAll in.');
  await o.run(TICK);
  o.stops('chief');
  await o.run(TICK);
  o.says('chief-2', 'READY');
  await o.run(TICK);
  assert.deepEqual(ids(o), ['chief-2']);
  assert.equal(o.chief?.worker, 'chief-2');
  // If that one never gets ready, the Chief is resumed first, with no notice yet.
  const r = office(t, [worker('chief', 300_000)]);
  await r.run(TICK);
  r.says('chief', 'HANDOFF\nAll in.');
  await r.run(TICK);
  r.stops('chief');
  await r.run(READY_MS + NOTICED + TICK);
  assert.deepEqual(r.did, ['prompt chief', 'hire chief-2', 'home chief-2', 'resume chief']);
  assert.deepEqual(r.alerts, []);
  // Before anyone was hired: the swap ends, and it's resumed.
  const p = office(t, [worker('chief', 300_000)]);
  await p.run(TICK);
  p.stops('chief');
  await p.run(NOTICED + TICK);
  assert.deepEqual(p.did, ['prompt chief', 'resume chief']);
  assert.deepEqual(p.outcomes, []);
});

// --- 3. The notice ------------------------------------------------------------------------------------

test('only when the resume and the replacement both fail is there a notice, once, and once more when the office stops trying', async (t) => {
  const o = down(t, 'crashes');
  await o.run(NOTICED + TICK);
  assert.deepEqual(o.alerts, []);
  await o.run(READY_MS);
  assert.deepEqual(ids(o), ['chief', 'desk'], 'the one that was never ready went home');
  assert.equal(o.chief?.worker, 'chief');
  assert.equal(o.alerts.length, 1);
  assert.match(o.alerts[0], /the Chief chief is down\. .*stopped again \(exit code 1\).*wasn't ready within 10 minutes.*tries again in 5 minutes/);
  assert.equal(o.outcomes.at(-1)!.ok, false);
  await o.run(6 * HOUR_MS);
  assert.equal(o.alerts.length, 2);
  assert.match(o.alerts[1], /has stopped trying/);
});

test('the worker limit stops a replacement, not a resume, and the notice says so', async (t) => {
  const o = down(t, 'crashes');
  o.full = 'The office is at its limit of 4 workers';
  await o.run(NOTICED + TICK);
  assert.deepEqual(o.did, ['resume chief']);
  assert.match(o.alerts[0], /limit of 4 workers/);
  o.full = undefined;
  await o.run(WAITS[0] + 2 * TICK);
  assert.equal(o.hires.length, 1, 'nobody was hired, so the next try may');
});

// --- 4. Safety ----------------------------------------------------------------------------------------

test('a Chief a person stopped is left alone: a clean exit, or someone typing right before', async (t) => {
  const clean = down(t);
  clean.stops('chief', 0);
  const typed = down(t);
  typed.get('chief').lastInput = { by: 'Ada', at: typed.now - BY_HAND_MS + 1 };
  const both = down(t);
  both.stops('chief', 0);
  both.get('chief').lastInput = { by: 'Ada', at: both.now - 1000 };
  const paused = down(t);
  paused.get('chief').paused = { by: 'Ada', at: 1 };
  for (const o of [clean, typed, both, paused]) {
    await o.run(DOWN_MS - TICK);
    assert.deepEqual(o.alerts, [], 'not at once: someone may be restarting it');
    await o.run(3 * HOUR_MS);
    assert.deepEqual(o.did, []);
  }
  // Each sign alone can be wrong, so the owner hears of it, once. Both together are a person's doing.
  assert.deepEqual([clean, typed, both, paused].map((o) => o.alerts.length), [1, 1, 0, 0]);
  assert.match(clean.alerts[0], /quit cleanly.*left it down\. If nobody did, start it at its desk/);
  assert.match(typed.alerts[0], /someone had just typed to it/);
  assert.deepEqual(clean.events(), ['left'], 'said once, in the log');
  // Not a person's doing: typing long before, or another worker's message.
  const long = down(t);
  long.get('chief').lastInput = { by: 'Ada', at: long.now - BY_HAND_MS };
  const told = down(t);
  told.get('chief').lastInput = { by: 'desk', at: told.now - 1000, worker: true };
  // Someone who happens to share a worker's name is still a person.
  const namesake = down(t);
  namesake.get('chief').lastInput = { by: 'desk', at: namesake.now - 1000 };
  await namesake.run(HOUR_MS);
  assert.deepEqual(namesake.did, []);
  for (const o of [long, told]) {
    await o.run(NOTICED);
    assert.equal(o.resumed.length, 1);
  }
});

test('one a person stops while the office is seeing to it is left alone too', async (t) => {
  const o = down(t, 'silent');
  await o.run(NOTICED);
  o.get('chief').lastInput = { by: 'Ada', at: o.now };
  o.stops('chief', 1);
  await o.run(HOUR_MS);
  assert.deepEqual(o.did, ['resume chief']);
  const p = down(t, 'crashes');
  await p.run(NOTICED + TICK);
  p.get('chief').paused = { by: 'Ada', at: p.now };
  await p.run(HOUR_MS);
  assert.deepEqual(ids(p), ['chief', 'desk']);
  assert.deepEqual(p.alerts, []);
  // A run the office started itself that ends cleanly is no person's doing.
  const q = down(t);
  q.onResume = (w) => q.stops(w.id, 0);
  await q.run(NOTICED + TICK);
  assert.equal(q.hires.length, 1);
});

test('a Chief someone starts at its desk after the office marked it failed is well again: not replaced, and left to the wake-up', async (t) => {
  // After the office gave up.
  const o = down(t, 'crashes');
  o.refuseHire = 'no';
  await o.run(8 * HOUR_MS);
  assert.equal(o.alerts.length, 2);
  assert.equal(o.runner.swapping('chief'), false, 'given up on: nobody else is kept from it');
  o.refuseHire = undefined;
  const did = o.did.length;
  const start = (x: Office) => Object.assign(x.get('chief'), { status: 'idle', exitCode: undefined, exitedAt: undefined });
  start(o);
  await o.run(TICK);
  assert.equal(o.runner.swapping('chief'), false);
  await o.run(10 * MIN);
  assert.equal(o.did.length, did);
  o.stops('chief');
  await o.run(NOTICED);
  assert.equal(o.did[did], 'resume chief', 'and looked after from the start');
  // Between two tries.
  const p = down(t, 'crashes');
  p.full = 'full';
  await p.run(NOTICED + TICK);
  p.full = undefined;
  start(p);
  await p.run(HOUR_MS);
  assert.deepEqual([p.hires, p.runner.swapping('chief')], [[], false]);
  // While its replacement reads.
  const q = down(t, 'crashes');
  await q.run(NOTICED + TICK);
  assert.ok(q.get('chief-2'));
  start(q);
  await q.run(TICK);
  assert.deepEqual([ids(q), q.chief?.worker], [['chief', 'desk'], 'chief']);
  // Started, but stuck at a login: that's not well.
  const r = down(t, 'crashes');
  r.refuseHire = 'no';
  await r.run(8 * HOUR_MS);
  r.refuseHire = undefined;
  Object.assign(start(r), { status: 'needs_input', blocked: true });
  await r.run(UP_MS + 2 * TICK);
  assert.equal(r.hires.length, 1);
});

test('a Chief stuck as it starts is replaced, whoever started it: after a restart in the middle of a resume too', async (t) => {
  const o = down(t, 'silent');
  await o.run(NOTICED + TICK);
  const back = restarted(t, o);
  await back.run(UP_MS + TICK);
  assert.equal(back.hires.length, 1);
  back.says('chief-2', 'READY');
  await back.run(TICK);
  assert.deepEqual([ids(back), back.chief?.worker, back.alerts], [['chief-2', 'desk'], 'chief-2', []]);
  // It was never seen to before: the office opened, and it came up at a login, or not at all.
  for (const [more, why] of [[{ status: 'needs_input', blocked: true }, /stuck at a login/], [{ status: 'starting' }, /never finished starting/]] as const) {
    const p = office(t, [worker('chief', 10_000, more), worker('desk')]);
    p.refuseHire = 'no';
    await p.run(UP_MS);
    assert.deepEqual([p.alerts, p.runner.swapping('chief')], [[], false]);
    await p.run(TICK);
    assert.match(p.alerts[0], why);
    p.refuseHire = undefined;
    // Past it by itself: well again.
    Object.assign(p.get('chief'), { status: 'idle', blocked: false });
    await p.run(HOUR_MS);
    assert.deepEqual([p.hires, p.runner.swapping('chief')], [[], false]);
  }
  // Asking something is no hang, and neither is someone signing it in.
  const asks = office(t, [worker('chief', 10_000, { status: 'needs_input' })]);
  await asks.run(HOUR_MS);
  const signing = office(t, [worker('chief', 10_000, { status: 'needs_input', blocked: true })]);
  for (let i = 0; i < 40; i++) {
    signing.get('chief').lastInput = { by: 'Ada', at: signing.now };
    await signing.run(TICK);
  }
  assert.deepEqual([asks.hires, signing.hires], [[], []]);
});

test('an empty Chief whose replacement fails is not tried every tick, and the owner hears of it', async (t) => {
  const o = office(t, [worker('chief', 0, { forgotAt: T0 + 1 }), worker('desk')]);
  let tried = 0;
  o.meanwhile = () => void tried++;
  o.refuseHire = 'no';
  await o.run(HOUR_MS);
  assert.ok(tried >= 3 && tried <= 5, `${tried} tries in an hour`);
  assert.equal(o.alerts.length, 1);
});

test('down with its plan usage unknown: nothing is started, but after an hour the owner hears of it, once', async (t) => {
  const o = office(t, [worker('chief', 10_000, { status: 'needs_input', blocked: true }), worker('desk')]);
  o.limited = true;
  await o.run(HELD_MS);
  assert.deepEqual(o.alerts, []);
  await o.run(12 * HOUR_MS);
  assert.deepEqual(o.did, []);
  assert.equal(o.alerts.length, 1);
  assert.match(o.alerts[0], /stuck at a login.*plan usage is unknown or used up/);
  const p = down(t, 'refused');
  p.onResume = (w) => void p.stops(w.id) ?? 'its worktree /work/someone/x is gone';
  p.full = 'full';
  await p.run(NOTICED);
  p.limited = true;
  await p.run(HELD_MS + MIN);
  assert.match(p.alerts.at(-1)!, /someone.*plan usage/);
  assert.match(p.away.at(-1)!, /it couldn't be resumed\), and.*plan usage/);
});

test('a clock set back does not stop a recovery', async (t) => {
  const o = down(t, 'silent');
  await o.run(NOTICED);
  o.now -= 30 * 24 * HOUR_MS;
  await o.run(UP_MS + 2 * TICK);
  assert.equal(o.hires.length, 1);
  o.now -= 30 * 24 * HOUR_MS;
  await o.run(READY_MS + 2 * TICK);
  assert.equal(o.get('chief-2'), undefined, 'one that never gets ready still has 10 minutes');
});

test('what goes to the team\'s channel holds no folder: git\'s own words stay in the office', async (t) => {
  const o = down(t, 'refused');
  o.onResume = (w) => void o.stops(w.id) ?? 'its worktree C:/work/someone/trees is gone';
  o.refuseHire = "fatal: could not create '/home/someone/trees/x': denied";
  await o.run(NOTICED + TICK);
  assert.match(o.alerts[0], /C:\/work\/someone[\s\S]*\/home\/someone/);
  assert.match(o.away[0], /the Chief chief is down\. Starting it again didn't work \(it couldn't be resumed\), and neither did replacing it \(couldn't hire\)\. The office tries again in 5 minutes/);
  assert.doesNotMatch(o.away[0], /someone|trees/);
});

test('the new Chief is told of the work that was kept, even if the office restarts before it could be', async (t) => {
  const o = down(t, 'crashes', { unsaved: '1 unpushed commit', worktree: { path: 'trees/chief', branch: 'chief-1' } as WorkerInfo['worktree'] });
  await o.run(NOTICED + TICK);
  o.says('chief-2', 'READY');
  o.prompt = (id) => (id === 'chief-2' ? 'not now' : undefined);
  await o.run(TICK);
  assert.equal(o.last('chief-2'), '');
  const back = restarted(t, o);
  await back.run(TICK);
  assert.match(back.last('chief-2'), /you're the Chief now[\s\S]*1 unpushed commit[\s\S]*trees\/chief[\s\S]*chief-1/);
});

test('a process that was killed did not quit cleanly, whatever its exit code says', { skip: process.platform === 'win32' && 'signals are POSIX only' }, async () => {
  const pty = new PtyHost(tmpdir()).spawn({ file: '/bin/sh', args: ['-c', 'kill -9 $$'], cols: 80, rows: 24, cwd: tmpdir(), env: { PATH: process.env.PATH! } });
  const e = await new Promise<PtyExit>((resolve) => pty.onExit(resolve));
  assert.equal(endCode(e), 137);
});

test('nothing is started once the office is closing, not even by what was under way', async (t) => {
  const o = down(t, 'crashes');
  o.meanwhile = () => o.runner.stop();
  await o.run(NOTICED + HOUR_MS);
  assert.deepEqual(o.did, ['resume chief']);
  assert.deepEqual(o.alerts, []);
  const p = down(t, 'crashes');
  await p.run(NOTICED + TICK);
  p.says('chief-2', 'READY');
  p.meanwhile = () => p.runner.stop();
  await p.run(HOUR_MS);
  assert.deepEqual(ids(p), ['chief', 'chief-2', 'desk']);
  assert.equal(p.chief?.worker, 'chief');
});

test('the tries are bounded, with a growing wait, across restarts, until it has been up for an hour or an admin sets auto-swap again', async (t) => {
  let o = down(t, 'crashes');
  o.refuseHire = 'no';
  const at: number[] = [];
  for (let i = 0; i < 400; i++) {
    const n = o.resumed.length;
    await o.run(TICK);
    if (o.resumed.length > n) {
      at.push(o.now);
      const chief = o.get('chief');
      o = Object.assign(restarted(t, o), { refuseHire: 'no' });
      fails(o, 'crashes');
      Object.assign(chief, { exitedAt: o.now });
    }
  }
  assert.equal(at.length, MAX_TRIES);
  const gaps = at.slice(1).map((x, i) => x - at[i]);
  gaps.forEach((g, i) => assert.ok(g >= WAITS[i] && g <= WAITS[i] + 6 * TICK, `wait ${i}: ${g / MIN} min`));
  assert.match(new SwapRecord(o.dir).rescue ? JSON.stringify(new SwapRecord(o.dir).rescue) : '', /"gaveUp"/);
  o.set = { ...o.set, at: o.now };
  await o.run(TICK);
  assert.equal(o.resumed.length, 1);

  const p = down(t);
  await p.run(NOTICED + TICK);
  assert.equal(new SwapRecord(p.dir).rescue?.tries, 1);
  await p.run(STEADY_MS + TICK);
  assert.equal(new SwapRecord(p.dir).rescue?.tries, 0);
});

test('one that keeps stopping though each resume works is replaced the third time', async (t) => {
  const o = down(t);
  for (let i = 0; i < 2; i++) {
    await o.run(WAITS[i] + NOTICED);
    o.stops('chief');
  }
  assert.deepEqual(o.did, ['resume chief', 'resume chief']);
  while (o.did.length < 3 && o.now < o.get('chief').exitedAt! + HOUR_MS) await o.run(TICK);
  assert.deepEqual(o.did.slice(2), ['hire chief-2']);
  assert.match(o.log().at(-1).why, /keeps stopping/);
});

test('a stopped Chief does not wait for the hour between swaps, but is itself replaced at most once an hour, and the next swap waits for it', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  await o.run(TICK);
  o.says('chief', 'HANDOFF\nx');
  await o.run(TICK);
  o.says('chief-2', 'READY');
  await o.run(TICK);
  fails(o, 'crashes');
  o.stops('chief-2');
  await o.run(NOTICED + TICK);
  assert.equal(o.hires.length, 2, 'minutes after the last swap');
  const hired = o.now;
  o.says('chief-2-2', 'READY');
  await o.run(TICK);
  assert.equal(o.chief?.worker, 'chief-2-2');
  // The replacement stops as well: it's resumed, not replaced, until the hour is over.
  o.stops('chief-2-2');
  while (o.now < hired + REPLACE_MS) {
    assert.equal(o.hires.length, 2);
    await o.run(TICK);
  }
  await o.run(HOUR_MS);
  assert.equal(o.hires.length, 3);

  const p = down(t, 'crashes');
  await p.run(NOTICED + TICK);
  const at = p.now;
  p.says('chief-2', 'READY');
  await p.run(TICK);
  const { worker: now, tries } = new SwapRecord(p.dir).rescue!;
  assert.deepEqual([now, tries], ['chief-2', 1], 'the tries go with the wake-up');
  p.get('chief-2').tokens = 300_000;
  await p.run(HOUR_MS - 2 * TICK - (p.now - at));
  assert.deepEqual(p.asked(), []);
  await p.run(3 * TICK);
  assert.deepEqual(p.asked(), ['chief-2']);
});

test('an admin naming another Chief half-way ends it: the replacement goes, and the wake-up stays where they put it', async (t) => {
  const o = down(t, 'crashes');
  await o.run(NOTICED + TICK);
  o.says('chief-2', 'READY');
  o.chief = { floor: 'f', worker: 'desk', name: 'desk' };
  await o.run(HOUR_MS);
  assert.deepEqual(ids(o), ['chief', 'desk']);
  assert.equal(o.chief.worker, 'desk');
  assert.deepEqual(o.alerts, []);
});

// --- An office restarted half-way -----------------------------------------------------------------------

test('restarted while the replacement reads: it goes, and the Chief the new office started again stays, or is seen to again', async (t) => {
  const o = down(t, 'crashes');
  await o.run(NOTICED + TICK);
  const back = restarted(t, o);
  // The new office starts everyone again by itself.
  back.get('chief').status = 'idle';
  await back.run(HOUR_MS);
  assert.deepEqual(ids(back), ['chief', 'desk']);
  assert.deepEqual([back.chief?.worker, back.alerts, back.typed], ['chief', [], []]);

  const p = down(t, 'crashes');
  await p.run(NOTICED + TICK);
  const still = restarted(t, p);
  fails(still, 'crashes');
  await still.run(WAITS[0] + NOTICED);
  assert.deepEqual(still.did, ['home chief-2', 'resume chief', 'hire chief-2'], 'the hour does not count: that one never had its chance');
  still.says('chief-2', 'READY');
  await still.run(TICK);
  assert.deepEqual(ids(still), ['chief-2', 'desk']);
});

test('restarted after the wake-up moved: the old Chief goes, even if the new office started it again', async (t) => {
  const o = down(t, 'crashes');
  await o.run(NOTICED + TICK);
  const back = restarted(t, o);
  back.chief = { floor: 'f', worker: 'chief-2', name: 'chief 2' };
  Object.assign(back.get('chief-2'), { status: 'idle' });
  back.get('chief').status = 'working';
  await back.run(TICK);
  assert.deepEqual(ids(back), ['chief-2', 'desk']);
  assert.match(back.last('chief-2'), /you're the Chief now/);
});

// --- What is kept -------------------------------------------------------------------------------------

test('no key and none of its words reach the log or the record, and no key its replacement', async (t) => {
  const secret = `sk-ant-api03-${'aB3dE6gH9j'.repeat(5)}`;
  const o = down(t, 'crashes', { said: { text: `The build is green. Key: ${secret}`, at: 1 } });
  await o.run(NOTICED + TICK + READY_MS);
  assert.match(o.hires[0].prompt, /The build is green/);
  const files = ['auto-swap-log.jsonl', 'auto-swap-run.json'].map((f) => readFileSync(path.join(o.dir, f), 'utf8')).join('');
  assert.ok(!(files + JSON.stringify([o.hires, o.alerts, o.outcomes])).includes(secret));
  assert.doesNotMatch(files + JSON.stringify(o.alerts), /build is green|Brief of/);
});

test('the office says when a conversation could not be resumed and an empty one was started, and when a process ended', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'chief-rescue-'));
  const data = path.join(root, 'data');
  mkdirSync(data);
  const claude = path.join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  writeFileSync(claude, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', { mode: 0o700 });
  const runs: { args: string[]; exit: (e: PtyExit) => void }[] = [];
  const events: WorkerEvents = { update() {}, remove() {}, data() {}, screen() {}, toast() {} };
  const m = new WorkerManager(root, data, claude, [], { url: 'http://127.0.0.1:1', token: '' }, events, new Ledger(data, { pauseHiring: false }, () => {}, () => {}));
  t.after(() => {
    m.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  (m as any).host = {
    spawn(opts: SpawnOpts): Pty {
      const run = { args: opts.args, exit: (_e: PtyExit) => {} };
      runs.push(run);
      return { pid: 1, write() {}, resize() {}, kill() {}, onData() {}, onExit: (cb: (e: PtyExit) => void) => void (run.exit = cb) } as unknown as Pty;
    },
    stop() {},
    detach() {},
  };
  (m as any).tasks.notePrompt = () => {}; // naming its task would run the CLI
  const w = m.spawn('desk-1', 'Tester', 'brief', false, 'agent', 'claude') as WorkerInfo;
  assert.equal(typeof w, 'object');
  const token = (m as any).workers.get(w.id).hookToken;
  m.handleHook(w.id, token, 'SessionStart', { session_id: 'one' });
  // Whose message it was: a worker's, or a person's, by the same name or not.
  m.prompt(w.id, 'x', 'Ada', undefined, true);
  assert.equal(m.get(w.id)!.lastInput?.worker, true);
  m.write(w.id, 'y', 'Ada');
  assert.equal(m.get(w.id)!.lastInput?.worker, undefined);
  runs[0].exit({ exitCode: 0, signal: 9 });
  assert.equal(m.get(w.id)!.exitCode, 137, 'killed: no clean exit');
  assert.ok(m.get(w.id)!.exitedAt);
  assert.equal(m.resume(w.id, 'go on'), undefined);
  assert.equal(m.get(w.id)!.exitedAt, undefined);
  assert.equal(m.icathos.session(w.id).forgotAt, undefined);
  runs[1].exit({ exitCode: 1 });
  assert.equal(runs.length, 3);
  assert.ok(!runs[2].args.includes('--resume') && !runs[2].args.includes('go on'));
  assert.ok(m.icathos.session(w.id).forgotAt);
});

test('a worker knows when its process ended, and forgets it once it is started again', () => {
  const w = {} as WorkerInfo;
  clockWork(w, 'exited', 5);
  assert.equal(w.exitedAt, 5);
  clockWork(w, 'starting', 6);
  assert.equal(w.exitedAt, undefined);
});
