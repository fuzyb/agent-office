// Live Talk (fuzyb/agent-office#49's POST /api/icathos/command): the request is exactly what the route
// accepts from a browser; every answer is read honestly (nothing counts as sent until the server says
// it was delivered); and the desktop shell is told apart from a browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcomeText } from '../../panels/chatbar.js';
import { COMMAND_PATH, inDesktopShell, readAnswer, sendTalk, TALK_NOT_IN_SHELL, type FetchLike } from '../../panels/talk-client.js';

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

test("inside the desktop shell (its preload's window.icathos) Talk is unavailable; in a browser it isn't", () => {
  assert.equal(inDesktopShell({ icathos: { command() {} } }), true);
  assert.equal(inDesktopShell({}), false);
  assert.equal(inDesktopShell(undefined), false);
  assert.equal(TALK_NOT_IN_SHELL, "Talk isn't available in the desktop app yet.");
});
