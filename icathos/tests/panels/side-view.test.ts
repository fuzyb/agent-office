// The rundown, districts, unit card and team channel show only what the snapshot backs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Command, Snapshot, Task, Worker } from '../../panels/contract.js';
import { FIXTURE_NOW, FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { deepFreeze } from '../../panels/freeze.js';
import { channelLines, chiefOf, districtRows, rundownView, shownState, unitView } from '../../panels/side-view.js';
import { resultText } from '../../panels/unitcard.js';

const TZ = 'America/New_York';
const S: Snapshot = deepFreeze(structuredClone(FIXTURE_SNAPSHOT));
const snap = (p: Partial<Snapshot>): Snapshot => deepFreeze({ ...structuredClone(FIXTURE_SNAPSHOT), ...p });
const task = (id: string): Task => S.tasks.find((t) => t.id === id) as Task;
const worker = (id: string): Worker => S.workers.find((w) => w.id === id) as Worker;

test('the fixture rundown: 0 shipped today, 3 in progress, 0 blocked, 1 needs you, and why', () => {
  const r = rundownView(S, FIXTURE_NOW, TZ);
  assert.deepEqual([r.shippedToday, r.inProgress, r.blocked, r.needYou], [0, 3, 0, 1]);
  assert.equal(r.asOf, 'As of 12:30 PM');
  assert.equal(r.headline, 'Needs you: Needs your OK on a package (Codex Chief).');
});

test('rundown counts: done today only, blocked excludes the owner\'s items, the headline names the blocker', () => {
  const doneToday: Task = { ...task('fx-t5'), id: 'x-done', column: 'done', updatedAt: '2026-12-01T14:00:00.000Z' };
  const doneYesterday: Task = { ...task('fx-t5'), id: 'x-old', column: 'done', updatedAt: '2026-12-01T04:00:00.000Z' }; // 23:00 the day before in New York
  const stuck: Task = { ...task('fx-t2'), id: 'x-stuck', blockers: [{ kind: 'environment', text: "Reviewer H's sandbox has no network", since: S.generatedAt, waitingOn: null }] };
  const r = rundownView(snap({ tasks: [...S.tasks, doneToday, doneYesterday, stuck] }), FIXTURE_NOW, TZ);
  assert.equal(r.shippedToday, 1);
  assert.equal(r.inProgress, 4);
  assert.equal(r.blocked, 1);
  assert.equal(r.needYou, 1);
  assert.equal(r.headline, "Blocked: Reviewer H's sandbox has no network (Builder 2).");
});

test('nothing waiting reads as such', () => {
  const r = rundownView(snap({ workers: [], tasks: [] }), FIXTURE_NOW, TZ);
  assert.deepEqual([r.shippedToday, r.inProgress, r.blocked, r.needYou], [0, 0, 0, 0]);
  assert.match(r.headline, /Nothing is blocked/);
});

test('districts: tasks done out of tasks listed; no milestone is claimed', () => {
  assert.deepEqual(districtRows(S), [
    { id: 'icathos', name: 'Icathos', detail: '0 of 5 tasks done', pct: 0 },
    { id: 'galexii', name: 'Galexii', detail: '0 of 1 task done', pct: 0 },
  ]);
  const noTasks = districtRows(snap({ tasks: [] }));
  assert.deepEqual(noTasks.map((d) => [d.detail, d.pct]), [['no tasks yet', null], ['no tasks yet', null]]);
});

test("the unit card for Builder 2: the mockup's card, from the snapshot", () => {
  const u = unitView(S, 'fx-builder', FIXTURE_NOW, TZ)!;
  assert.equal(u.name, 'Builder 2');
  assert.equal(u.subtitle, 'Builder · Claude');
  assert.deepEqual([u.state, u.stateLabel], ['working', 'Working']);
  assert.deepEqual(u.task, { title: 'World scene: citadel tiles and ruins', linked: true, steps: '3 of 5 steps done · Lighting', pct: 60 });
  assert.equal(u.lastMessage, 'Ruins pass done, lighting next');
  assert.equal(u.usage, 'Claude, all workers: session 34% · weekly 16% · today 5%');
});

test('a Codex unit shows its usage as unknown; a needs-you unit shows its blocker', () => {
  const u = unitView(S, 'fx-codex-chief', FIXTURE_NOW, TZ)!;
  assert.deepEqual([u.state, u.stateLabel], ['needs-you', 'Needs you']);
  assert.equal(u.blocker, 'Needs your OK on a package');
  assert.equal(u.usage, 'Codex, all workers: session unknown · weekly unknown · today unknown');
});

test('Stage 2: a paused (or idle, starting, unknown) worker reads "State unavailable", never "Paused"', () => {
  for (const st of ['paused', 'idle', 'starting', 'unknown'] as const) assert.equal(shownState(st), 'unavailable');
  const u = unitView(S, 'fx-paused', FIXTURE_NOW, TZ)!;
  assert.deepEqual([u.state, u.stateLabel], ['unavailable', 'State unavailable']);
  assert.equal(u.lastMessage, null, 'its own "Paused, work saved" is not shown');
  // Everything shown (not the fixture's internal id, "fx-paused").
  const { id: _id, ...shown } = u;
  assert.doesNotMatch(JSON.stringify(shown), /paus/i);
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

test("the team channel: units' latest words, Stage 2 units only (no paused unit's message)", () => {
  const lines = channelLines(S, 10);
  assert.ok(lines.length === 5);
  assert.ok(lines.every((l) => l.workerId !== 'fx-paused'));
  assert.equal(channelLines(S).length, 3);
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
