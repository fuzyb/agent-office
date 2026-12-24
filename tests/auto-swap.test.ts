import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AutoSwap, CHIEF_LIMIT, DESK_LIMIT, parseLimit } from '../src/server/auto-swap.js';
import { ChiefWake } from '../src/server/chief-wake.js';
import { startChiefWaker } from '../src/server/office/chief-wake.js';
import { WorkerTrees } from '../src/server/workers/worktree.js';
import { nextName, startAutoSwap } from '../src/server/office/auto-swap.js';
import { claude } from '../src/server/providers/claude.js';
import { SessionTails, TAILS, readTail } from '../src/server/session-tail.js';
import { restoreTracker } from '../src/server/usage.js';
import { IcathosReads } from '../src/server/workers/icathos-reads.js';
import { Worktrees, describeWork } from '../src/server/worktrees.js';
import { settingsHandlers } from '../src/server/ws/handlers/settings.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

type T = { after(fn: () => void): void };
function folder(t: T): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'auto-swap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

// --- A session's size, from its own log ---------------------------------------------------------------

const at = (min: number) => new Date(Date.UTC(2030, 0, 1, 0, min)).toISOString();
const turn = (min: number, tokens: [number, number, number], text?: string, more: object = {}) =>
  JSON.stringify({ type: 'assistant', timestamp: at(min), message: { role: 'assistant', model: 'claude-opus-5-5', usage: { input_tokens: tokens[0], cache_read_input_tokens: tokens[1], cache_creation_input_tokens: tokens[2], output_tokens: 9999 }, content: text ? [{ type: 'text', text }] : [{ type: 'tool_use', name: 'Bash', input: {} }] }, ...more });
const compacted = (min: number, trigger: string) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: at(min), compactMetadata: { trigger, preTokens: 190_000, postTokens: 12_000 } });

test("a session's size is what its latest turn sent, not a total, and not a subagent's or a placeholder's", () => {
  const tail = readTail([
    turn(1, [5, 90_000, 5000], 'first'),
    turn(2, [10, 100_000, 2000], 'HANDOFF\nx'),
    turn(3, [3, 110_000, 1000]),
    turn(4, [1, 1, 1], 'sub', { isSidechain: true }),
    JSON.stringify({ type: 'assistant', timestamp: at(5), message: { role: 'assistant', model: '<synthetic>', usage: { input_tokens: 0 }, content: [] } }),
    '{"type":"assistant","message":{"usage"',
  ]);
  assert.deepEqual(tail, { tokens: 111_003, model: 'claude-opus-5-5', turnAt: Date.parse(at(3)), reply: { text: 'HANDOFF\nx', at: Date.parse(at(2)) } });
  assert.equal(readTail(['{"type":"user"}']), undefined);
});

test('a compaction in the log counts until a turn is answered after it, and only one Claude Code made by itself', () => {
  assert.deepEqual(readTail([turn(1, [0, 190_000, 0]), compacted(2, 'auto')]), { tokens: 12_000, compactedAt: Date.parse(at(2)) });
  assert.deepEqual(readTail([turn(1, [0, 190_000, 0]), compacted(2, 'manual')]), { tokens: 12_000 });
  assert.equal(readTail([compacted(2, 'auto'), turn(3, [0, 15_000, 0])])!.compactedAt, undefined);
});

test("only the end of a worker's own log is read, further back only while it says nothing, and again only once it changed", async (t) => {
  const home = folder(t);
  mkdirSync(path.join(home, 'projects', 'p'), { recursive: true });
  const sessionId = '0b0f7e6e-1111-4222-8333-444455556666';
  const file = path.join(home, 'projects', 'p', `${sessionId}.jsonl`);
  const filler = (bytes: number) => `${JSON.stringify({ type: 'user', message: 'x'.repeat(bytes) })}\n`;
  writeFileSync(file, `${turn(1, [0, 111_000, 0], 'hello')}\n${filler(TAILS[0] + 10)}`);
  const ref = { provider: 'claude' as const, file, sessionId, home };
  const tails = new SessionTails();
  const first = await tails.read('w', [ref]);
  assert.equal(first!.tokens, 111_000);
  assert.equal(await tails.read('w', [ref]), first, 'not read again');
  appendFileSync(file, `${turn(2, [0, 120_000, 0], 'more')}\n`);
  assert.equal((await tails.read('w', [ref]))!.tokens, 120_000);
  // Past the most that is read, it has no size, rather than the whole file being read.
  appendFileSync(file, filler(TAILS.at(-1)! + 10));
  assert.equal(await tails.read('w', [ref]), undefined);
  // Never a file outside the worker's own config folder.
  assert.equal(await tails.read('x', [{ ...ref, home: path.join(home, 'projects') }]), undefined);
  assert.doesNotMatch(readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'session-tail.ts'), 'utf8'), /readFileSync|readSync|openSync/);
});

// --- What the hooks say -------------------------------------------------------------------------------

test("a worker's hooks tell its window and a coming compaction, without touching its status", () => {
  const info = { id: 'w', kind: 'agent', provider: 'claude', status: 'done', sessionId: 's' } as WorkerInfo;
  const h = { info, tracker: { files: {} } as any, setStatus: (s: any) => void (info.status = s), emit() {}, persist() {}, notePrompt() {}, noteTool() {}, notePr() {}, clearTask() {}, scheduleScan() {}, prompt: () => undefined } as any;
  claude.hook!.handle(h, 'PreCompact', { session_id: 's', trigger: 'manual', context_window: { context_window_size: 1_000_000 } });
  assert.equal(h.tracker.window, 1_000_000);
  assert.equal(h.tracker.compactAt, undefined);
  claude.hook!.handle(h, 'PreCompact', { session_id: 's', trigger: 'auto', context_window: { context_window_size: 'no' } });
  assert.ok(h.tracker.compactAt > 0);
  assert.equal(h.tracker.window, 1_000_000);
  assert.equal(info.status, 'done');
  const reads = new IcathosReads({ worker: () => ({ info, tracker: h.tracker }) as any, cwd: () => '' });
  assert.deepEqual(reads.session('w'), { refs: [], window: 1_000_000, compactAt: h.tracker.compactAt });
  const back = restoreTracker({ ...h.tracker });
  assert.deepEqual([back.window, back.compactAt], [1_000_000, undefined]);
});

test('Claude workers are started with a PreCompact hook', () => {
  assert.match(readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'providers', 'claude.ts'), 'utf8'), /\['PreCompact', undefined\]/);
});

// --- The setting --------------------------------------------------------------------------------------

test('auto-swap is off with its default limits until set, and is kept in its own file', (t) => {
  const dir = folder(t);
  const states: unknown[] = [];
  const s = new AutoSwap(dir, (x) => states.push(x));
  assert.deepEqual(s.state(), { on: false, chiefLimit: 250_000, deskLimit: 200_000 });
  s.set({ on: true, deskLimit: 150_000 }, 'Ada');
  s.note(false, 'kept x', 5);
  assert.equal(states.length, 2);
  const again = new AutoSwap(dir, () => {}).state();
  assert.deepEqual({ ...again, at: 0 }, { on: true, chiefLimit: 250_000, deskLimit: 150_000, by: 'Ada', at: 0, last: { at: 5, ok: false, text: 'kept x' } });
  writeFileSync(path.join(dir, 'auto-swap.json'), '{"on":"yes","chiefLimit":3,"deskLimit":"x"}');
  assert.deepEqual(new AutoSwap(dir, () => {}).state(), { on: false, chiefLimit: CHIEF_LIMIT, deskLimit: DESK_LIMIT });
  for (const bad of [0, 99_999, 900_001, 1.5, NaN, '200000', null]) assert.equal(parseLimit(bad), undefined);
});

test('only an admin sets it, and only to limits in range', (t) => {
  const autoSwap = new AutoSwap(folder(t), () => {});
  let admin = false;
  const warned: string[] = [];
  const said: string[] = [];
  const ctx = { autoSwap, meOf: () => ({ admin }), warn: (_c: unknown, x: string) => void warned.push(x), toastAll: (x: string) => void said.push(x) } as any;
  const send = (m: object) => settingsHandlers['autoSwap.set'](ctx, { accountId: 'a', peer: { name: 'Ada' } } as any, { t: 'autoSwap.set', ...m } as any);
  send({ on: true, chiefLimit: 100_000 });
  assert.deepEqual([autoSwap.state().on, autoSwap.state().chiefLimit, warned.length], [false, 250_000, 1]);
  admin = true;
  send({ on: true, deskLimit: 10 });
  assert.deepEqual([autoSwap.state().on, warned.length], [false, 2]);
  send({ on: true });
  send({ on: true });
  send({ chiefLimit: 300_000 });
  assert.deepEqual([autoSwap.state().on, autoSwap.state().chiefLimit, autoSwap.state().deskLimit, autoSwap.state().by], [true, 300_000, 200_000, 'Ada']);
  assert.equal(said.length, 2);
});

// --- The office's side --------------------------------------------------------------------------------

test('a fresh worker is named after the old one, never longer than it needs to be', () => {
  const none = () => false;
  assert.equal(nextName('Mochi', none), 'Mochi 2');
  assert.equal(nextName('Mochi 2', none), 'Mochi 3');
  assert.equal(nextName('Mochi', (n) => n === 'Mochi 2'), 'Mochi 3');
  assert.equal(nextName('A Rather Long Name', none), 'A Rather Long Na 2');
  assert.equal(nextName('Twelve Chars', none), 'Twelve Cha 2');
});

test('the office hires the same model, account and label, passes on an open pull request, and skips the queue, reviews and used-up usage', async (t) => {
  const dir = folder(t);
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, 'projects', 'p'), { recursive: true });
  const sessionId = '0b0f7e6e-1111-4222-8333-444455556666';
  const file = path.join(home, 'projects', 'p', `${sessionId}.jsonl`);
  const say = (tokens: number, text: string) => writeFileSync(file, `${JSON.stringify({ type: 'assistant', timestamp: new Date(Date.now() + 1000).toISOString(), message: { role: 'assistant', model: 'claude-haiku-4-5', usage: { input_tokens: tokens }, content: [{ type: 'text', text }] } })}\n`);
  say(170_000, 'hello');
  const old = { id: 'old', kind: 'agent', provider: 'claude', model: 'haiku', effort: undefined, name: 'Mochi', role: 'reviewer', deskId: 'desk-1', status: 'done', viewers: [], prompt: 'brief', worktree: { path: 'x', branch: 'b' }, pr: { number: 7, url: 'https://github.com/o/r/pull/7' } } as unknown as WorkerInfo;
  const list = [old];
  const spawned: unknown[][] = [];
  const linked: unknown[] = [];
  const typed: string[] = [];
  const tasks: any[] = [{ workerId: 'old', status: 'running' }];
  const assignments: any[] = [{ workerId: 'old' }];
  const limits = { at: 1, windows: [{ pct: 100 }] };
  const f = {
    id: 'f', plan: { wing: 0 }, landed: () => undefined, sendHome: async () => ({}),
    github: { pulls: { items: [{ number: 7, state: 'OPEN', url: 'https://github.com/o/r/pull/7', headRefName: 'b' }] } },
    queue: { state: () => ({ tasks }) }, qa: { store: { assignments } },
    workers: {
      list: () => list, get: (id: string) => list.find((w) => w.id === id), deskOccupied: (d: string) => d === 'desk-1', fetchBase: async () => {}, ownerOf: () => 'acct',
      icathos: { session: (id: string) => ({ refs: id === 'old' ? [{ provider: 'claude', file, sessionId, home }] : [] }) },
      inspectWorktree: async () => ({ exists: true, dirty: 0, ahead: 1, unpushed: 0 }), holdsWork: async () => false,
      prompt: (_id: string, text: string) => void typed.push(text), linkPr: (...a: unknown[]) => void linked.push(a),
      spawn: (...a: unknown[]) => (spawned.push(a), 'stop here'),
    },
  };
  const autoSwap = new AutoSwap(dir, () => {});
  autoSwap.set({ on: true }, 'Ada');
  const ctx = { cfg: { dataDir: dir }, autoSwap, chiefWake: { target: () => null, set() {} }, floors: new Map([['f', f]]), leaveOnMerge: { on: false }, ledger: {}, machine: { full: () => undefined }, accounts: { get: () => ({}) }, signins: { claudeKey: () => 'own' }, accountLimits: new Map([['acct', { reader: { state: limits } }]]), toastFloor() {} } as any;
  const runner = startAutoSwap(ctx);
  t.after(() => runner.stop());
  await runner.tick();
  tasks.length = 0;
  await runner.tick();
  assignments[0].evidenceId = 'given';
  await runner.tick();
  assert.deepEqual(typed, [], 'a running task, then a review to give, then used-up usage');
  limits.windows[0].pct = 50;
  await runner.tick();
  assert.equal(typed.length, 1, 'past 160k on a 200k window');
  say(171_000, 'HANDOFF\nAll pushed.');
  await runner.tick();
  assert.equal(spawned.length, 1);
  const [desk, by, prompt, worktree, kind, provider, model, , , owner, , , asked] = spawned[0];
  assert.notEqual(desk, 'desk-1');
  assert.deepEqual([by, worktree, kind, provider, model, owner, asked], ['Auto-swap', true, 'agent', 'claude', 'haiku', 'acct', { name: 'Mochi 2', role: 'reviewer' }]);
  assert.match(String(prompt), /All pushed\./);
  assert.equal(autoSwap.state().last?.ok, false);
});

test("a stopped Chief is resumed the office's own way, and when that and hiring fail the floor and the team's channel hear of it", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const chief = { id: 'c', kind: 'agent', provider: 'claude', name: 'Boss', deskId: 'desk-1', status: 'exited', exitCode: 1, sessionId: 's', viewers: [], prompt: 'brief' } as unknown as WorkerInfo;
  const resumed: unknown[] = [];
  const said: string[] = [];
  const f = {
    id: 'f', plan: { wing: 0 }, landed: () => undefined, github: { pulls: { items: [{ number: 1, state: 'OPEN' }] } }, queue: { state: () => ({ tasks: [] }) }, qa: { store: { assignments: [] } },
    workers: { list: () => [chief], deskOccupied: () => false, ownerOf: () => undefined, icathos: { session: () => ({ refs: [] }) }, resume: (...a: unknown[]) => (resumed.push(a), 'its worktree is gone') },
  };
  const autoSwap = new AutoSwap(folder(t), () => {});
  autoSwap.set({ on: true }, 'Ada');
  const ctx = { cfg: { dataDir: folder(t) }, autoSwap, chiefWake: { target: () => ({ floor: 'f', worker: 'c', name: 'Boss' }) }, floors: new Map([['f', f]]), leaveOnMerge: {}, ledger: {}, machine: { full: () => 'The office is full' }, limits: { state: { at: 1, windows: [{ pct: 5 }] } }, toastFloor: (_f: unknown, x: string) => void said.push(`floor: ${x}`), webhook: { notice: (x: string) => void said.push(`channel: ${x}`) } } as any;
  const runner = startAutoSwap(ctx);
  t.after(() => runner.stop());
  await runner.tick();
  assert.deepEqual(resumed, []);
  t.mock.timers.setTime(1_700_000_000_000 + 3 * 60_000);
  await runner.tick();
  assert.deepEqual(resumed, [['c', 'Read issue #26 and continue']]);
  assert.equal(said.length, 2);
  assert.match(said[0], /^floor: .*Boss is down.*worktree is gone.*office is full/);
  assert.match(said[1], /^channel: .*Boss is down.*couldn't be resumed\).*office is full/);
});

test('the wake-up itself moves to the fresh Chief, on disk too, and wakes nobody meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const dir = folder(t);
  const file = (id: string) => path.join(dir, 'projects', 'p', `${id}.jsonl`);
  mkdirSync(path.dirname(file('x')), { recursive: true });
  const say = (id: string, tokens: number, text: string) => writeFileSync(file(id), `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-haiku-4-5', usage: { input_tokens: tokens }, content: [{ type: 'text', text }] } })}\n`);
  const make = (id: string, name: string) => ({ id, kind: 'agent', provider: 'claude', name, deskId: 'desk-1', status: 'done', viewers: [], prompt: 'brief' }) as unknown as WorkerInfo;
  const ids = { old: '0b0f7e6e-1111-4222-8333-444455556666', fresh: '0b0f7e6e-1111-4222-8333-444455557777' } as Record<string, string>;
  let list = [make('old', 'Boss')];
  const typed: string[] = [];
  const f = {
    id: 'f', plan: { wing: 0 }, landed: () => undefined, github: { pulls: { items: [{ number: 1, state: 'OPEN' }] } }, queue: { state: () => ({ tasks: [] }) }, qa: { store: { assignments: [] } },
    sendHome: async (id: string) => ((list = list.filter((w) => w.id !== id)), {}),
    workers: {
      list: () => list, deskOccupied: (d: string) => d === 'desk-1', ownerOf: () => undefined, inspectWorktree: async () => undefined,
      icathos: { session: (id: string) => ({ refs: [{ provider: 'claude', file: file(ids[id]), sessionId: ids[id], home: dir }] }) },
      prompt: (id: string, text: string) => void typed.push(`${id}: ${text}`),
      spawn: () => (list.push(make('fresh', 'Boss 2')), list.at(-1)),
    },
  };
  const autoSwap = new AutoSwap(dir, () => {});
  autoSwap.set({ on: true }, 'Ada');
  const chiefWake = new ChiefWake(dir, () => {});
  chiefWake.set({ floor: 'f', worker: 'old', name: 'Boss' }, 'Ada');
  const ctx = { cfg: { dataDir: dir }, autoSwap, chiefWake, floors: new Map([['f', f]]), leaveOnMerge: {}, ledger: {}, machine: { full: () => undefined }, limits: { state: { at: 1, windows: [{ pct: 5 }] } }, toastFloor() {}, webhook: { notice() {} } } as any;
  const runner = startAutoSwap(ctx);
  const waker = startChiefWaker(ctx, (id) => runner.swapping(id));
  t.after(() => (runner.stop(), waker.stop()));
  say(ids.old, 170_000, 'hello');
  waker.tick();
  await runner.tick();
  assert.match(typed[0], /^old: .*about to replace you/);
  t.mock.timers.setTime(1_700_000_000_000 + 20 * 60_000);
  assert.equal(waker.tick(), undefined, 'one being swapped is not woken');
  assert.equal(typed.length, 1);
  say(ids.old, 171_000, 'HANDOFF\nAll pushed.');
  await runner.tick();
  assert.equal(new ChiefWake(dir, () => {}).target()?.worker, 'old');
  say(ids.fresh, 20_000, 'READY');
  await runner.tick();
  assert.deepEqual(new ChiefWake(dir, () => {}).target(), { floor: 'f', worker: 'fresh', name: 'Boss 2' });
  assert.deepEqual(list.map((w) => w.id), ['fresh']);
});

test('a swap sends the old one home with no force: what is written after the last look at its worktree is still there', async (t) => {
  const root = folder(t);
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'a');
  git(root, 'worktree', 'add', '-q', '-b', 'office/boss', 'wt');
  const wt = path.join(root, 'wt');
  const trees = new Worktrees(root);
  // A job it left running writes right after every look the office takes.
  const inspect = trees.inspect.bind(trees);
  trees.inspect = async (...a) => {
    const seen = await inspect(...a);
    writeFileSync(path.join(wt, 'late.txt'), 'x');
    return seen;
  };
  const chief = { id: 'c', kind: 'agent', provider: 'claude', name: 'Boss', deskId: 'desk-1', status: 'exited', exitCode: 1, sessionId: 's', viewers: [], prompt: 'brief', worktree: { path: 'wt', branch: 'office/boss' } } as unknown as WorkerInfo;
  let list = [chief];
  const how: unknown[] = [];
  const told: string[] = [];
  const f = {
    id: 'f', plan: { wing: 0 }, landed: () => undefined, github: { pulls: { items: [{ number: 1, state: 'OPEN' }] } }, queue: { state: () => ({ tasks: [] }) }, qa: { store: { assignments: [] } },
    sendHome: async (id: string, cleanup?: 'keep') => {
      const info = list.find((w) => w.id === id)!;
      list = list.filter((w) => w !== info);
      how.push(cleanup);
      return new WorkerTrees({ trees } as any).sendHome(info, cleanup);
    },
    workers: {
      list: () => list, deskOccupied: (d: string) => d === 'desk-1', ownerOf: () => undefined, fetchBase: async () => {}, resume: () => 'no', prompt() {},
      inspectWorktree: async () => ({ exists: true, dirty: 0, ahead: 0, unpushed: 0 }),
      icathos: { session: (id: string) => ({ refs: id === 'n' ? [{ provider: 'claude', file, sessionId, home: root }] : [] }) },
      spawn: () => (list.push({ ...chief, id: 'n', name: 'Boss 2', status: 'done', worktree: undefined }), list.at(-1)),
    },
  };
  const sessionId = '0b0f7e6e-1111-4222-8333-444455556666';
  const file = path.join(root, 'projects', 'p', `${sessionId}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  const dir = folder(t);
  const autoSwap = new AutoSwap(dir, () => {});
  autoSwap.set({ on: true }, 'Ada');
  const chiefWake = new ChiefWake(dir, () => {});
  chiefWake.set({ floor: 'f', worker: 'c', name: 'Boss' }, 'Ada');
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const runner = startAutoSwap({ cfg: { dataDir: dir }, autoSwap, chiefWake, floors: new Map([['f', f]]), leaveOnMerge: {}, ledger: {}, machine: { full: () => undefined }, limits: { state: { at: 1, windows: [{ pct: 5 }] } }, toastFloor: (_f: unknown, x: string) => void told.push(x), webhook: { notice() {} } } as any);
  t.after(() => runner.stop());
  await runner.tick();
  t.mock.timers.setTime(1_700_000_000_000 + 3 * 60_000);
  await runner.tick();
  writeFileSync(file, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-haiku-4-5', usage: { input_tokens: 9 }, content: [{ type: 'text', text: 'READY' }] } })}\n`);
  await runner.tick();
  assert.equal(chiefWake.target()?.worker, 'n');
  assert.deepEqual([list.map((w) => w.id), how], [['n'], [undefined]]);
  assert.ok(existsSync(path.join(wt, 'late.txt')), 'its folder is there');
  assert.ok(git(root, 'rev-parse', 'office/boss'), 'and its branch');
  assert.match(told.join('\n'), /Kept Boss's worktree and branch office\/boss — it has new uncommitted changes/);
});

test('work a swap would delete is seen: a nested worktree, commits left on a detached HEAD, and new files git was told to hide', async (t) => {
  const root = folder(t);
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, '.gitignore'), 'wt*\ninner\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'a');
  const trees = new Worktrees(root);
  const make = (n: string) => (git(root, 'worktree', 'add', '-q', '-b', `my/${n}`, n), path.join(root, n));
  const holds = async (n: string) => describeWork(await trees.inspect({ path: n, branch: `my/${n}` }));
  const [a, b, c] = ['wt-a', 'wt-b', 'wt-c'].map(make);
  assert.equal(await holds('wt-a'), '');
  git(a, 'worktree', 'add', '-q', '-b', 'sub', 'inner');
  assert.equal(await holds('wt-a'), '1 other worktree inside it');
  // Looked at another commit, amended, came back: nothing is left behind by that.
  git(b, 'checkout', '-q', '--detach');
  git(b, 'checkout', '-q', 'my/wt-b');
  assert.equal(await holds('wt-b'), '');
  git(b, 'checkout', '-q', '--detach');
  git(b, 'commit', '-q', '--allow-empty', '-m', 'lost');
  git(b, 'checkout', '-q', 'my/wt-b');
  assert.equal(await holds('wt-b'), '1 unpushed commit');
  git(root, 'config', 'status.showUntrackedFiles', 'no');
  writeFileSync(path.join(c, 'new.txt'), 'x');
  assert.equal(await holds('wt-c'), '1 uncommitted change');
});

test('commits on a detached HEAD count as unpushed work', async (t) => {
  const root = folder(t);
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'a');
  git(root, 'worktree', 'add', '-q', '-b', 'mine', 'wt');
  const wt = path.join(root, 'wt');
  const trees = new Worktrees(root);
  assert.equal(describeWork(await trees.inspect({ path: 'wt', branch: 'mine' })), '');
  git(wt, 'checkout', '-q', '--detach');
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'b');
  assert.equal(describeWork(await trees.inspect({ path: 'wt', branch: 'mine' })), '1 unpushed commit');
});
