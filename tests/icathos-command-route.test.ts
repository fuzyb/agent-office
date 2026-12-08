// POST /api/icathos/command (owner decision C, fuzyb/ai-operations-hq#26 7331868919): Icathos's only
// writes. A stand-in office: no real worker, terminal, CLI or network. Every refusal is checked to type
// nothing; every guard against other sites is checked on its own.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  ALLOWED, handleIcathosCommand, icathosRoutes, ICATHOS_COMMAND_PATH, MAX_BODY, MAX_TEXT, parseIcathosCommand, RATE_PER_MINUTE,
  type CommandFloor, type IcathosCtx,
} from '../src/server/http/routes/icathos.js';
import { talkLog } from '../src/server/icathos-talk.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const ORIGIN = 'http://office.test:4800';
const HOST = 'office.test:4800';

function info(id: string, p: Partial<WorkerInfo> & { paused?: unknown } = {}): WorkerInfo {
  return { id, kind: 'agent', provider: 'claude', deskId: 'd', name: id.toUpperCase(), color: '#fff', status: 'idle', acked: true, createdBy: 'x', createdAt: 1, cols: 80, rows: 24, viewers: [], viewerIds: [], ...p } as WorkerInfo;
}

/** Two floors of stand-in workers; every prompt, pause and unpause is recorded, nothing runs. */
function office(opts: { pausable?: boolean } = {}) {
  const prompts: { id: string; text: string; by?: string }[] = [];
  const pauses: string[] = [];
  const make = (id: string, list: WorkerInfo[]): CommandFloor => {
    const workers: CommandFloor['workers'] = {
      get: (wid) => list.find((w) => w.id === wid),
      list: () => list,
      prompt: (wid, text, by) => { prompts.push({ id: wid, text, by }); return undefined; },
    };
    if (opts.pausable !== false) {
      workers.pause = (wid) => {
        const w = list.find((x) => x.id === wid);
        if (!w) return 'No such worker';
        if (w.kind !== 'agent') return `${w.name} is a shell, not an agent`;
        if ((w as { paused?: unknown }).paused) return `${w.name} is already paused`;
        pauses.push(`pause:${wid}`);
        return undefined;
      };
      workers.unpause = (wid) => {
        const w = list.find((x) => x.id === wid);
        if (!w) return 'No such worker';
        if (!(w as { paused?: unknown }).paused) return `${w.name} is not paused`;
        pauses.push(`unpause:${wid}`);
        return undefined;
      };
    }
    return { id, workers };
  };
  const a = make('icathos', [
    info('idle'), info('done', { status: 'done' }), info('working', { status: 'working' }), info('asking', { status: 'needs_input' }),
    info('starting', { status: 'starting' }), info('asleep', { status: 'offline' }), info('exited', { status: 'exited' }),
    info('shell', { kind: 'shell' }), info('held', { paused: { by: 'Sky', at: 1 } }),
  ]);
  const b = make('galexii', [info('g-idle')]);
  const empty = make('empty', [info('sh2', { kind: 'shell' })]);
  const busy = make('busy', [info('b-working', { status: 'working' }), info('b-asking', { status: 'needs_input' })]);
  const floors = new Map([[a.id, a], [b.id, b], [empty.id, empty], [busy.id, busy]]);
  const ctx: IcathosCtx = {
    cfg: { trustProxy: false } as IcathosCtx['cfg'],
    // The caller is always the named owner here, so pause and resume reach the office (Sky's G(b) makes
    // them the owner's alone). Who may is tested in icathos-owner-route.test.ts.
    accounts: { get owner() { return { kind: 'named' as const, id: caller }; } },
    desktopProof: { matches: () => false }, // no desktop app here (S4-M4)
    workerFloor: (id) => [...floors.values()].find((f) => f.workers.get(id)),
    floors,
  };
  return { ctx, prompts, pauses };
}

let account = 0;
/** The account of the call under way (the stand-in office names it the owner). */
let caller = '';
async function call(ctx: IcathosCtx, body: unknown, over: { headers?: Record<string, string | undefined>; method?: string; raw?: string; account?: string; now?: () => number } = {}) {
  const headers: Record<string, string | undefined> = { origin: ORIGIN, host: HOST, 'content-type': 'application/json', 'x-icathos': '1', ...over.headers };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  const raw = over.raw ?? JSON.stringify(body);
  const req = Object.assign(Readable.from([Buffer.from(raw)]), { method: over.method ?? 'POST', headers }) as unknown as http.IncomingMessage;
  const out = { status: 0, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: (b: string) => { out.text = b; } } as unknown as http.ServerResponse;
  const id = over.account ?? `acct-${++account}`; // a fresh rate-limit bucket per call unless shared on purpose
  caller = id;
  await handleIcathosCommand(ctx, { req, res, url: new URL(`http://x${ICATHOS_COMMAND_PATH}`), path: ICATHOS_COMMAND_PATH, session: { account: { id, name: 'Sky' } } } as never, over.now);
  return { status: out.status, json: out.text ? JSON.parse(out.text) : undefined };
}

const talk = (workerId: string, text = 'Stand-up at the war table.') => ({ type: 'worker.talk', workerId, text });

// ── Delivered ────────────────────────────────────────────────────────────────────

test('talk to an idle or done agent: typed once, exactly the text, as the signed-in person; logged as delivered', async () => {
  const o = office();
  const before = talkLog.recent().length;
  const r = await call(o.ctx, talk('idle', '  Ship it\r\nafter review.\u0007 '));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, delivered: ['idle'], refused: [] });
  assert.deepEqual(o.prompts, [{ id: 'idle', text: 'Ship it\nafter review.', by: 'Sky' }]);
  const logged = talkLog.recent().slice(before);
  assert.equal(logged.length, 1);
  assert.deepEqual([logged[0].from, logged[0].to, logged[0].text], [{ kind: 'owner', name: 'Sky' }, { kind: 'worker', workerId: 'idle', name: 'IDLE' }, 'Ship it\nafter review.']);
  const d = await call(o.ctx, { type: 'talk.send', target: { kind: 'worker', workerId: 'done' }, text: 'thanks' });
  assert.deepEqual(d.json.delivered, ['done']);
});

// ── Refused: nothing typed ──────────────────────────────────────────────────────

test('never mid-turn, never into an open prompt, never while starting, never to a stopped, paused or shell worker', async () => {
  const o = office();
  const before = talkLog.recent().length;
  const want: Record<string, string> = { working: 'busy', asking: 'busy', starting: 'busy', asleep: 'not-available', exited: 'not-available', shell: 'invalid', held: 'invalid-transition' };
  for (const [id, code] of Object.entries(want)) {
    const r = await call(o.ctx, talk(id));
    assert.equal(r.status, 200, id);
    assert.equal(r.json.ok, true, id);
    assert.deepEqual(r.json.delivered, [], id);
    assert.equal(r.json.refused[0].code, code, id);
    assert.ok(r.json.refused[0].message.length > 0, id);
  }
  assert.deepEqual(o.prompts, [], 'nothing typed to any of them');
  assert.equal(talkLog.recent().length, before, 'a refused message is never logged');
  assert.equal((await call(o.ctx, talk('nobody'))).json.code, 'unknown-worker');
});

test('a district: only its own agents, each delivered or refused; nothing for an unknown or agentless district', async () => {
  const o = office();
  const r = await call(o.ctx, { type: 'talk.send', target: { kind: 'district', districtId: 'icathos' }, text: 'Stand-up.' });
  assert.deepEqual(r.json.delivered.sort(), ['done', 'idle']);
  assert.deepEqual(r.json.refused.map((x: { workerId: string }) => x.workerId).sort(), ['asking', 'asleep', 'exited', 'held', 'starting', 'working']);
  assert.ok(!o.prompts.some((p) => p.id === 'g-idle' || p.id === 'shell'), 'never another floor, never a shell');
  assert.equal(talkLog.recent().at(-1)!.to.kind, 'district');
  const logged = talkLog.recent().length;
  const none = await call(o.ctx, { type: 'talk.send', target: { kind: 'district', districtId: 'busy' }, text: 'Stand-up.' });
  assert.deepEqual([none.json.ok, none.json.delivered, none.json.refused.length], [true, [], 2]);
  assert.equal(talkLog.recent().length, logged, 'nobody got it: nothing logged');
  assert.equal((await call(o.ctx, { type: 'talk.send', target: { kind: 'district', districtId: 'nowhere' }, text: 'x' })).json.code, 'unknown-district');
  assert.equal((await call(o.ctx, { type: 'talk.send', target: { kind: 'district', districtId: 'empty' }, text: 'x' })).json.code, 'not-available');
});

// ── Pause and resume ─────────────────────────────────────────────────────────────

test('pause and resume go to the office; refusals say why; an office without pause says so', async () => {
  const o = office();
  assert.deepEqual((await call(o.ctx, { type: 'worker.pause', workerId: 'working' })).json, { ok: true, delivered: [], refused: [] });
  assert.deepEqual((await call(o.ctx, { type: 'worker.resume', workerId: 'held' })).json, { ok: true, delivered: [], refused: [] });
  assert.deepEqual(o.pauses, ['pause:working', 'unpause:held']);
  assert.equal((await call(o.ctx, { type: 'worker.pause', workerId: 'held' })).json.code, 'invalid-transition');
  assert.equal((await call(o.ctx, { type: 'worker.resume', workerId: 'idle' })).json.code, 'invalid-transition');
  assert.equal((await call(o.ctx, { type: 'worker.pause', workerId: 'shell' })).json.code, 'invalid');
  assert.equal((await call(o.ctx, { type: 'worker.pause', workerId: 'nobody' })).json.code, 'unknown-worker');
  assert.deepEqual(o.prompts, [], 'pause and resume type nothing');
  const old = office({ pausable: false });
  assert.deepEqual((await call(old.ctx, { type: 'worker.pause', workerId: 'idle' })).json, { ok: false, code: 'not-available', message: 'This office cannot pause workers yet.' });
});

// ── Guards against other sites ───────────────────────────────────────────────────

test('same origin, JSON and the custom header are each required; POST only', async () => {
  const o = office();
  const cases: [string, Parameters<typeof call>[2], number][] = [
    ['no Origin', { headers: { origin: undefined } }, 403],
    ['another site', { headers: { origin: 'https://evil.example' } }, 403],
    ['same host, other port', { headers: { origin: 'http://office.test:9999' } }, 403],
    ['a form', { headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 415],
    ['text/plain', { headers: { 'content-type': 'text/plain' } }, 415],
    ['no content type', { headers: { 'content-type': undefined } }, 415],
    ['no x-icathos', { headers: { 'x-icathos': undefined } }, 403],
    ['x-icathos other', { headers: { 'x-icathos': 'yes' } }, 403],
    ['GET', { method: 'GET' }, 405],
  ];
  for (const [name, over, status] of cases) assert.equal((await call(o.ctx, talk('idle'), over)).status, status, name);
  assert.deepEqual(o.prompts, [], 'none of them reached a worker');
  assert.equal((await call(o.ctx, talk('idle'), { headers: { 'content-type': 'application/json; charset=utf-8' } })).status, 200);
});

test('only the four allowed commands, exactly: other types, extra or missing fields, bad ids and long text are refused', async () => {
  const o = office();
  assert.deepEqual([...ALLOWED], ['worker.talk', 'talk.send', 'worker.pause', 'worker.resume']);
  const bad: unknown[] = [
    { type: 'worker.assign', workerId: 'idle', taskId: 't' },
    // worker.send-home and worker.hire are the owner's commands now (PR-B: icathos-owner-route, icathos-hire-route
    // and icathos-send-home-route tests); a spawn or any other worker command is still refused here.
    { type: 'worker.spawn', deskId: 'd' }, { type: 'gh.merge', number: 1 }, { type: 'queue.add', prompt: 'x' }, { type: 'settings', x: 1 },
    { ...talk('idle'), extra: true },
    { type: 'worker.talk', workerId: 'idle' },
    { type: 'worker.talk', workerId: '../x', text: 'x' },
    { type: 'worker.talk', workerId: 'x'.repeat(65), text: 'x' },
    { type: 'worker.talk', workerId: 'idle', text: '   ' },
    { type: 'worker.talk', workerId: 'idle', text: 'x'.repeat(MAX_TEXT + 1) },
    { type: 'worker.pause', workerId: 'idle', by: 'someone else' },
    { type: 'talk.send', target: { kind: 'chief' }, text: 'x' },
    { type: 'talk.send', target: { kind: 'worker', workerId: 'idle', also: 'g-idle' }, text: 'x' },
    { type: 'talk.send', target: 'idle', text: 'x' },
    [], null, 'worker.talk',
  ];
  for (const b of bad) {
    assert.equal(parseIcathosCommand(b), null, JSON.stringify(b));
    assert.equal((await call(o.ctx, b)).status, 400, JSON.stringify(b));
  }
  assert.deepEqual(o.prompts, []);
  assert.deepEqual(o.pauses, []);
});

test('a body over 8 KB or not JSON is refused; the rate limit holds per session', async () => {
  const o = office();
  assert.equal(MAX_BODY, 8 * 1024);
  const over = JSON.stringify(talk('idle', 'x'.repeat(8 * 1024)));
  assert.ok(over.length > 8 * 1024 && over.length < 9 * 1024);
  assert.equal((await call(o.ctx, undefined, { raw: over })).status, 413);
  assert.equal((await call(o.ctx, undefined, { raw: '{not json' })).status, 400);
  const now = () => 1_000_000;
  const statuses: number[] = [];
  for (let i = 0; i <= RATE_PER_MINUTE; i++) statuses.push((await call(o.ctx, talk('idle'), { account: 'busy-account', now })).status);
  assert.deepEqual(statuses.slice(0, RATE_PER_MINUTE).every((s) => s === 200), true);
  assert.equal(statuses.at(-1), 429);
  assert.equal((await call(o.ctx, talk('idle'), { account: 'busy-account', now: () => 1_000_000 + 61_000 })).status, 200, 'a minute later it opens again');
  assert.equal(o.prompts.length, RATE_PER_MINUTE + 1);
});

// ── Registration and reach ───────────────────────────────────────────────────────

test('registered once, POST, behind the session check; the route reaches no more of the office than it needs', async () => {
  assert.deepEqual([icathosRoutes.command.method, icathosRoutes.command.auth, icathosRoutes.command.path], ['POST', 'session', '/api/icathos/command']);
  const { routes } = await import('../src/server/http/routes/index.js');
  const ours = routes.filter((r: { path?: unknown; prefix?: unknown }) => String(r.path ?? r.prefix ?? '').startsWith('/api/icathos'));
  assert.deepEqual(ours.map((r) => [r === icathosRoutes.command, r.path, r.auth]), [[true, '/api/icathos/command', 'session'], [false, '/api/icathos/sites', 'session'], [false, '/api/icathos/hiring', 'session'], [false, '/api/icathos/terminal', 'session'], [false, '/api/icathos/terminal/input', 'session']]);
  assert.ok(routes.indexOf(icathosRoutes.command) > routes.findIndex((r: { auth: string }) => r.auth === 'session'), 'among the signed-in routes');
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'http', 'routes', 'icathos.ts'), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
  // The owner's merge (S4-M3) goes through floor.ownerMerge; the automatic merge and GitHub's own merge never do.
  for (const banned of ['resume(', 'kill(', 'spawn(', 'sendHome', 'MergeService', 'GitHub.merge', 'gh pr merge', '.merge.', 'dispatch', 'queue', 'wakeAll', 'broadcast(', 'toFloor(', 'writeFile', 'child_process', 'process.env', 'Access-Control']) {
    assert.equal(src.includes(banned), false, `the route mentions ${banned}`);
  }
});
