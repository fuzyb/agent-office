// The districts, the unit card and the chat targets show only what the snapshot backs, with the
// labels both Chiefs agreed for what the feed doesn't carry yet (feed-labels.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadonlySnapshot as Snapshot } from '../../api/events.js';
import type { Task, Worker } from '../../api/model.js';
import type { Command } from '../../api/protocol.js';
import { DISTRICT_BAR_LABEL, LAST_MESSAGE_AGE, NOT_IN_FEED, providerUsageLabel } from '../../panels/feed-labels.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { deepFreeze } from '../../panels/freeze.js';
import { chiefOf, districtRows, MESSAGE_HIDDEN, NO_MESSAGE, shownState, unitView } from '../../panels/side-view.js';
import { resultText } from '../../panels/unitcard.js';

const TZ = 'America/New_York';
const S: Snapshot = deepFreeze(structuredClone(FIXTURE_SNAPSHOT));
const snap = (p: Partial<Snapshot>): Snapshot => deepFreeze({ ...structuredClone(FIXTURE_SNAPSHOT), ...p });
const worker = (id: string): Worker => S.workers.find((w) => w.id === id) as Worker;

test('the agreed labels, word for word', () => {
  assert.equal(NOT_IN_FEED, 'not in the feed yet');
  assert.equal(DISTRICT_BAR_LABEL, 'tasks done / total');
  assert.equal(LAST_MESSAGE_AGE, 'unknown');
  assert.equal(providerUsageLabel('claude'), 'provider usage, shared by all Claude workers');
  assert.equal(providerUsageLabel('codex'), 'provider usage, shared by all Codex workers');
});

test('district bars are "tasks done / total", never milestone progress', () => {
  assert.deepEqual(districtRows(S), [
    { id: 'icathos', name: 'Icathos', value: '0 / 5', label: 'tasks done / total', pct: 0, items: { value: '14 / 22', pct: 64, note: '5 of 5 tasks report progress' } },
    { id: 'galexii', name: 'Galexii', value: '0 / 1', label: 'tasks done / total', pct: 0, items: null },
  ]);
  const t: Task = { ...(S.tasks.find((x) => x.id === 'fx-t5') as Task), column: 'done' };
  const oneDone = districtRows(snap({ tasks: S.tasks.map((x) => (x.id === 'fx-t5' ? t : x)) }));
  assert.deepEqual([oneDone[0].value, oneDone[0].pct], ['1 / 5', 20]);
  const noTasks = districtRows(snap({ tasks: [] }));
  assert.deepEqual(noTasks.map((d) => [d.value, d.pct]), [['no tasks yet', null], ['no tasks yet', null]]);
  assert.doesNotMatch(JSON.stringify(districtRows(S)), /milestone/i);
});

test("the unit card for Builder 2: provider usage shared by all Claude workers, last message age unknown", () => {
  const u = unitView(S, 'fx-builder', FIXTURE_NOW, TZ)!;
  assert.equal(u.name, 'Builder 2');
  assert.equal(u.subtitle, 'Builder · Claude');
  assert.deepEqual([u.state, u.stateLabel], ['working', 'Working']);
  assert.deepEqual(u.task, { title: 'World scene: citadel tiles and ruins', linked: true, steps: '3 of 5 steps done · Lighting', pct: 60 });
  assert.equal(u.lastMessage, 'Ruins pass done, lighting next');
  assert.equal(u.lastMessageAge, 'unknown');
  assert.equal(u.usageLabel, 'provider usage, shared by all Claude workers');
  assert.equal(u.usage, 'session 34% · weekly 16% · today 5%');
  assert.doesNotMatch(JSON.stringify(u), /this worker's usage/i);
});

test('a Codex unit: provider usage shared by all Codex workers, unknown; a needs-you unit shows its blocker', () => {
  const u = unitView(S, 'fx-codex-chief', FIXTURE_NOW, TZ)!;
  assert.deepEqual([u.state, u.stateLabel], ['needs-you', 'Needs you']);
  assert.equal(u.blocker, 'Needs your OK on a package');
  assert.equal(u.usageLabel, 'provider usage, shared by all Codex workers');
  assert.equal(u.usage, 'session unknown · weekly unknown · today unknown');
});

test('Stage 2: a paused (or idle, starting, unknown) worker reads "State unavailable", never "Paused"', () => {
  for (const st of ['paused', 'idle', 'starting', 'unknown'] as const) assert.equal(shownState(st), 'unavailable');
  const u = unitView(S, 'fx-paused', FIXTURE_NOW, TZ)!;
  assert.deepEqual([u.state, u.stateLabel], ['unavailable', 'State unavailable']);
  assert.equal(u.lastMessage, null, 'its own "Paused, work saved" is not shown');
  // Review of #26, finding 3: the card says the message is hidden, never "No message reported yet".
  assert.equal(u.lastMessageNote, "Message hidden: its state isn't shown in Stage 2");
  assert.equal(u.lastMessageNote, MESSAGE_HIDDEN);
  const { id: _id, ...shown } = u;
  assert.doesNotMatch(JSON.stringify(shown), /paus/i);
});

test('a unit that reported no message says so; a hidden-state unit with no message says that too', () => {
  const quiet = unitView(snap({ workers: S.workers.map((w) => (w.id === 'fx-builder' ? { ...w, lastMessage: null } : w)) }), 'fx-builder', FIXTURE_NOW, TZ)!;
  assert.deepEqual([quiet.lastMessage, quiet.lastMessageNote], [null, NO_MESSAGE]);
  const quietPaused = unitView(snap({ workers: S.workers.map((w) => (w.id === 'fx-paused' ? { ...w, lastMessage: null } : w)) }), 'fx-paused', FIXTURE_NOW, TZ)!;
  assert.deepEqual([quietPaused.lastMessage, quietPaused.lastMessageNote], [null, 'No message reported yet.']);
});

test('no task, a dangling task link, and unreported progress are each said plainly, never 0%', () => {
  const paused = unitView(S, 'fx-paused', FIXTURE_NOW, TZ)!;
  assert.deepEqual(paused.task, { title: 'No task linked', linked: false, steps: 'No progress reported', pct: null });
  const dangling = unitView(snap({ workers: [{ ...worker('fx-builder'), taskId: 'gone' }] }), 'fx-builder', FIXTURE_NOW, TZ)!;
  assert.equal(dangling.task.title, 'Its task is not in the snapshot');
  assert.equal(dangling.task.pct, null);
  const noProgress = unitView(snap({ tasks: S.tasks.map((t) => (t.id === 'fx-t2' ? { ...t, progress: null } : t)) }), 'fx-builder', FIXTURE_NOW, TZ)!;
  assert.deepEqual([noProgress.task.steps, noProgress.task.pct], ['No progress reported', null]);
  const zeroPlanned = unitView(snap({ tasks: S.tasks.map((t) => (t.id === 'fx-t2' ? { ...t, progress: { done: 0, planned: 0, label: null } } : t)) }), 'fx-builder', FIXTURE_NOW, TZ)!;
  assert.equal(zeroPlanned.task.pct, null);
});

test('an unknown or missing selection gives no card', () => {
  assert.equal(unitView(S, null, FIXTURE_NOW, TZ), null);
  assert.equal(unitView(S, 'nobody', FIXTURE_NOW, TZ), null);
});

test('the Chief the chat bar talks to: the Claude Chief first', () => {
  assert.equal(chiefOf(S)?.id, 'fx-chief');
  assert.equal(chiefOf(snap({ workers: S.workers.filter((w) => w.id !== 'fx-chief') }))?.id, 'fx-codex-chief');
  assert.equal(chiefOf(snap({ workers: [] })), null);
});

test('command results in plain words: sent, busy and not-available are all said', () => {
  const talk: Command = { type: 'worker.talk', workerId: 'fx-builder', text: 'hi' };
  assert.match(resultText(talk, 'Builder 2', { ok: true, seq: 3 }), /^Sent to Builder 2\./);
  assert.match(resultText(talk, 'Builder 2', { ok: false, code: 'busy', message: 'mid-turn' }), /mid-turn, so nothing was sent/);
  assert.equal(resultText(talk, 'Builder 2', { ok: false, code: 'not-available', message: 'no adapter' }), 'Not sent: no adapter');
  assert.equal(resultText({ type: 'worker.send-home', workerId: 'x' }, 'Designer', { ok: true, seq: 4 }), 'Designer is going home.');
});
