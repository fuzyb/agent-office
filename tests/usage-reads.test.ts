// The office reading plan usage for itself with no page open (office/usage-reads.ts), and what that lets go on
// after a restart. The clock is a fake one, and `claude` is a stand-in: nothing here asks the real service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WAKE_AFTER_MS, WAKE_PROMPT } from '../src/server/chief-wake.js';
import { PlanLimitsReader, noNetwork } from '../src/server/limits.js';
import { createServices } from '../src/server/office/services.js';
import { startTimers } from '../src/server/office/timers.js';
import { usageHeld } from '../src/server/office/usage-held.js';
import { accountReader, startUsageReads, usageNeeds } from '../src/server/office/usage-reads.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

type T = import('node:test').TestContext;
const MIN = 60_000;
const START = 1_700_000_000_000;

function folder(t: T): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'usage-reads-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

/** What `claude` answers: this much of the week used, or null when it can't say. */
const used = (pct: number) => ({ subscription_type: 'max', rate_limits: { five_hour: { utilization: 1 }, seven_day: { utilization: pct } } });

interface Desk {
  id: string;
  /** The account it runs as; none: the office. */
  owner?: string;
  provider?: string;
  status?: string;
  paused?: object;
}

/** An office with nobody in it. `answers` is what each plan ('office', or an account) says when asked; `asked` counts it. */
function office(t: T, desks: Desk[], on: { wake?: string; swap?: boolean }, dataDir = folder(t)) {
  const answers: Record<string, unknown> = {};
  const net = { off: false };
  const asked: Record<string, number> = {};
  const accounts = new Set(desks.flatMap((d) => d.owner ?? []));
  /** What each account's Claude signs in with; undefined: the office's own sign-in. */
  const keys: Record<string, string | undefined> = Object.fromEntries([...accounts].map((a) => [a, `key-${a}`]));
  const typed: string[] = [];
  const list = desks.map((d) => ({ kind: 'agent', provider: 'claude', name: d.id, status: 'done', viewers: [], ...d }) as unknown as WorkerInfo);
  const pulls = [{ number: 1, state: 'OPEN' }];
  const floor = {
    id: 'f',
    github: { pulls: { items: pulls } },
    queue: { state: () => ({ tasks: [] }) },
    workers: { list: () => list, ownerOf: (id: string) => desks.find((d) => d.id === id)?.owner, prompt: (id: string, text: string) => void typed.push(`${id}: ${text}`) },
  };
  const reader = (who: string, wanted: () => boolean) =>
    new PlanLimitsReader('claude', {}, wanted, () => {}, async () => {
      asked[who] = (asked[who] ?? 0) + 1;
      return answers[who] ?? null;
    }, async () => net.off);
  const codex = { asked: 0, state: { at: 1, windows: [{ label: 'Week', pct: 5 }] }, refresh: () => void codex.asked++ };
  const ctx = {
    cfg: { dataDir }, floors: new Map([['f', floor]]),
    chiefWake: { get on() { return !!on.wake; }, target: () => (on.wake ? { floor: 'f', worker: on.wake, name: on.wake } : null) },
    autoSwap: { state: () => ({ on: !!on.swap }) },
    accounts: { get: (id: string) => (accounts.has(id) ? { id } : undefined) },
    signins: { claudeKey: (id: string) => keys[id] },
    accountLimits: new Map(), codexLimits: codex, toastFloor() {}, clients: new Map(), sweepShellViewers: () => 0,
  } as any;
  ctx.limits = reader('office', () => usageNeeds(ctx).office);
  ctx.accountLimitsOf = (id: string) => accountReader(ctx.accountLimits, id, keys[id], () => reader(id, () => usageNeeds(ctx).accounts.has(id)));
  const stops: (() => void)[] = [];
  const start = () => stops.push(startUsageReads(ctx));
  const stop = () => {
    for (const s of stops.splice(0)) s();
    ctx.limits.close();
    for (const a of ctx.accountLimits.values()) a.reader.close();
  };
  t.after(stop);
  return { ctx, on, net, answers, asked, accounts, keys, typed, list, pulls, codex, stops, start, stop, held: (id: string) => usageHeld(ctx, list.find((w) => w.id === id)!, 'f') };
}

const fakeClock = (t: T) => t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: START });
/** Lets time pass in short steps, with every read that starts in one finished before the next. */
async function pass(t: T, ms: number) {
  for (let left = ms; left > 0; left -= 5000) {
    t.mock.timers.tick(Math.min(left, 5000));
    await new Promise((r) => setImmediate(r));
  }
}

test('with both features off nothing is read, whoever works there', async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a', owner: 'ann' }, { id: 'b' }, { id: 'c', provider: 'codex' }], {});
  o.start();
  await pass(t, 60 * MIN);
  assert.deepEqual([o.asked, o.codex.asked, o.ctx.accountLimits.size], [{}, 0, 0]);
});

for (const on of [{ wake: 'a' }, { swap: true }]) {
  test(`with ${on.wake ? 'the wake-up' : 'auto-swap'} on, every plan a worker runs on is read from the start with no page open, each for itself`, async (t) => {
    fakeClock(t);
    const o = office(t, [{ id: 'a', owner: 'ann' }, { id: 'a2', owner: 'ann' }, { id: 'b', owner: 'bob' }, { id: 'c' }], on);
    Object.assign(o.answers, { ann: used(40), bob: used(100), office: used(10) });
    assert.equal(o.held('a'), true, 'unknown holds');
    o.start();
    await pass(t, 5000);
    assert.deepEqual(o.asked, { ann: 1, bob: 1, office: 1 });
    assert.deepEqual(['a', 'a2', 'b', 'c'].map(o.held), [false, false, true, false]);
    assert.equal(o.codex.asked, 0, 'no worker runs on Codex');
    // And it goes on, at the reader's own pace.
    await pass(t, 10 * MIN);
    assert.ok(o.asked.ann >= 4 && o.asked.ann <= 6, `${o.asked.ann} reads in 10 minutes`);
  });
}

test('usage that stays unknown holds, and is asked for again', async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a', owner: 'ann' }], { wake: 'a' });
  o.start();
  await pass(t, 5 * MIN);
  assert.ok(o.asked.ann >= 2);
  assert.equal(o.held('a'), true);
  o.answers.ann = used(20);
  await pass(t, 15 * MIN);
  assert.equal(o.held('a'), false);
});

test("a `claude` that can't even be started is a failed read, not a crash", async (t) => {
  fakeClock(t);
  let tries = 0;
  const reader = new PlanLimitsReader('claude', {}, () => true, () => {}, async () => {
    tries++;
    throw new Error('EINVAL');
  }, async () => false);
  t.after(() => reader.close());
  await pass(t, 5 * MIN);
  assert.ok(tries >= 2);
  assert.equal(reader.state.at, 0);
});

for (const where of ['wanted', 'onChange'] as const) {
  test(`an unexpected error in ${where} doesn't stop a reader: it reads again`, async (t) => {
    fakeClock(t);
    let broken = true;
    let tries = 0;
    const hit = (at: string) => {
      if (at === where && broken) throw new Error('disk');
    };
    const said = t.mock.method(console, 'error', () => {});
    const reader = new PlanLimitsReader('claude', {}, () => (hit('wanted'), true), () => hit('onChange'), async () => (tries++, used(5)), async () => false);
    t.after(() => reader.close());
    await pass(t, MIN);
    assert.equal(said.mock.callCount(), 1);
    broken = false;
    const before = tries;
    await pass(t, 10 * MIN);
    assert.ok(tries >= before + 4, `${tries - before} reads in 10 minutes`);
    assert.equal(reader.state.windows.length, 2);
  });
}

// With no network `claude` may fail, or answer without any limits.
for (const answer of [null, { rate_limits_available: false, rate_limits: null }]) {
  test(`with no network at the start, usage is known within minutes of it coming back (${answer ? 'no limits' : 'no answer'})`, async (t) => {
    fakeClock(t);
    const o = office(t, [{ id: 'a', owner: 'ann' }], { wake: 'a' });
    o.net.off = true;
    o.answers.ann = answer;
    o.start();
    await pass(t, 21 * MIN);
    assert.equal(o.held('a'), true);
    o.net.off = false;
    o.answers.ann = used(5);
    await pass(t, 2 * MIN + 5000);
    assert.equal(o.held('a'), false);
  });

  test(`with a network, a service that gives nothing is left alone for as long as before (${answer ? 'no limits' : 'no answer'})`, async (t) => {
    fakeClock(t);
    const o = office(t, [{ id: 'a', owner: 'ann' }], { wake: 'a' });
    o.answers.ann = answer;
    o.start();
    await pass(t, 13 * MIN);
    assert.equal(o.asked.ann, answer ? 1 : 3);
  });
}

test('no network is a name that cannot be looked up; behind a proxy that says nothing', async () => {
  const gone = async () => { throw new Error('ENOTFOUND'); };
  assert.equal(await noNetwork({}, gone), true);
  assert.equal(await noNetwork({}, async () => ({})), false);
  assert.equal(await noNetwork({ https_proxy: 'http://proxy' }, gone), false);
});

test('a plan read as used up is read again until it has reset', async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a', owner: 'ann' }], { wake: 'a' });
  o.answers.ann = used(100);
  o.start();
  await pass(t, 30 * MIN);
  assert.equal(o.held('a'), true);
  o.answers.ann = used(0);
  await pass(t, 2 * MIN + 5000);
  assert.equal(o.held('a'), false);
});

test('switched off, the reads stop; switched on again, an old reading is replaced at once', async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a', owner: 'ann' }], { wake: 'a' });
  o.answers.ann = used(100);
  o.start();
  await pass(t, MIN);
  o.on.wake = undefined;
  await pass(t, 5 * MIN);
  const before = o.asked.ann;
  await pass(t, 60 * MIN + 30_000);
  assert.equal(o.asked.ann, before);
  o.answers.ann = used(3);
  o.on.wake = 'a';
  await pass(t, 35_000);
  assert.equal(o.asked.ann, before + 1);
  assert.equal(o.held('a'), false);
});

test("a changed sign-in is read afresh, an admin's on the office's own goes by that plan, and an account that's gone is never read", async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a', owner: 'ann' }, { id: 'b', owner: 'bob' }, { id: 'z', owner: 'zed' }], { swap: true });
  o.keys.bob = undefined;
  o.accounts.delete('zed');
  Object.assign(o.answers, { ann: used(100), office: used(10), zed: used(1) });
  o.start();
  await pass(t, MIN);
  assert.deepEqual(['a', 'b', 'z'].map(o.held), [true, false, true]);
  assert.deepEqual([o.asked.bob, o.asked.zed], [undefined, undefined]);
  o.keys.ann = 'another';
  o.answers.ann = used(7);
  await pass(t, 35_000);
  assert.equal(o.held('a'), false);
  // With both off the owner inbox, which asks too, sees what it always did.
  o.on.swap = false;
  assert.equal(o.held('b'), true);
});

test("the office's Codex plan is read only for a worker that runs on it", async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'x', provider: 'codex' }, { id: 'y', provider: 'codex', owner: 'ann' }], { wake: 'x' });
  o.start();
  await pass(t, 5000);
  assert.deepEqual([o.codex.asked, o.asked], [1, {}]);
  assert.deepEqual([o.held('x'), o.held('y')], [false, true]);
});

test("one account's reader that can't be made doesn't stop the others", async (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a', owner: 'ann' }, { id: 'b', owner: 'bob' }], { swap: true });
  const make = o.ctx.accountLimitsOf;
  o.ctx.accountLimitsOf = (id: string) => {
    if (id === 'ann') throw new Error('disk');
    return make(id);
  };
  t.mock.method(console, 'error', () => {});
  o.answers.bob = used(5);
  o.start();
  await pass(t, 5000);
  assert.deepEqual([o.held('a'), o.held('b')], [true, false]);
});

test('a look that throws is caught', (t) => {
  fakeClock(t);
  const o = office(t, [{ id: 'a' }], { wake: 'a' });
  o.ctx.floors = null;
  const said = t.mock.method(console, 'error', () => {});
  assert.doesNotThrow(o.start);
  assert.equal(said.mock.callCount(), 1);
  o.ctx.floors = new Map();
});

test('after a restart with no page open the Chief carries on by itself, once, on its own account', async (t) => {
  fakeClock(t);
  const dir = folder(t);
  const boot = (more: Partial<Desk> = {}, answer: unknown = used(30)) => {
    const o = office(t, [{ id: 'chief', owner: 'ann', ...more }, { id: 'other', owner: 'ann' }], { wake: 'chief' }, dir);
    o.answers.ann = answer;
    o.stops.push(startTimers(o.ctx)); // as the office itself starts them
    return o;
  };
  // Paused, or with its plan used up: not woken, and nothing noted as sent.
  for (const o of [boot({ paused: { by: 'Ann', at: 0 } }), boot({}, used(100)), boot({}, null)]) {
    await pass(t, 5 * MIN);
    assert.deepEqual(o.typed, []);
    o.stop();
  }
  const first = boot();
  await pass(t, 4 * MIN);
  assert.deepEqual(first.typed, [`chief: ${WAKE_PROMPT}`]);
  first.stop();
  // Two crashes within 10 minutes: neither start sends it again.
  for (let i = 0; i < 2; i++) {
    const again = boot();
    await pass(t, 4 * MIN);
    assert.deepEqual(again.typed, [], `restart ${i + 1}`);
    again.stop();
  }
  // The usual 12 minutes still hold after such a start.
  const last = boot();
  await pass(t, WAKE_AFTER_MS - MIN);
  assert.deepEqual(last.typed.length, 0);
  await pass(t, 3 * MIN);
  assert.equal(last.typed.length, 1);
});

/** The office's real services (createServices) with `workers` at their desks, and what each browser was sent. */
function realServices(t: T, workers: { id: string; provider?: string; owner?: string }[], on: { wake?: string }) {
  fakeClock(t);
  const dir = folder(t);
  const sent: { to: string; pct: number }[] = [];
  const floor = { id: 'f', workers: { list: () => workers.map((w) => ({ kind: 'agent', provider: 'claude', ...w })), ownerOf: (id: string) => workers.find((w) => w.id === id)?.owner } };
  const ctx = {
    // No `claude` at that path, so no reader can start one.
    cfg: { dataDir: dir, agentCmd: path.join(dir, 'none', 'claude'), weather: 'clear', realTimeSky: false },
    accounts: { get: (id: string) => (workers.some((w) => w.owner === id) ? { id, role: 'member' } : undefined), unreadableFile: 'x' },
    clients: new Map(), floors: new Map([['f', floor]]), broadcast() {}, toastAll() {},
    sendTo: (c: { id: string }, m: any) => { if (m.t === 'limits') sent.push({ to: c.id, pct: m.state.windows[0].pct }); },
  } as any;
  const services = createServices(ctx);
  services.codexLimits.close();
  t.after(() => {
    services.sky.stop();
    services.themes.stop();
    services.machine.stop();
    services.limits.close();
    for (const a of services.accountLimits.values()) a.reader.close();
    services.ledger.flush();
  });
  Object.assign(ctx, services, { chiefWake: { get on() { return !!on.wake; } } });
  return { ctx, services, dir, sent };
}

test("the office's real readers are wanted with nobody there exactly while a worker needs them", (t) => {
  const on: { wake?: string } = {};
  const { services } = realServices(t, [{ id: 'a', owner: 'annann' }, { id: 'b' }, { id: 'c', provider: 'codex' }], on);
  const own = services.accountLimitsOf('annann')! as any;
  const idle = services.accountLimitsOf('bobbob')! as any;
  const wanted = () => [own.wanted(), idle.wanted(), (services.limits as any).wanted(), (services.codexLimits as any).opts.wanted()];
  assert.deepEqual([own.claude, (services.limits as any).claude], [null, null]);
  assert.deepEqual(wanted(), [false, false, false, false]);
  on.wake = 'a';
  assert.deepEqual(wanted(), [true, false, true, true], 'nobody works on the second account');
  // The same reader its own page would get, and nobody else's page does.
  assert.equal(services.limitsOf({ accountId: 'annann' } as any), own);
  assert.equal(services.limitsOf({} as any), services.limits);
});

test("each account's usage is read on its own sign-in, sent to its own browsers only and kept as its own", (t) => {
  const { ctx, services, dir, sent } = realServices(t, [{ id: 'a', owner: 'annann' }, { id: 'b', owner: 'bobbob' }], { wake: 'a' });
  for (const [id, accountId] of [['ann-1', 'annann'], ['ann-2', 'annann'], ['bob-1', 'bobbob'], ['guest', undefined]]) ctx.clients.set(id, { id, accountId });
  const readers = { annann: services.accountLimitsOf('annann')! as any, bobbob: services.accountLimitsOf('bobbob')! as any, office: services.limits as any };
  assert.equal(readers.annann.env.CLAUDE_CONFIG_DIR, path.join(dir, 'homes', 'annann', 'claude'));
  assert.equal(readers.bobbob.env.CLAUDE_CONFIG_DIR, path.join(dir, 'homes', 'bobbob', 'claude'));
  assert.doesNotMatch(String(readers.office.env.CLAUDE_CONFIG_DIR), /annann|bobbob/);
  const reading = (pct: number) => ({ at: START + pct, windows: [{ label: 'Week', pct }] });
  readers.annann.onChange(reading(11));
  assert.deepEqual(sent.splice(0), [{ to: 'ann-1', pct: 11 }, { to: 'ann-2', pct: 11 }]);
  readers.bobbob.onChange(reading(22));
  assert.deepEqual(sent.splice(0), [{ to: 'bob-1', pct: 22 }]);
  const kept = (account: string | null) => services.ledger.readings.latest('claude', account)?.windows[0].pct;
  assert.deepEqual([kept('annann'), kept('bobbob'), kept(null)], [11, 22, undefined]);
  readers.office.onChange(reading(33));
  assert.deepEqual(sent.splice(0), [{ to: 'guest', pct: 33 }]);
  assert.deepEqual([kept('annann'), kept('bobbob'), kept(null)], [11, 22, 33]);
});
