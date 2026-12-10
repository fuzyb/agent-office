// Terminals and hiring PR-E: the panels' client for the hiring read, `worker.hire` and `worker.send-home`
// (icathos/panels/worker-client.ts). The requests are exactly the office's routes (src/server/http/routes/icathos.ts,
// icathos-hiring.ts) and nothing more; the answers are read defensively; a refusal is kept in the office's own words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHireResult, type HireCommand } from '../../api/protocol.js';
import type { FetchLike } from '../../panels/talk-client.js';
import {
  COMMAND_PATH, HIRING_PATH, NO_OFFICE_HIRING, NOT_OWNER_HIRING, acceptedWorker, commandChannel, hireBody, hireChannel, parseHiring, readHireAnswer, readHiring, readHiringAnswer, readSendHomeAnswer,
  sendHire, sendHome, type ReadFetch,
} from '../../panels/worker-client.js';

/** The office's own answer shape (icathos-hiring.ts `hiringAnswer`). */
const OFFICE_HIRING = {
  floors: [
    { id: 'icathos', name: 'Icathos', worktreeDefault: true, seatsFree: 3, providers: [
      { id: 'claude', label: 'Claude', isDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], models: null },
      { id: 'codex', label: 'Codex', isDefault: false, efforts: ['low', 'medium', 'high'], models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }, { id: 'gpt-5.5-mini', name: null }] },
    ] },
    { id: 'galexii', name: 'Galexii', worktreeDefault: false, seatsFree: 0, providers: [{ id: 'codex', label: 'Codex', isDefault: true, efforts: [], models: null }] },
  ],
  workers: { active: 6, limit: 12 },
  claudeSignIn: 'needed',
  roles: [{ id: 'developer', label: 'Software Developer' }, { id: 'reviewer', label: 'PR Reviewer' }],
};

const HIRE: HireCommand = { type: 'worker.hire', floorId: 'icathos', brief: 'Fix the flaky test', provider: 'codex', effort: 'high', worktree: true };

test('the hiring read: the office answer, field by field; unknown keys (a dir, an email, a token) never pass', () => {
  const planted = structuredClone(OFFICE_HIRING) as Record<string, unknown> & typeof OFFICE_HIRING;
  Object.assign(planted, { dir: 'C:\\Users\\owner\\repo', email: 'owner@example.com' });
  Object.assign(planted.floors[0], { dir: '/home/owner/repo', token: 'ghp_' + 'x'.repeat(20) });
  Object.assign(planted.workers, { owner: 'owner@example.com' });
  const parsed = parseHiring(planted);
  assert.deepEqual(parsed, OFFICE_HIRING);
  assert.doesNotMatch(JSON.stringify(parsed), /:\\|\/home|@|ghp_/);
});

test('the hiring read: malformed parts are dropped or refused, never guessed', () => {
  assert.equal(parseHiring(null), null);
  assert.equal(parseHiring({ ...OFFICE_HIRING, claudeSignIn: 'maybe' }), null);
  assert.equal(parseHiring({ ...OFFICE_HIRING, workers: { active: -1, limit: null } }), null);
  assert.equal(parseHiring({ ...OFFICE_HIRING, workers: { active: 1, limit: 'many' } }), null);
  const odd = parseHiring({
    ...OFFICE_HIRING,
    floors: [
      { id: '../etc', name: 'x', worktreeDefault: true, seatsFree: 1, providers: [] },
      { id: 'ok', name: 'Bell\x07', worktreeDefault: true, seatsFree: 1, providers: [] },
      { id: 'fine', name: 'Fine', worktreeDefault: false, seatsFree: 2, providers: [{ id: 'shell', label: 'Shell', isDefault: true, efforts: [], models: null }, { id: 'pi', label: 'Pi', isDefault: false, efforts: ['high', 'turbo'], models: null }] },
    ],
  });
  assert.deepEqual(odd?.floors, [{ id: 'fine', name: 'Fine', worktreeDefault: false, seatsFree: 2, providers: [{ id: 'pi', label: 'Pi', isDefault: false, efforts: ['high'], models: null }] }]);
  assert.equal(parseHiring({ ...OFFICE_HIRING, workers: { active: 3, limit: null } })?.workers.limit, null);
});

test('readHiringAnswer: not the owner, no office and other answers are said; only a 200 with the shape is a read', () => {
  assert.deepEqual(readHiringAnswer(200, OFFICE_HIRING), { kind: 'read', answer: OFFICE_HIRING });
  assert.deepEqual(readHiringAnswer(403, { error: 'Only the named owner may read what hiring offers.' }), { kind: 'unavailable', reason: NOT_OWNER_HIRING });
  assert.deepEqual(readHiringAnswer(502, null), { kind: 'unavailable', reason: NO_OFFICE_HIRING });
  assert.deepEqual(readHiringAnswer(404, null), { kind: 'unavailable', reason: "The office didn't answer what hiring offers (HTTP 404)." });
  assert.deepEqual(readHiringAnswer(200, { floors: 'all' }), { kind: 'unavailable', reason: "The office's hiring answer couldn't be read." });
});

test('readHiring: the exact URL, GET, the page session, no-store, JSON only; a network failure is "not connected"', async () => {
  const calls: Parameters<ReadFetch>[] = [];
  const ok: ReadFetch = async (url, init) => {
    calls.push([url, init]);
    return { status: 200, text: async () => JSON.stringify(OFFICE_HIRING) };
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await readHiring(ok, signal), { kind: 'read', answer: OFFICE_HIRING });
  assert.deepEqual(calls, [[HIRING_PATH, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal, headers: { accept: 'application/json' } }]]);
  assert.equal(HIRING_PATH, '/api/icathos/hiring');
  assert.deepEqual(await readHiring(async () => { throw new TypeError('offline'); }), { kind: 'unavailable', reason: NO_OFFICE_HIRING });
  assert.deepEqual(await readHiring(async () => ({ status: 200, text: async () => 'not json' })), { kind: 'unavailable', reason: "The office's hiring answer couldn't be read." });
  assert.match((await readHiring(async () => ({ status: 200, text: async () => ' '.repeat(70_000) }))).kind, /unavailable/);
});

test('hireBody: the route\'s own keys, only those given; never a kind, a desk or a cleanup (D1)', () => {
  assert.deepEqual(hireBody(HIRE), { type: 'worker.hire', floorId: 'icathos', brief: 'Fix the flaky test', provider: 'codex', effort: 'high', worktree: true });
  assert.deepEqual(hireBody({ type: 'worker.hire', floorId: 'icathos', brief: 'b' }), { type: 'worker.hire', floorId: 'icathos', brief: 'b' });
  const sneaky = { ...HIRE, kind: 'shell', deskId: 'desk-1', cleanup: 'delete' } as unknown as HireCommand;
  assert.deepEqual(Object.keys(hireBody(sneaky)).sort(), ['brief', 'effort', 'floorId', 'provider', 'type', 'worktree']);
});

test('readHireAnswer: only ok:true with the worker is accepted; every refusal is the office\'s own words', () => {
  assert.deepEqual(readHireAnswer(200, { ok: true, worker: { id: 'w-9', name: 'Ada' } }), { kind: 'hired', worker: { id: 'w-9', name: 'Ada' } });
  const said = 'Every desk and bean bag on that floor is taken: send someone home first. Nobody was hired.';
  assert.deepEqual(readHireAnswer(200, { ok: false, code: 'busy', message: said }), { kind: 'refused', code: 'busy', message: said });
  const gate = "This is done from the Icathos desktop app on the office's own machine only: not a browser, a phone, a proxy or a tunnel.";
  assert.deepEqual(readHireAnswer(403, { ok: false, code: 'desktop-only', message: gate }), { kind: 'refused', code: 'desktop-only', message: gate });
  assert.deepEqual(readHireAnswer(429, { error: 'Too many commands; wait a minute' }), { kind: 'refused', code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.' });
  assert.deepEqual(readHireAnswer(400, { error: 'Not an allowed command' }), { kind: 'refused', code: 'http-400', message: 'The office refused the request (HTTP 400: Not an allowed command).' });
  for (const odd of [null, { ok: true }, { ok: true, worker: { id: 'w', name: 'A', extra: 1 } }, { ok: true, delivered: ['w'], refused: [] }]) {
    assert.equal(readHireAnswer(200, odd).kind, 'refused');
    assert.equal((readHireAnswer(200, odd) as { code: string }).code, 'bad-answer');
  }
});

test("acceptedWorker reads an accepted hire exactly as the contract's parseHireResult does", () => {
  const cases: unknown[] = [
    { ok: true, worker: { id: 'w-9', name: 'Ada' } },
    { ok: true, worker: { id: 'office:w.9_x-1', name: 'Builder 3' } },
    { ok: true, worker: { id: 'w', name: 'A', extra: 1 } },
    { ok: true, worker: { id: 'w' } },
    { ok: true, worker: { id: '', name: 'A' } },
    { ok: true, worker: { id: 'w/../x', name: 'A' } },
    { ok: true, worker: { id: 'x'.repeat(65), name: 'A' } },
    { ok: true, worker: { id: 'w', name: '   ' } },
    { ok: true, worker: { id: 'w', name: 'A\x1b[31m' } },
    { ok: true, worker: { id: 'w', name: 'n'.repeat(513) } },
    { ok: true, worker: { id: 'w', name: 'A' }, more: true },
    { ok: true, delivered: ['w'], refused: [] },
    { ok: false, code: 'busy', message: 'x' },
    null, [], 'ok',
  ];
  for (const c of cases) {
    const r = parseHireResult(c);
    assert.deepEqual(acceptedWorker(c), r?.ok ? r.worker : null, JSON.stringify(c));
  }
});

test('sendHire: POST /api/icathos/command, same origin, JSON and x-icathos; never throws', async () => {
  const calls: Parameters<FetchLike>[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push([url, init]);
    return { status: 200, json: async () => ({ ok: true, worker: { id: 'w-1', name: 'Builder 3' } }) };
  };
  assert.deepEqual(await sendHire(HIRE, f), { kind: 'hired', worker: { id: 'w-1', name: 'Builder 3' } });
  assert.deepEqual(calls, [[COMMAND_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(hireBody(HIRE)) }]]);
  const down = await sendHire(HIRE, async () => { throw new TypeError('Failed to fetch'); });
  assert.deepEqual(down, { kind: 'refused', code: 'network', message: "Couldn't reach the office (TypeError). Nothing was sent." });
  const channel = hireChannel(f);
  assert.ok('send' in channel);
});

test('send home: exactly {type, workerId}; the answer as the card\'s CommandResult, the refusal in its own words', async () => {
  const calls: Parameters<FetchLike>[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push([url, init]);
    return { status: 200, json: async () => ({ ok: true, delivered: ['fx-builder'], refused: [] }) };
  };
  assert.deepEqual(await sendHome({ type: 'worker.send-home', workerId: 'fx-builder' }, f), { ok: true, seq: 0 });
  assert.deepEqual(calls.map(([u, i]) => [u, JSON.parse(i.body)]), [[COMMAND_PATH, { type: 'worker.send-home', workerId: 'fx-builder' }]]);
  assert.deepEqual(readSendHomeAnswer(200, { ok: false, code: 'unknown-worker', message: 'No worker x. Nobody was sent home.' }), { ok: false, code: 'unknown-worker', message: 'No worker x. Nobody was sent home.' });
  assert.deepEqual(readSendHomeAnswer(403, { ok: false, code: 'not-owner', message: 'Only the owner can do this.' }), { ok: false, code: 'not-available', message: 'Only the owner can do this.' });
  assert.equal(readSendHomeAnswer(200, null).ok, false);
  assert.equal((await sendHome({ type: 'worker.send-home', workerId: 'x' }, async () => { throw new Error('down'); })).ok, false);
});

test('commandChannel: Send home only; any other command is not sent from here', async () => {
  let sent = 0;
  const send = commandChannel(async () => {
    sent++;
    return { status: 200, json: async () => ({ ok: true, delivered: ['w'], refused: [] }) };
  });
  assert.deepEqual(await send({ type: 'worker.send-home', workerId: 'w' }), { ok: true, seq: 0 });
  assert.equal((await send({ type: 'worker.assign', workerId: 'w', taskId: 't' })).ok, false);
  assert.equal((await send({ type: 'worker.hire', floorId: 'icathos', brief: 'b' })).ok, false);
  assert.equal(sent, 1);
});
