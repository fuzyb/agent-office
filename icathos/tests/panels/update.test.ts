// L7: the Update & restart screen's pure parts (icathos/panels/update/update.ts): what the top bar and the screen say
// for each state of the office's update service, the typed confirmation, the `app.update` request and the office's
// answers; and what the panel may do: it sends only through the channel it is given, and only a live feed gets one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ObsUpdate } from '../../server/observer-wire.js';
import {
  buttonReason, buttonText, clock, COMMAND_PATH, NO_CHANNEL, outcomeView, readUpdateAnswer, sendUpdate, sheetView, typedMatches, UPDATE_HAND_RUN,
  UPDATE_WAITING, updateBody, updateView, type FetchLike,
} from '../../panels/update/update.js';

// panels.ts loads the board's CSS, which these Node tests don't: its constant is read from its source.
const panelsSource = () => readFileSync(join(root, 'panels', 'panels.ts'), 'utf8');

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHA = 'c'.repeat(40);
const CUR = 'a'.repeat(40);
const IDLE: ObsUpdate = {
  current: CUR, state: 'idle', offer: { sha: SHA, commits: [{ sha: SHA, title: 'feat: a change' }, { sha: 'b'.repeat(40), title: 'fix: another' }], more: false },
  notOffered: null, sha: null, message: null, waitingOn: [], checkedAt: Date.parse('2026-12-09T18:30:00Z'),
};
const known = (update: ObsUpdate | null) => ({ known: true, update });

test('the top bar: off with why until the service is known; off for a hand-run office; on (opening the screen) with it', () => {
  assert.equal(buttonReason({ known: false, update: null }), UPDATE_WAITING);
  assert.equal(buttonReason(known(null)), UPDATE_HAND_RUN);
  // Design §8, L7: this exact sentence, and nothing more (no install-script advice, no claim about attached offices).
  assert.equal(UPDATE_HAND_RUN, 'Update & restart works only in Icathos opened from its launcher (after the first staged release). This copy was started by hand.');
  assert.equal(buttonReason(known(IDLE)), null);
  assert.equal(buttonText(IDLE), 'Update & restart · ccccccc', 'with an offer, the short SHA (design §2.4)');
  assert.equal(buttonText({ ...IDLE, offer: null }), 'Update & restart');
  for (const s of ['preparing', 'waiting-idle', 'restarting'] as const) assert.equal(buttonText({ ...IDLE, state: s }), 'Updating…');
  assert.equal(buttonText({ ...IDLE, state: 'failed' }), 'Update & restart · failed');
  // Without any update source (the fixture feed, the previews): still the "no update command" reason the shots check.
  const unavailable = panelsSource().match(/export const UPDATE_UNAVAILABLE = '([^']+)';/);
  assert.match(unavailable?.[1] ?? '', /no update command/);
  assert.match(panelsSource(), /reason: buttonReason\(f\), text: buttonText\(f\.update\)/, "the top bar's button is the source's facts, as above");
});

test('the screen without the service: not read yet, or not available, and both buttons off with the same reason', () => {
  const v = updateView({ known: false, update: null }, null, false, 'UTC');
  assert.equal(v.title, 'Update & restart · not read yet');
  assert.deepEqual(v.actions, { idle: UPDATE_WAITING, now: UPDATE_WAITING, why: UPDATE_WAITING });
  const h = updateView(known(null), null, false, 'UTC');
  assert.equal(h.title, 'Update & restart · not available');
  assert.equal(h.actions.idle, UPDATE_HAND_RUN);
  assert.equal(h.offer, null);
});

test("offered: What's new, the installed version, the check time; both buttons on with a channel", () => {
  const v = updateView(known(IDLE), null, false, 'UTC');
  assert.equal(v.title, 'Update & restart · ccccccc offered');
  assert.deepEqual([v.status.label, v.status.tone], ['ccccccc offered', 'good']);
  assert.equal(v.installed, 'aaaaaaa');
  assert.equal(v.checked, clock(IDLE.checkedAt, 'UTC'));
  assert.match(v.checked, /2026/);
  assert.deepEqual(v.offer, { sha: SHA, short: 'ccccccc', commits: [{ short: 'ccccccc', title: 'feat: a change' }, { short: 'bbbbbbb', title: 'fix: another' }], more: false });
  assert.equal(v.noOffer, null);
  assert.deepEqual([v.actions.idle, v.actions.now], [null, null]);
  assert.match(v.actions.why, /Update when idle waits until no worker is mid-turn/);
  assert.match(v.status.text, /ccccccc is offered/);
  assert.equal(updateView(known({ ...IDLE, offer: { ...IDLE.offer!, more: true } }), null, false, 'UTC').offer?.more, true);
});

test('nothing offered: why, in the office words; up to date; not checked yet; the buttons off', () => {
  const refused = updateView(known({ ...IDLE, offer: null, notOffered: { reason: 'checks-not-passed', message: "Main's checks haven't all passed on ddddddd." } }), null, false, 'UTC');
  assert.deepEqual(refused.noOffer, { tone: 'warn', text: "Main's checks haven't all passed on ddddddd." });
  assert.match(refused.actions.idle ?? '', /No version is offered/);
  assert.equal(updateView(known({ ...IDLE, offer: null, notOffered: { reason: 'error', message: "Main couldn't be checked." } }), null, false, 'UTC').noOffer?.tone, 'muted');
  assert.deepEqual(updateView(known({ ...IDLE, offer: null }), null, false, 'UTC').noOffer, { tone: 'good', text: "Up to date: this is main's latest commit." });
  // Nothing offered never reads "ready": up to date says so; otherwise it is just idle, for the reason shown.
  const upToDate = updateView(known({ ...IDLE, offer: null }), null, false, 'UTC');
  assert.deepEqual([upToDate.title, upToDate.status.label, upToDate.status.tone], ['Update & restart · up to date', 'Up to date', 'good']);
  assert.deepEqual([refused.title, refused.status.label, refused.status.tone], ['Update & restart · idle', 'Idle', 'muted']);
  const fresh = updateView(known({ ...IDLE, offer: null, checkedAt: null, current: null }), null, false, 'UTC');
  assert.match(fresh.noOffer?.text ?? '', /hasn't been checked yet/);
  assert.equal(fresh.checked, 'not yet');
  assert.equal(fresh.installed, 'not recorded');
});

test('under way: the office message and the workers waited for; the buttons off while it runs; a failure allows a retry', () => {
  const waiting = updateView(known({ ...IDLE, state: 'waiting-idle', sha: SHA, waitingOn: ['Ada', 'Bo'], message: 'ccccccc is built and tested. Waiting until no worker is mid-turn: Ada, Bo.' }), null, false, 'UTC');
  assert.equal(waiting.title, 'Update & restart · waiting for workers to finish their turn');
  assert.deepEqual(waiting.waitingOn, ['Ada', 'Bo']);
  assert.match(waiting.status.text, /Waiting until no worker is mid-turn: Ada, Bo/);
  assert.match(waiting.actions.idle ?? '', /already under way/);
  for (const state of ['checking', 'preparing', 'restarting'] as const) assert.match(updateView(known({ ...IDLE, state }), null, false, 'UTC').actions.now ?? '', /already under way/, state);
  const failed = updateView(known({ ...IDLE, state: 'failed', message: 'The update stopped unexpectedly. Nothing was switched.' }), null, false, 'UTC');
  assert.equal(failed.status.tone, 'bad');
  assert.equal(failed.status.text, 'The update stopped unexpectedly. Nothing was switched.');
  assert.equal(failed.actions.idle, null, 'the offer still stands: it may be tried again');
});

test('without a channel (not the live feed), or while an answer is awaited, the buttons are off with why', () => {
  assert.equal(updateView(known(IDLE), NO_CHANNEL, false, 'UTC').actions.idle, NO_CHANNEL);
  assert.match(updateView(known(IDLE), null, true, 'UTC').actions.now ?? '', /Waiting for the office's answer/);
});

test('the sheets: the short SHA typed exactly (as the office compares it); "now" names the workers mid-turn', () => {
  assert.equal(typedMatches('ccccccc', SHA), true);
  assert.equal(typedMatches('  CCCCCCC ', SHA), true);
  assert.equal(typedMatches('cccccc', SHA), false);
  assert.equal(typedMatches(SHA, SHA), false, 'the office wants the short SHA, not the full one');
  const idle = sheetView(SHA, 'idle', ['Ada']);
  assert.equal(idle.title, 'Update when idle to ccccccc');
  assert.equal(idle.confirmText, 'ccccccc');
  assert.ok(idle.notes.every((n) => !n.includes('Ada')), 'idle waits for them, so it names no one');
  const now = sheetView(SHA, 'now', ['Ada', 'Bo']);
  assert.equal(now.button, 'Update now');
  assert.match(now.notes.join(' '), /turns would be cut short: Ada, Bo\./);
  assert.match(sheetView(SHA, 'now', []).notes.join(' '), /No worker is mid-turn on the map now/);
  assert.match(idle.notes[0], /rolls back/);
  assert.match(idle.notes.at(-1) ?? '', /changes packages or Electron isn't installed from here/, 'Decision 15, as the update process refuses it');
});

test("readUpdateAnswer: the route's answers, read honestly; only ok: true is started", () => {
  assert.deepEqual(readUpdateAnswer(200, { ok: true, code: 'accepted', message: 'Building and testing ccccccc.' }), { kind: 'done', code: 'accepted', message: 'Building and testing ccccccc.' });
  assert.deepEqual(readUpdateAnswer(409, { ok: false, code: 'busy', message: 'An update is already under way (preparing). Nothing new was started.' }), { kind: 'refused', code: 'busy', message: 'An update is already under way (preparing). Nothing new was started.' });
  assert.equal(readUpdateAnswer(403, { ok: false, code: 'Not A Code!', message: 'x' }).code, 'refused');
  assert.deepEqual(readUpdateAnswer(429, null), { kind: 'refused', code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.' });
  assert.deepEqual(readUpdateAnswer(400, { error: 'bad body' }), { kind: 'refused', code: 'http-400', message: 'The office refused the request (HTTP 400: bad body).' });
  assert.equal(readUpdateAnswer(200, { ok: 'yes' }).code, 'bad-answer');
  assert.equal(readUpdateAnswer(200, null).kind, 'refused');
});

test('the request: same origin, the session, JSON, x-icathos: 1, exactly the route body; never throws', async () => {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const ok: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return { status: 200, json: async () => ({ ok: true, code: 'accepted', message: 'Accepted.' }) };
  };
  const c = { type: 'app.update', sha: SHA, when: 'idle', confirm: 'ccccccc' } as const;
  assert.deepEqual(await sendUpdate(c, ok), { kind: 'done', code: 'accepted', message: 'Accepted.' });
  assert.equal(calls[0].url, COMMAND_PATH);
  assert.equal(COMMAND_PATH, '/api/icathos/command', 'a path on this origin, never a URL');
  assert.deepEqual(calls[0].init, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(c) });
  assert.deepEqual(Object.keys(updateBody({ ...c, extra: 1 } as typeof c)), ['type', 'sha', 'when', 'confirm'], 'nothing more than the route takes');
  const down: FetchLike = async () => {
    throw new TypeError('offline');
  };
  assert.deepEqual(await sendUpdate(c, down), { kind: 'refused', code: 'network', message: "Couldn't reach the office (TypeError). Nothing was sent." });
  const garbled: FetchLike = async () => ({ status: 200, json: async () => { throw new SyntaxError('x'); } });
  assert.equal((await sendUpdate(c, garbled)).code, 'bad-answer');
});

test("outcomeView: the office's words; a refusal says nothing started, once; an unreadable answer doesn't guess", () => {
  assert.equal(outcomeView({ kind: 'done', code: 'accepted', message: 'Building.' }).title, 'Started');
  assert.equal(outcomeView({ kind: 'refused', code: 'busy', message: 'Busy. Nothing new was started.' }).text, 'Busy. Nothing new was started.');
  assert.equal(outcomeView({ kind: 'refused', code: 'not-owner', message: 'Only the owner can do this.' }).text, 'Only the owner can do this. Nothing was started.');
  const unknown = outcomeView(readUpdateAnswer(200, null));
  assert.equal(unknown.title, 'Not known');
  assert.doesNotMatch(unknown.text, /Nothing was started/);
});

test('the panel sends only through its channel, and only a live feed gets one (the fuzyb/agent-office#93 rule)', () => {
  const update = readFileSync(join(root, 'panels', 'update', 'update.ts'), 'utf8');
  for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket(', '.innerHTML', 'insertAdjacentHTML', 'postMessage', 'sendBeacon', 'eval(', 'localStorage', 'sessionStorage', 'indexedDB', 'console.', 'document.cookie']) {
    assert.equal(update.includes(banned), false, `update.ts mentions ${banned}`);
  }
  for (const m of update.matchAll(/from '([^']+)'/g)) assert.match(m[1], /^(\.\.\/dom\.js|\.\.\/\.\.\/server\/observer-wire\.js)$/, `update.ts imports ${m[1]}`);
  assert.match(update, /answer = await opts\.channel\.send\(command\)/);
  assert.doesNotMatch(update, /answer = [^;]*command\b(?!\))/, 'the remembered answer never holds the command');
  assert.match(panelsSource(), /channel: opts\.update\.live === true \? updateChannel\(fetch\) : undefined/);
  const app = readFileSync(join(root, 'scene', 'app.ts'), 'utf8');
  assert.match(app, /if \(feed\.mode !== 'live' \|\| !\('update' in feed\)\) return undefined;/);
  assert.match(app, /update: updateSource\(scene\.feed\)/);
});
