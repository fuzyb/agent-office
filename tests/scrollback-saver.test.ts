import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ScrollbackSaver, type Savable } from '../src/server/workers/scrollback-saver.js';
import { ScrollbackStore } from '../src/server/history.js';

const desk = (id: string, unsaved = true): Savable => ({ info: { id }, unsaved });

test('a save pass hands the event loop back between workers, so what is waiting (hooks, the page) is answered meanwhile', async () => {
  const order: string[] = [];
  const saver = new ScrollbackSaver<Savable>({
    tail: (w) => {
      order.push(`tail:${w.info.id}`);
      return `out of ${w.info.id}`;
    },
    write: async () => undefined,
  });
  const pass = saver.pass([desk('a'), desk('b'), desk('c')]);
  // A request arriving while the pass runs: it used to wait for every terminal to be saved.
  setImmediate(() => order.push('request'));
  assert.equal(await pass, 3);
  assert.deepEqual(order, ['tail:a', 'request', 'tail:b', 'tail:c']);
});

test('a slow terminal holds the office for its own save only, never for the whole pass', async () => {
  const spin = (ms: number) => {
    const end = performance.now() + ms;
    while (performance.now() < end);
  };
  const saver = new ScrollbackSaver<Savable>({
    tail: () => {
      spin(25);
      return 'x';
    },
    write: async () => undefined,
  });
  let worst = 0;
  let ticks = 0;
  let last = performance.now();
  let ticking = true;
  const tick = () => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    ticks++;
    if (ticking) setImmediate(tick);
  };
  setImmediate(tick);
  await saver.pass(Array.from({ length: 8 }, (_, i) => desk(`w${i}`)));
  ticking = false;
  // Up to the pass's end too: a pass that never let the loop run is one long wait.
  worst = Math.max(worst, performance.now() - last);
  // 8 × 25 ms in one go would be 200 ms; between workers the loop runs, so the longest wait is about one.
  assert.ok(ticks >= 7, `the event loop ran ${ticks} times during the pass`);
  assert.ok(worst < 120, `the event loop waited ${worst.toFixed(0)} ms`);
});

test('only changed terminals are saved; one with nothing to save is skipped; a failed write is tried again next pass', async () => {
  const written: string[] = [];
  let fail = true;
  const saver = new ScrollbackSaver<Savable>({
    tail: (w) => (w.info.id === 'gone' ? undefined : w.info.id),
    write: async (id) => {
      if (id === 'flaky' && fail) throw new Error('disk full');
      written.push(id);
    },
  });
  const same = desk('same', false);
  const flaky = desk('flaky');
  const gone = desk('gone');
  const ok = desk('ok');
  assert.equal(await saver.pass([same, flaky, gone, ok]), 1);
  assert.deepEqual(written, ['ok']);
  assert.equal(ok.unsaved, false);
  assert.equal(flaky.unsaved, true, 'a failed write leaves it to the next pass');
  assert.equal(gone.unsaved, true, 'nothing was saved for it');
  fail = false;
  assert.equal(await saver.pass([same, flaky, ok]), 1);
  assert.deepEqual(written, ['ok', 'flaky']);
});

test('a timer tick during a pass does not start a second one', async () => {
  let release!: () => void;
  const saver = new ScrollbackSaver<Savable>({ tail: () => 'x', write: () => new Promise<void>((r) => (release = r)) });
  const first = saver.pass([desk('a')]);
  assert.equal(saver.busy, true);
  assert.equal(await saver.pass([desk('b')]), 0);
  release();
  assert.equal(await first, 1);
  assert.equal(saver.busy, false);
});

test('saveAsync writes the scrollback, and a newer save or a remove always wins over a write still in flight', async () => {
  const data = mkdtempSync(path.join(tmpdir(), 'scrollback-'));
  try {
    const store = new ScrollbackStore(data);
    const dir = path.join(data, 'scrollback');
    await store.saveAsync('w1', 'first');
    assert.equal(store.load('w1'), 'first');

    // Shutdown's synchronous save while a periodic write is in flight: the newer output stays.
    const slow = store.saveAsync('w1', 'older');
    store.save('w1', 'newer');
    await slow;
    assert.equal(store.load('w1'), 'newer');

    // A worker sent home while its write is in flight doesn't come back.
    const late = store.saveAsync('w2', 'late');
    store.remove('w2');
    await late;
    assert.equal(existsSync(path.join(dir, 'w2.ansi')), false);

    // Nothing to keep: the file goes.
    await store.saveAsync('w1', '');
    assert.equal(store.load('w1'), undefined);
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'no temp files are left behind');
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test('a save or remove that runs while the rename is still on its way to the disk wins all the same (a busy disk)', async (t) => {
  const data = mkdtempSync(path.join(tmpdir(), 'scrollback-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  // The rename is issued, then takes 50 ms in the pool: long enough for the office's own thread to run a save or remove.
  const real = fsp.rename;
  let issued!: () => void;
  const renaming = () => new Promise<void>((r) => (issued = r));
  mock.method(fsp, 'rename', async (from: string, to: string) => {
    issued();
    await new Promise((r) => setTimeout(r, 50));
    return real(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
  const store = new ScrollbackStore(data);

  // Shutdown's synchronous save, between the rename being issued and it landing: the newer output stays.
  let started = renaming();
  const slow = store.saveAsync('w1', 'older');
  await started;
  store.save('w1', 'newer');
  await slow;
  assert.equal(store.load('w1'), 'newer');

  // A worker sent home in that gap doesn't come back.
  started = renaming();
  const late = store.saveAsync('w2', 'late');
  await started;
  store.remove('w2');
  await late;
  assert.equal(store.load('w2'), undefined);

  // And with nothing in between, the async write is what stays.
  await store.saveAsync('w1', 'newest');
  assert.equal(store.load('w1'), 'newest');
});

test('the store keeps a synchronous save only while an async write could still land after it: nothing is held for idle workers', async (t) => {
  const data = mkdtempSync(path.join(tmpdir(), 'scrollback-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const store = new ScrollbackStore(data);
  const held = () => (store as unknown as { settled: Map<string, unknown>; inFlight: Map<string, number> });
  // No write in flight: a shutdown save, a terminal replaced, a worker sent home hold nothing.
  store.save('idle', 'x'.repeat(100_000));
  store.remove('gone');
  assert.equal(held().settled.size, 0);
  // One in flight: the save that comes meanwhile is held until that write has landed, then let go.
  const slow = store.saveAsync('busy', 'older');
  store.save('busy', 'newer');
  assert.equal(held().settled.size, 1);
  await slow;
  assert.equal(store.load('busy'), 'newer');
  assert.equal(held().settled.size, 0);
  assert.equal(held().inFlight.size, 0);
});

test("the saver says whose write is in flight, so shutdown saves it synchronously too", async () => {
  let release!: () => void;
  const saver = new ScrollbackSaver<Savable>({ tail: () => 'x', write: () => new Promise<void>((r) => (release = r)) });
  const w = desk('a');
  const pass = saver.pass([w]);
  assert.equal(w.unsaved, false, 'cleared as its write starts');
  assert.equal(saver.writing('a'), true);
  assert.equal(saver.writing('b'), false);
  release();
  await pass;
  assert.equal(saver.writing('a'), false);
});

test('prune at startup also clears temp files an office that stopped mid-write left', () => {
  const data = mkdtempSync(path.join(tmpdir(), 'scrollback-'));
  try {
    const dir = path.join(data, 'scrollback');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'keep.ansi'), 'k');
    writeFileSync(path.join(dir, 'keep.ansi.3.tmp'), 'half');
    writeFileSync(path.join(dir, 'left.ansi'), 'l');
    new ScrollbackStore(data).prune(new Set(['keep']));
    assert.deepEqual(readdirSync(dir), ['keep.ansi']);
    assert.equal(readFileSync(path.join(dir, 'keep.ansi'), 'utf8'), 'k');
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});
