import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SwapRecord, swapAt, windowOf } from '../src/server/auto-swap.js';
import type { WakeTarget } from '../src/server/chief-wake.js';
import type { SessionTail } from '../src/server/session-tail.js';
import { HANDOFF_MAX, KEPT, handoffIn, saysReady, standingBrief, takeOver } from '../src/server/swap-prompts.js';
import { HOUR_MS, NO_ANSWER_MS, QUIET_MS, READY_MS, SWAP_TICK_MS, SwapRunner, type SwapFloor } from '../src/server/swap-runner.js';
import type { AutoSwapState, WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';

const MIN = 60_000;
const T0 = 1_700_000_000_000;
const SMALL = 200_000;
const BIG = 1_000_000;

type Fake = WorkerInfo & { tokens: number; window?: number; model?: string; compactAt?: number; compactedAt?: number; said?: { text: string; at: number }; unsaved?: string; merged?: boolean };

function worker(id: string, tokens = 10_000, more: Partial<Fake> = {}): Fake {
  return { id, kind: 'agent', provider: 'claude', model: 'opus', deskId: 'desk-1', name: id, color: '#fff', status: 'done', acked: false, createdBy: 'test', createdAt: 0, cols: 80, rows: 24, viewers: [], prompt: `Brief of ${id}`, tokens, window: BIG, ...more } as Fake;
}

/** An office with one floor of fake workers, a hand-turned clock and a real record on disk. */
function office(t: { after(fn: () => void): void }, workers: Fake[], opts: { chief?: string | null; dir?: string; set?: Partial<AutoSwapState> } = {}) {
  const dir = opts.dir ?? mkdtempSync(path.join(tmpdir(), 'auto-swap-'));
  if (!opts.dir) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const chiefId = opts.chief === undefined ? 'chief' : opts.chief;
  const o = {
    dir,
    now: T0,
    workers,
    set: { on: true, chiefLimit: 250_000, deskLimit: 200_000, at: 0, ...opts.set } as AutoSwapState,
    chief: (chiefId === null ? null : { floor: 'f', worker: chiefId, name: chiefId }) as WakeTarget | null,
    /** Everything that happened, in order. */
    did: [] as string[],
    typed: [] as { id: string; text: string; stillMay: () => boolean }[],
    hires: [] as { old: string; prompt: string }[],
    notes: [] as string[],
    outcomes: [] as { ok: boolean; text: string }[],
    full: undefined as string | undefined,
    limited: false,
    pinned: undefined as string | undefined,
    refuseHire: undefined as string | undefined,
    /** Runs while a worktree is being looked at, which takes a while. */
    meanwhile: undefined as (() => void) | undefined,
    get: (id: string) => o.workers.find((w) => w.id === id)!,
    /** A worker ends its turn with these words. */
    says(id: string, text: string) {
      Object.assign(o.get(id), { said: { text, at: o.now }, status: 'done' });
    },
    log: () => (existsSync(path.join(dir, 'auto-swap-log.jsonl')) ? readFileSync(path.join(dir, 'auto-swap-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    events: () => o.log().map((l) => l.event as string),
    last: (id: string) => o.typed.filter((x) => x.id === id).at(-1)?.text ?? '',
    asked: () => o.typed.filter((x) => /about to replace you/.test(x.text)).map((x) => x.id),
    async run(ms: number) {
      for (let t = 0; t < ms; t += SWAP_TICK_MS) {
        o.now += SWAP_TICK_MS;
        await o.runner.tick();
      }
    },
    runner: undefined as unknown as SwapRunner,
  };
  const floor: SwapFloor = {
    workers: () => o.workers,
    tail: async (id): Promise<SessionTail | undefined> => {
      const w = o.get(id);
      return w && { tokens: w.tokens, model: 'claude-opus-5-5', ...(w.compactedAt ? { compactedAt: w.compactedAt } : {}), ...(w.said ? { reply: w.said } : {}) };
    },
    context: (id) => ({ window: o.get(id)?.window, compactAt: o.get(id)?.compactAt }),
    pinned: () => o.pinned,
    landed: (w) => !!(w as Fake).merged,
    unsaved: async (w) => {
      await null;
      o.meanwhile?.();
      return (w as Fake).unsaved ?? '';
    },
    limited: () => o.limited,
    full: () => o.full,
    prompt: (id, text, stillMay) => {
      o.typed.push({ id, text, stillMay });
      o.did.push(`prompt ${id}`);
      return undefined;
    },
    hire: async (old, prompt) => {
      if (o.refuseHire) return o.refuseHire;
      const fresh = worker(`${old.id}-2`, 0, { status: 'working', name: `${old.name} 2`, prompt, model: old.model });
      o.workers.push(fresh);
      o.hires.push({ old: old.id, prompt });
      o.did.push(`hire ${fresh.id}`);
      return fresh;
    },
    inherit: (old, fresh) => void o.did.push(`inherit ${old.id} ${fresh}`),
    home: async (id) => {
      o.workers = o.workers.filter((w) => w.id !== id);
      o.did.push(`home ${id}`);
    },
    note: (text) => void o.notes.push(text),
  };
  o.runner = new SwapRunner({
    setting: () => o.set,
    chief: () => o.chief,
    moveChief: (to) => {
      o.chief = to;
      o.did.push(`wake ${to.worker}`);
    },
    floors: () => ['f'],
    floor: (id) => (id === 'f' ? floor : undefined),
    record: new SwapRecord(dir),
    outcome: (ok, text) => void o.outcomes.push({ ok, text }),
    now: () => o.now,
  });
  return o;
}

/** Takes a swap of `id` from being due to its fresh worker being hired. */
async function toHire(o: ReturnType<typeof office>, id: string) {
  await o.run(SWAP_TICK_MS);
  o.says(id, 'Posted.\n\nHANDOFF\nBranch x at abc, tests pass. Next: docs.');
  await o.run(SWAP_TICK_MS);
}

// --- When a session is too long ------------------------------------------------------------------------

test('the limit is the lower of the setting and 80% of the window, on 200k and 1M windows', () => {
  assert.equal(swapAt(250_000, SMALL), 160_000);
  assert.equal(swapAt(200_000, SMALL), 160_000);
  assert.equal(swapAt(250_000, BIG), 250_000);
  assert.equal(swapAt(200_000, BIG), 200_000);
  assert.equal(swapAt(900_000, BIG), 800_000);
});

test('a window the hooks have not reported comes from a turn too big for 200k, else the model, else 200k', () => {
  for (const m of ['claude-opus-5-5', 'claude-opus-4-7', 'claude-sonnet-5', 'claude-fable-5-1', 'claude-haiku-5-5', 'claude-opus-4-6[1m]']) assert.equal(windowOf(m, 1000), BIG, m);
  for (const m of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-sonnet-4-20250514', 'something-else', undefined]) assert.equal(windowOf(m, 1000), SMALL, m);
  assert.equal(windowOf('claude-opus-5-5', 1000, true), SMALL, 'told to keep to 200k');
  assert.equal(windowOf(undefined, 200_001, true), BIG, 'a turn that did not fit 200k');
});

for (const [who, window, tokens] of [['chief', SMALL, 160_000], ['chief', BIG, 250_000], ['desk', SMALL, 160_000], ['desk', BIG, 200_000]] as const) {
  test(`${who} on a ${window / 1000}k window is asked for a handoff at ${tokens / 1000}k tokens, not before`, async (t) => {
    const o = office(t, [worker('chief', 1000), worker('desk', 1000)]);
    Object.assign(o.get(who), { window, tokens: tokens - 1 });
    await o.run(5 * MIN);
    assert.deepEqual(o.asked(), []);
    o.get(who).tokens = tokens;
    await o.run(SWAP_TICK_MS);
    assert.deepEqual(o.asked(), [who]);
    assert.deepEqual([o.log()[0].tokens, o.log()[0].limit, o.log()[0].window], [tokens, tokens, window]);
  });
}

for (const key of ['compactAt', 'compactedAt'] as const) {
  for (const window of [SMALL, BIG]) {
    test(`a compaction (${key}) on a ${window / 1000}k window swaps now, whatever the size, once`, async (t) => {
      const o = office(t, [worker('desk', 30_000, { window })], { chief: null, set: { at: T0 } });
      o.get('desk')[key] = T0 - 1;
      await o.run(MIN);
      assert.deepEqual(o.asked(), [], 'one from before it was turned on is old news');
      o.get('desk')[key] = o.now;
      await o.run(SWAP_TICK_MS);
      assert.deepEqual(o.asked(), ['desk']);
      assert.match(o.log()[0].why, /compacting/);
      // Kept (no handoff): the same compaction doesn't start another swap an hour later.
      await o.run(3 * HOUR_MS);
      assert.deepEqual(o.events(), ['started', 'kept']);
    });
  }
}

// --- The Chief -----------------------------------------------------------------------------------------

test('a long Chief hands off, a fresh one gets its brief and the handoff, and once that is ready the wake-up moves and the old one goes', async (t) => {
  const o = office(t, [worker('chief', 260_000, { model: 'fable' })]);
  await o.run(SWAP_TICK_MS);
  assert.match(o.last('chief'), /handoff of 15 lines or fewer on issue #26/);
  await o.run(MIN);
  assert.equal(o.hires.length, 0, 'nobody is hired before the handoff');
  o.says('chief', 'Posted it.\n\nHANDOFF\nPR #7 waits for review.');
  await o.run(SWAP_TICK_MS);
  assert.equal(o.hires.length, 1);
  assert.match(o.hires[0].prompt, /Brief of chief[\s\S]*PR #7 waits for review\./);
  assert.doesNotMatch(o.hires[0].prompt, /Posted it/);
  assert.equal(o.get('chief-2').model, 'fable');
  await o.run(5 * MIN);
  assert.equal(o.chief?.worker, 'chief', 'still the old one while the new one reads');
  assert.ok(o.get('chief'));
  o.says('chief-2', 'I have read it all.\n\nREADY');
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.did, ['prompt chief', 'hire chief-2', 'wake chief-2', 'inherit chief chief-2', 'home chief', 'prompt chief-2']);
  assert.match(o.last('chief-2'), /you're the Chief now\. Read issue #26 and continue/);
  assert.deepEqual(o.events(), ['started', 'hired', 'swapped']);
  assert.deepEqual(o.outcomes.map((x) => x.ok), [true]);
  assert.deepEqual(new SwapRecord(o.dir).open, []);
});

test('the Chief is asked only at rest, with nobody typing to it; not while it works, waits on someone, is paused or in a meeting', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  for (const busy of [{ status: 'working' }, { status: 'needs_input' }, { status: 'starting' }, { status: 'exited' }, { paused: { by: 'x', at: 1 } }, { meeting: 'm' }] as Partial<Fake>[]) {
    Object.assign(o.get('chief'), { status: 'done', paused: undefined, meeting: undefined }, busy);
    await o.run(MIN);
    assert.deepEqual(o.asked(), [], JSON.stringify(busy));
  }
  Object.assign(o.get('chief'), { status: 'idle', paused: undefined, meeting: undefined, lastInput: { by: 'x', at: o.now } });
  await o.run(QUIET_MS - SWAP_TICK_MS);
  assert.deepEqual(o.asked(), []);
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.asked(), ['chief']);
  // At the Enter: not once it has gone back to work, or auto-swap was turned off.
  const { stillMay } = o.typed[0];
  assert.equal(stillMay(), true);
  o.get('chief').status = 'working';
  assert.equal(stillMay(), false);
  o.get('chief').status = 'done';
  o.set = { ...o.set, on: false };
  assert.equal(stillMay(), false);
});

test('the Chief is the worker named in settings: a role never makes one, and without one nobody gets the Chief limit', async (t) => {
  const o = office(t, [worker('boss', 210_000, { role: 'chief-of-staff' })], { chief: null });
  await o.run(SWAP_TICK_MS);
  assert.equal(o.log()[0].kind, 'desk');
  assert.doesNotMatch(o.last('boss'), /#26/);
});

test('a Chief swap starts at most once an hour, and that outlives a restart', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  await toHire(o, 'chief');
  o.says('chief-2', 'READY');
  await o.run(SWAP_TICK_MS);
  Object.assign(o.get('chief-2'), { tokens: 300_000 });
  await o.run(HOUR_MS - 3 * MIN);
  assert.equal(o.events().filter((e) => e === 'started').length, 1);
  const again = office(t, o.workers, { dir: o.dir, chief: 'chief-2' });
  again.now = o.now;
  await again.run(MIN);
  assert.deepEqual(again.asked(), []);
  await again.run(3 * MIN);
  assert.deepEqual(again.asked(), ['chief-2']);
});

test('a new Chief that is not ready in 10 minutes goes home, the old one stays the Chief and carries on, and a notice says so', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  await toHire(o, 'chief');
  o.says('chief-2', 'Still reading: not READY yet.');
  await o.run(READY_MS - SWAP_TICK_MS);
  assert.ok(o.get('chief-2'));
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.workers.map((w) => w.id), ['chief']);
  assert.equal(o.chief?.worker, 'chief');
  assert.equal(o.last('chief'), KEPT);
  assert.match(o.notes.at(-1)!, /kept chief: its replacement wasn't ready within 10 minutes/);
  assert.equal(o.outcomes.at(-1)!.ok, false);
  assert.match(o.log().at(-1).reason, /wasn't ready/);
});

// --- Other desks --------------------------------------------------------------------------------------

test('a working desk is asked to finish its step, and is only swapped once its turn has ended', async (t) => {
  const o = office(t, [worker('desk', 210_000, { status: 'working' })], { chief: null });
  await o.run(SWAP_TICK_MS);
  assert.match(o.last('desk'), /Finish only the step you're on[\s\S]*commit, and push/);
  o.says('desk', 'HANDOFF\nAll in.');
  o.get('desk').status = 'working';
  await o.run(5 * MIN);
  assert.equal(o.hires.length, 0);
  o.get('desk').status = 'done';
  await o.run(SWAP_TICK_MS);
  assert.equal(o.hires.length, 1);
  o.says('desk-2', 'READY');
  // Someone gave the old one more to do: it isn't sent home in the middle of that.
  o.get('desk').status = 'working';
  await o.run(MIN);
  assert.ok(o.get('desk'));
  o.says('desk', 'Also fixed the typo; pushed.');
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.workers.map((w) => w.id), ['desk-2']);
  assert.match(o.last('desk-2'), /Also fixed the typo/);
});

test('a worker that starts a turn while its worktree is being looked at is not swapped in the middle of it', async (t) => {
  const o = office(t, [worker('desk', 210_000)], { chief: null });
  await o.run(SWAP_TICK_MS);
  o.says('desk', 'HANDOFF\nDone.');
  o.meanwhile = () => (o.get('desk').status = 'working');
  await o.run(SWAP_TICK_MS);
  assert.equal(o.hires.length, 0);
  o.meanwhile = undefined;
  o.get('desk').status = 'done';
  await o.run(SWAP_TICK_MS);
  assert.equal(o.hires.length, 1);
  o.says('desk-2', 'READY');
  o.meanwhile = () => (o.get('desk').status = 'working');
  await o.run(SWAP_TICK_MS);
  assert.ok(o.get('desk'));
  o.meanwhile = undefined;
  o.get('desk').status = 'done';
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.workers.map((w) => w.id), ['desk-2']);
});

test('unpushed work is never swapped: it is asked once more, then kept', async (t) => {
  const o = office(t, [worker('desk', 210_000, { unsaved: '1 unpushed commit' })], { chief: null });
  await o.run(SWAP_TICK_MS);
  o.says('desk', 'HANDOFF\nDone.');
  await o.run(NO_ANSWER_MS);
  assert.match(o.last('desk'), /Not yet: your worktree still has 1 unpushed commit/);
  await o.run(NO_ANSWER_MS);
  assert.equal(o.hires.length, 0);
  assert.match(o.log().at(-1).reason, /1 unpushed commit/);
  assert.ok(o.get('desk'));
});

test('a desk that was kept is left alone for an hour, while others can be swapped', async (t) => {
  const o = office(t, [worker('a', 300_000), worker('b', 210_000)], { chief: null });
  await o.run(SWAP_TICK_MS);
  await o.run(2 * NO_ANSWER_MS);
  assert.equal(o.log().at(-1).event, 'kept');
  const kept = o.now;
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.asked(), ['a', 'b']);
  o.workers = o.workers.filter((w) => w.id !== 'b');
  await o.run(HOUR_MS - (o.now - kept) - SWAP_TICK_MS);
  assert.deepEqual(o.asked(), ['a', 'b']);
  await o.run(2 * SWAP_TICK_MS);
  assert.deepEqual(o.asked(), ['a', 'b', 'a']);
});

test('work that turns up unpushed after the handoff keeps the old one at its desk', async (t) => {
  const o = office(t, [worker('desk', 210_000)], { chief: null });
  await toHire(o, 'desk');
  o.get('desk').unsaved = '2 uncommitted changes';
  o.says('desk-2', 'READY');
  await o.run(READY_MS);
  assert.deepEqual(o.workers.map((w) => w.id), ['desk']);
  assert.equal(o.events().at(-1), 'kept');
});

test('a desk whose pull request merged is swapped at any size, and the Chief is not', async (t) => {
  const o = office(t, [worker('chief', 1000, { merged: true }), worker('desk', 1000, { merged: true, status: 'working' })]);
  await o.run(MIN);
  assert.deepEqual(o.asked(), [], 'not while it works');
  o.get('desk').status = 'done';
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.asked(), ['desk']);
  assert.equal(o.log()[0].why, 'its pull request merged');
});

test('shells, other agents, board agents, workers across repositories and pinned desks are left alone', async (t) => {
  const o = office(t, [
    worker('shell', 300_000, { kind: 'shell' }),
    worker('codex', 300_000, { provider: 'codex' }),
    worker('board', 300_000, { deskId: 'station-queue' }),
    worker('across', 300_000, { repos: [{}] as never }),
  ], { chief: null });
  const { STATIONS } = await import('../src/shared/layout.js');
  o.get('board').deskId = STATIONS[0].id;
  await o.run(5 * MIN);
  o.workers.push(worker('desk', 300_000));
  o.pinned = 'its queue task is running';
  await o.run(5 * MIN);
  assert.deepEqual(o.typed, []);
});

// --- Safety -------------------------------------------------------------------------------------------

test('one Chief and one other desk at a time; the longest over its limit goes first', async (t) => {
  const o = office(t, [worker('chief', 300_000), worker('a', 210_000), worker('b', 400_000), worker('c', 220_000)]);
  await o.run(MIN);
  assert.deepEqual(o.asked().sort(), ['b', 'chief']);
  assert.equal(o.runner.swapping('chief'), true);
  assert.equal(o.runner.swapping('a'), false);
});

test('off, nothing is looked at; turned off half-way, the swap is undone', async (t) => {
  const off = office(t, [worker('chief', 900_000)], { set: { on: false } });
  await off.run(HOUR_MS);
  assert.deepEqual(off.did, []);
  const o = office(t, [worker('chief', 300_000)]);
  await toHire(o, 'chief');
  o.set = { ...o.set, on: false };
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.workers.map((w) => w.id), ['chief']);
  assert.match(o.log().at(-1).reason, /turned off/);
});

test('used-up usage and the worker limit hold a swap, and the limit is said once', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  o.limited = true;
  await o.run(5 * MIN);
  o.limited = false;
  o.full = 'The office is at its limit of 4 workers';
  await o.run(5 * MIN);
  assert.deepEqual(o.did, []);
  assert.equal(o.notes.length, 1);
  assert.match(o.notes[0], /limit of 4 workers/);
  o.full = undefined;
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.asked(), ['chief']);
  // Used up again by the time it has handed off: nobody is hired until it's back.
  o.says('chief', 'HANDOFF\nx');
  o.limited = true;
  await o.run(MIN);
  assert.equal(o.hires.length, 0);
  o.limited = false;
  o.refuseHire = 'no room';
  await o.run(SWAP_TICK_MS);
  assert.match(o.log().at(-1).reason, /couldn't hire its replacement: no room/);
  assert.equal(o.last('chief'), KEPT);
});

test('a replacement that stops, and a Chief changed by an admin half-way, both keep the old one', async (t) => {
  const a = office(t, [worker('chief', 300_000)]);
  await toHire(a, 'chief');
  a.get('chief-2').status = 'exited';
  await a.run(SWAP_TICK_MS);
  assert.deepEqual(a.workers.map((w) => w.id), ['chief']);
  const b = office(t, [worker('chief', 300_000), worker('other', 1)]);
  await toHire(b, 'chief');
  b.says('chief-2', 'READY');
  b.chief = { floor: 'f', worker: 'other', name: 'other' };
  await b.run(SWAP_TICK_MS);
  assert.deepEqual(b.workers.map((w) => w.id).sort(), ['chief', 'other']);
  assert.equal(b.chief.worker, 'other');
});

test('an office restarted in the middle of a swap undoes it, or finishes one whose wake-up had moved', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  await toHire(o, 'chief');
  const back = office(t, o.workers, { dir: o.dir });
  back.now = o.now;
  assert.equal(back.runner.swapping('chief-2'), true, 'known before the first look');
  await back.run(SWAP_TICK_MS);
  assert.deepEqual(back.workers.map((w) => w.id), ['chief']);
  assert.match(back.log().at(-1).reason, /restarted/);

  const p = office(t, [worker('chief', 300_000)]);
  await toHire(p, 'chief');
  const done = office(t, p.workers, { dir: p.dir, chief: 'chief-2' });
  done.now = p.now;
  Object.assign(done.get('chief-2'), { status: 'idle' as WorkerStatus });
  await done.run(SWAP_TICK_MS);
  assert.deepEqual(done.workers.map((w) => w.id), ['chief-2']);
  assert.match(done.last('chief-2'), /you're the Chief now/);
});

test('a message that finds its worker busy with someone is typed later, not lost', async (t) => {
  const o = office(t, [worker('chief', 300_000)]);
  await toHire(o, 'chief');
  o.says('chief-2', 'READY');
  o.set = { ...o.set, on: false };
  o.get('chief').status = 'needs_input';
  await o.run(SWAP_TICK_MS);
  assert.notEqual(o.last('chief'), KEPT);
  o.get('chief').status = 'done';
  await o.run(SWAP_TICK_MS);
  assert.equal(o.last('chief'), KEPT);
});

// --- What is said and kept ----------------------------------------------------------------------------

test('no key or token reaches the next worker, the log, the notices or the record', async (t) => {
  const secret = `sk-ant-api03-${'aB3dE6gH9j'.repeat(5)}`;
  const o = office(t, [worker('desk', 210_000)], { chief: null });
  await o.run(SWAP_TICK_MS);
  o.says('desk', `HANDOFF\nBranch x is pushed. The key is ${secret}`);
  await o.run(SWAP_TICK_MS);
  assert.match(o.hires[0].prompt, /Branch x is pushed/);
  o.says('desk', `One more thing: ${secret}`);
  o.says('desk-2', 'READY');
  await o.run(SWAP_TICK_MS);
  assert.deepEqual(o.events(), ['started', 'hired', 'swapped']);
  const files = ['auto-swap-log.jsonl', 'auto-swap-run.json'].map((f) => readFileSync(path.join(o.dir, f), 'utf8')).join('');
  for (const text of [files, JSON.stringify(o.typed), JSON.stringify(o.hires), JSON.stringify(o.notes), JSON.stringify(o.outcomes)]) assert.ok(!text.includes(secret));
  assert.doesNotMatch(files + JSON.stringify(o.notes), /Branch x|One more thing|Brief of/, 'what a worker wrote is not logged');
});

test('a handoff and a READY are read only from lines of their own', () => {
  assert.equal(handoffIn('Done.\n**HANDOFF**\n- a\n- b'), '- a\n- b');
  assert.equal(handoffIn('The HANDOFF is posted.'), undefined);
  assert.equal(handoffIn('HANDOFF\n\n'), undefined);
  assert.equal(handoffIn(`HANDOFF\n${'x'.repeat(HANDOFF_MAX * 2)}`)!.length, HANDOFF_MAX);
  assert.ok(saysReady('Read.\n\n**READY**'));
  assert.ok(!saysReady('Not READY yet') && !saysReady('ALREADY'));
});

test('the standing brief is passed on as it was, however many swaps later', () => {
  let prompt = 'You are the Chief.\nRules: 1, 2.';
  for (let i = 0; i < 4; i++) prompt = takeOver('chief', { name: `Chief ${i}`, prompt }, `handoff ${i}`);
  assert.equal(standingBrief(prompt), 'You are the Chief.\nRules: 1, 2.');
  assert.match(prompt, /handoff 3/);
  assert.doesNotMatch(prompt, /handoff 2/);
});
