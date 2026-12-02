// Worker-to-worker messages for Icathos's team channel (owner decision D(i), fuzyb/ai-operations-hq#26
// 7331868919): the real /office/workers/tell handler hands each DELIVERED message to tell-log.ts, with the
// sender as its hook token proves it, and nothing else. A stand-in floor: no real worker, terminal or CLI.

import test from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import { Readable } from 'node:stream';
import { officeWorkers } from '../src/server/hooks/office-workers.js';
import { onTold, told, TOLD_TEXT_MAX, type Told } from '../src/server/tell-log.js';
import { DESK_BY_ID } from '../src/shared/layout.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const desks = [...DESK_BY_ID.values()].filter((d) => !d.station && !d.room).map((d) => d.id);

function info(id: string, name: string, p: Partial<WorkerInfo> = {}, i = 0): WorkerInfo {
  return { id, kind: 'agent', provider: 'claude', deskId: desks[i], name, color: '#fff', status: 'idle', acked: true, createdBy: 'x', createdAt: 1, cols: 80, rows: 24, viewers: [], viewerIds: [], ...p } as WorkerInfo;
}

/** A floor with a sender (token "me-token"), an idle peer, a stopped peer and a shell. prompt/resume only record. */
function floor(opts: { promptError?: string } = {}) {
  const list = [
    info('me', 'Builder', {}, 0),
    info('peer', 'Designer', {}, 1),
    info('asleep', 'Reviewer', { status: 'offline' }, 2),
    info('sh', 'Shell', { kind: 'shell' }, 3),
  ];
  const typed: { how: string; id: string; text: string }[] = [];
  const f = {
    id: 'icathos',
    def: { name: 'Icathos', repo: undefined },
    workers: {
      list: () => list,
      get: (id: string) => list.find((w) => w.id === id),
      authenticate: (id: string, token: string) => (id === 'me' && token === 'me-token' ? list[0] : undefined),
      prompt: (id: string, text: string) => {
        if (opts.promptError) return opts.promptError;
        if (list.find((w) => w.id === id)?.status === 'offline') return 'Worker is not running';
        typed.push({ how: 'prompt', id, text });
        return undefined;
      },
      resume: (id: string, text?: string) => { typed.push({ how: 'resume', id, text: text ?? '' }); return undefined; },
    },
    github: { pulls: { items: [] } },
    queue: { state: () => ({ tasks: [], maxWorkers: 1 }) },
  };
  const ctx = { workerFloor: (id: string) => (f.workers.get(id) ? f : undefined), floors: new Map([[f.id, f]]), leaveOnMerge: { on: false }, ledger: {}, toastFloor() {}, signins: {} };
  return { ctx, typed };
}

async function tell(ctx: unknown, body: unknown, token = 'me-token', worker = 'me') {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { authorization: `Bearer ${token}` } }) as unknown as http.IncomingMessage;
  const out = { status: 0 };
  const res = { writeHead: (s: number) => void (out.status = s), end: () => {} } as unknown as http.ServerResponse;
  await officeWorkers(ctx as never, req, res, new URL(`http://office.local/office/workers/tell?worker=${worker}`));
  return out.status;
}

function listen(t: { after(fn: () => void): void }): Told[] {
  const heard: Told[] = [];
  t.after(onTold((m) => heard.push(m)));
  return heard;
}

test('a delivered /tell is handed on once: the sender from its token, the receiver, the floor and the text', async (t) => {
  const heard = listen(t);
  const { ctx, typed } = floor();
  assert.equal(await tell(ctx, { worker: 'Designer', prompt: '  Is the unit art final?\r\n' }), 200);
  assert.deepEqual(typed, [{ how: 'prompt', id: 'peer', text: 'Is the unit art final?' }]);
  assert.equal(heard.length, 1);
  const { at, ...rest } = heard[0];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(rest, { floor: 'icathos', from: { id: 'me', name: 'Builder' }, to: { id: 'peer', name: 'Designer' }, text: 'Is the unit art final?' });
});

test('a stopped worker woken with the message counts as delivered too', async (t) => {
  const heard = listen(t);
  const { ctx, typed } = floor();
  assert.equal(await tell(ctx, { worker: 'asleep', prompt: 'Two findings for you.' }), 200);
  assert.deepEqual(typed, [{ how: 'resume', id: 'asleep', text: 'Two findings for you.' }]);
  assert.deepEqual(heard.map((m) => [m.to.id, m.text]), [['asleep', 'Two findings for you.']]);
});

test('nothing is handed on when nothing was delivered, or the caller is not who it says', async (t) => {
  const heard = listen(t);
  const { ctx, typed } = floor();
  assert.equal(await tell(ctx, { worker: 'me', prompt: 'hi' }), 400, 'to itself');
  assert.equal(await tell(ctx, { worker: 'Shell', prompt: 'ls' }), 400, 'a shell');
  assert.equal(await tell(ctx, { worker: 'nobody', prompt: 'hi' }), 404, 'unknown');
  assert.equal(await tell(ctx, { worker: 'peer', prompt: '   ' }), 400, 'empty');
  assert.equal(await tell(ctx, { worker: 'peer', prompt: 'hi' }, 'wrong-token'), 401, 'a bad token');
  const refusing = floor({ promptError: 'Designer is paused' });
  assert.equal(await tell(refusing.ctx, { worker: 'peer', prompt: 'hi' }), 400, 'refused by the office');
  assert.deepEqual(typed, []);
  assert.deepEqual(refusing.typed, []);
  assert.deepEqual(heard, []);
});

test('who sent it is never taken from the body', async (t) => {
  const heard = listen(t);
  const { ctx } = floor();
  assert.equal(await tell(ctx, { worker: 'peer', prompt: 'hi', from: 'Sky', by: 'Sky', sender: { id: 'peer' } }), 200);
  assert.deepEqual(heard[0].from, { id: 'me', name: 'Builder' });
});

test('tell-log keeps nothing, hands out copies, bounds the text, and a failing listener harms nothing', (t) => {
  told({ floor: 'f', from: { id: 'a', name: 'A' }, to: { id: 'b', name: 'B' }, text: 'nobody listening' });
  const heard = listen(t);
  assert.deepEqual(heard, [], 'with no listener nothing was kept for later');
  const off = onTold(() => { throw new Error('a broken listener'); });
  t.after(off);
  const entry = { floor: 'f', from: { id: 'a', name: 'A' }, to: { id: 'b', name: 'B' }, text: 'x'.repeat(TOLD_TEXT_MAX + 50) };
  assert.doesNotThrow(() => told(entry, () => 5));
  assert.equal(heard.length, 1, 'the others still hear it');
  assert.equal(heard[0].text.length, TOLD_TEXT_MAX);
  assert.equal(heard[0].at, 5);
  // One listener changing what it got must not change what the next one gets for the same message.
  t.after(onTold((m) => { m.from.name = 'changed by a listener'; m.text = 'changed'; }));
  const second: Told[] = [];
  t.after(onTold((m) => second.push(m)));
  told({ ...entry, text: 'again' });
  assert.deepEqual([second[0].from.name, second[0].text], ['A', 'again'], 'each listener gets its own copy');
  const stop = onTold(() => assert.fail('unsubscribed'));
  stop();
  told({ ...entry, text: 'after' });
});
