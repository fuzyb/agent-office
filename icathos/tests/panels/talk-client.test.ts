// Live Talk (fuzyb/agent-office#49's POST /api/icathos/command): the request is exactly what the route
// accepts from a browser; every answer is read honestly (nothing counts as sent until the server says
// it was delivered); and the desktop shell uses the same route (it forwards it, icathos/shell/office.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { outcomeText } from '../../panels/chatbar.js';
import { COMMAND_PATH, readAnswer, readControlAnswer, sendControl, sendTalk, type FetchLike } from '../../panels/talk-client.js';
import { controlText } from '../../panels/unitcard.js';

const names: Record<string, string> = { 'fx-builder': 'Builder 2', 'fx-designer': 'Designer', 'fx-reviewer': 'Reviewer H' };
const nameOf = (id: string) => names[id] ?? id;

test('the request: same-origin path, POST, JSON, x-icathos: 1, the session cookie only, and exactly the talk.send fields', async () => {
  const seen: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const fake: FetchLike = async (url, init) => {
    seen.push({ url, init });
    return { status: 200, json: async () => ({ ok: true, delivered: ['fx-builder'], refused: [] }) };
  };
  const out = await sendTalk({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-builder' }, text: 'Status on the lighting pass?' }, fake);
  assert.deepEqual(out, { kind: 'sent', delivered: ['fx-builder'], refused: [] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/icathos/command');
  assert.equal(COMMAND_PATH, '/api/icathos/command');
  assert.deepEqual(seen[0].init, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-icathos': '1' },
    body: JSON.stringify({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-builder' }, text: 'Status on the lighting pass?' }),
  });
});

test("the server's answers, read honestly", () => {
  assert.deepEqual(readAnswer(200, { ok: true, delivered: ['fx-builder'], refused: [] }), { kind: 'sent', delivered: ['fx-builder'], refused: [] });
  // Busy, an open prompt, paused: delivered to no one, each with the server's own words.
  const busy = { workerId: 'fx-builder', code: 'busy', message: 'Builder 2 is mid-turn; the message was not sent.' };
  assert.deepEqual(readAnswer(200, { ok: true, delivered: [], refused: [busy] }), { kind: 'refused', refused: [busy] });
  const prompt = { workerId: 'fx-builder', code: 'busy', message: 'Builder 2 is waiting on an answer in its terminal; answer there first. The message was not sent.' };
  assert.equal(readAnswer(200, { ok: true, delivered: [], refused: [prompt] }).kind, 'refused');
  const paused = { workerId: 'fx-reviewer', code: 'invalid-transition', message: 'Reviewer H is paused; resume it first.' };
  assert.deepEqual(readAnswer(200, { ok: true, delivered: [], refused: [paused] }), { kind: 'refused', refused: [paused] });
  // The whole command refused.
  assert.deepEqual(readAnswer(200, { ok: false, code: 'unknown-worker', message: 'No worker fx-gone.' }), { kind: 'error', code: 'unknown-worker', message: 'No worker fx-gone.' });
  // Rate limit and other HTTP refusals.
  assert.deepEqual(readAnswer(429, { error: 'Too many commands; wait a minute' }), { kind: 'error', code: 'rate-limited', message: 'Too many messages in the last minute; wait a minute and try again.' });
  assert.deepEqual(readAnswer(403, { error: 'Forbidden' }), { kind: 'error', code: 'http-403', message: 'The office refused the request (HTTP 403: Forbidden).' });
  assert.deepEqual(readAnswer(404, null), { kind: 'error', code: 'http-404', message: 'The office refused the request (HTTP 404).' });
  // An answer that can't be read is never taken as sent.
  for (const body of [null, 'yes', { ok: true }, { ok: true, delivered: 'fx-builder' }, { ok: 'true', delivered: ['fx-builder'] }]) {
    assert.equal(readAnswer(200, body).kind, 'error', JSON.stringify(body));
  }
  // Malformed refusals are dropped, not invented; extra fields are ignored.
  assert.deepEqual(readAnswer(200, { ok: true, delivered: [], refused: [{ workerId: 'fx-builder' }, 'x', { workerId: 'fx-designer', message: 'Designer is still starting; the message was not sent.', extra: 1 }] }), {
    kind: 'refused',
    refused: [{ workerId: 'fx-designer', code: 'refused', message: 'Designer is still starting; the message was not sent.' }],
  });
});

test('a failed request or an unreadable body is never sent', async () => {
  const down: FetchLike = async () => {
    throw new Error('Failed to fetch');
  };
  assert.deepEqual(await sendTalk({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-builder' }, text: 'hi' }, down), { kind: 'error', code: 'network', message: "Couldn't reach the office (Failed to fetch)." });
  const garbled: FetchLike = async () => ({ status: 200, json: async () => { throw new SyntaxError('bad'); } });
  assert.equal((await sendTalk({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-builder' }, text: 'hi' }, garbled)).kind, 'error');
});

test('the outcome in words: sent, partly sent to a district, refused, failed', () => {
  assert.equal(outcomeText({ kind: 'sent', delivered: ['fx-builder'], refused: [] }, 'Builder 2', nameOf), 'Sent to Builder 2. It answers when it next takes a turn.');
  assert.equal(
    outcomeText({ kind: 'sent', delivered: ['fx-builder', 'fx-designer'], refused: [{ workerId: 'fx-reviewer', code: 'busy', message: 'Reviewer H is mid-turn; the message was not sent.' }] }, 'Icathos district', nameOf),
    'Sent to 2 units (Builder 2, Designer). They answer when each next takes a turn. Not sent to Reviewer H: Reviewer H is mid-turn; the message was not sent.',
  );
  assert.equal(outcomeText({ kind: 'refused', refused: [{ workerId: 'fx-builder', code: 'busy', message: 'Builder 2 is mid-turn; the message was not sent.' }] }, 'Builder 2', nameOf), 'Not sent. Builder 2 is mid-turn; the message was not sent.');
  assert.equal(outcomeText({ kind: 'error', code: 'rate-limited', message: 'Too many messages in the last minute; wait a minute and try again.' }, 'Builder 2', nameOf), 'Not sent: Too many messages in the last minute; wait a minute and try again.');
});

test('inside the desktop shell Talk, Pause and Resume go to the same route: the shell forwards it (no desktop-app reason left)', () => {
  const src = readFileSync(path.resolve(import.meta.dirname, '../../panels/panels.ts'), 'utf8') + readFileSync(path.resolve(import.meta.dirname, '../../panels/talk-client.ts'), 'utf8');
  assert.doesNotMatch(src, /inDesktopShell|NOT_IN_SHELL|desktop app yet/, 'no desktop-app gate in the default channels');
  assert.ok(src.includes('function officeFetch(): FetchLike | { unavailable: string } {'), 'one way to the route, with no shell check');
});

// Pause and Resume (the v1 worker.pause / worker.resume, through the same route; the office's pause is
// fuzyb/agent-office#47): the request is exactly the route's; only ok: true is done.
test('Pause and Resume: the request is exactly the route\'s worker.pause / worker.resume', async () => {
  const seen: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const fake: FetchLike = async (url, init) => {
    seen.push({ url, init });
    return { status: 200, json: async () => ({ ok: true, delivered: [], refused: [] }) };
  };
  assert.deepEqual(await sendControl({ type: 'worker.pause', workerId: 'fx-builder' }, fake), { kind: 'done' });
  assert.deepEqual(await sendControl({ type: 'worker.resume', workerId: 'fx-builder' }, fake), { kind: 'done' });
  assert.equal(seen.length, 2);
  for (const [i, type] of (['worker.pause', 'worker.resume'] as const).entries()) {
    assert.equal(seen[i].url, '/api/icathos/command');
    assert.deepEqual(seen[i].init, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-icathos': '1' },
      body: JSON.stringify({ type, workerId: 'fx-builder' }),
    });
  }
});

test("Pause and Resume: the office's answers, read honestly", async () => {
  assert.deepEqual(readControlAnswer(200, { ok: true, delivered: [], refused: [] }), { kind: 'done' });
  // The office's refusals (fuzyb/agent-office#49's route over #47's pause), in its own words.
  assert.deepEqual(readControlAnswer(200, { ok: false, code: 'invalid-transition', message: 'Builder 2 is already paused' }), { kind: 'error', code: 'invalid-transition', message: 'Builder 2 is already paused' });
  assert.deepEqual(readControlAnswer(200, { ok: false, code: 'invalid-transition', message: 'Builder 2 is not paused' }), { kind: 'error', code: 'invalid-transition', message: 'Builder 2 is not paused' });
  assert.deepEqual(readControlAnswer(200, { ok: false, code: 'unknown-worker', message: 'No worker fx-gone.' }), { kind: 'error', code: 'unknown-worker', message: 'No worker fx-gone.' });
  assert.deepEqual(readControlAnswer(429, { error: 'Too many commands; wait a minute' }), { kind: 'error', code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.' });
  assert.deepEqual(readControlAnswer(403, { error: 'Forbidden' }), { kind: 'error', code: 'http-403', message: 'The office refused the request (HTTP 403: Forbidden).' });
  // The owner gate (fuzyb/agent-office#63) answers 403 in the route's own shape: its words are shown, not just "HTTP 403".
  const notOwner = { ok: false, code: 'not-owner', message: 'Only the owner can pause or resume workers.' };
  assert.deepEqual(readControlAnswer(403, notOwner), { kind: 'error', code: 'not-owner', message: 'Only the owner can pause or resume workers.' });
  assert.deepEqual(readAnswer(403, notOwner), { kind: 'error', code: 'not-owner', message: 'Only the owner can pause or resume workers.' });
  // The desktop shell's own answer when it has no office (icathos/shell/office.ts NO_OFFICE_COMMAND), said as such.
  const noOffice = { ok: false, code: 'not-available', message: "This desktop app isn't connected to an office (ICATHOS_OFFICE_URL isn't set), so nothing was sent." };
  assert.deepEqual(readAnswer(200, noOffice), { kind: 'error', code: 'not-available', message: noOffice.message });
  // A body without a message keeps the status wording.
  assert.deepEqual(readControlAnswer(500, { ok: false }), { kind: 'error', code: 'http-500', message: 'The office refused the request (HTTP 500).' });
  // An answer that can't be read is never taken as done.
  for (const body of [null, 'yes', { ok: 'true' }, {}]) assert.equal(readControlAnswer(200, body).kind, 'error', JSON.stringify(body));
  const down: FetchLike = async () => {
    throw new Error('Failed to fetch');
  };
  assert.deepEqual(await sendControl({ type: 'worker.pause', workerId: 'fx-builder' }, down), { kind: 'error', code: 'network', message: "Couldn't reach the office (Failed to fetch)." });
  // Talk's own wording is unchanged by the shared reader.
  assert.equal((readAnswer(429, null) as { message: string }).message, 'Too many messages in the last minute; wait a minute and try again.');
  assert.equal((readAnswer(200, null) as { message: string }).message, "The office's answer couldn't be read, so this can't say whether it was sent.");
});

test('Pause and Resume in words', () => {
  // Accepted is said as accepted, never as a state: "Paused" is the feed's to say (stage.ts).
  assert.equal(controlText('worker.pause', 'Builder 2', { kind: 'done' }), "Pause accepted for Builder 2: it takes no new turn until you resume it. A turn already running isn't interrupted.");
  assert.equal(controlText('worker.resume', 'Builder 2', { kind: 'done' }), 'Resume accepted for Builder 2. Nothing is sent; it takes its next turn when someone talks to it.');
  assert.doesNotMatch(controlText('worker.pause', 'Builder 2', { kind: 'done' }), /\bpaused\b/i);
  assert.equal(controlText('worker.pause', 'Builder 2', { kind: 'error', code: 'invalid-transition', message: 'Builder 2 is already paused' }), 'Not paused: Builder 2 is already paused');
  assert.equal(controlText('worker.resume', 'Builder 2', { kind: 'error', code: 'invalid-transition', message: 'Builder 2 is not paused' }), 'Not resumed: Builder 2 is not paused');
});
