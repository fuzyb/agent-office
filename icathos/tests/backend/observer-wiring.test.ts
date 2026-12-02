// The observer wiring: each floor's meeting room → the track stream's stand-ups (fuzyb/agent-office#60),
// and each worker's paused flag → the observer, the v1 stream and the track stream's `pausing`.
// Proves: only whitelisted meeting fields leave the office (never its prompt, notes, output, preview,
// worktree, tokens, cost, review or caller), the pause is a yes or no only, the reads stay read-only,
// and the adapters keep their streams true and contiguous. No real office, process or network.

import test from 'node:test';
import assert from 'node:assert/strict';
import type { Meeting, WorkerInfo } from '../../../src/shared/protocol.js';
import { Observer, projectMeeting, type ObservableFloor, type ObserverEnvelope } from '../../../src/server/observer.js';
import { standUpOf, standUpsNow, TRACK_VERSION } from '../../api/track.js';
import { handleTrackMessage } from '../../server/track-adapter.js';
import { LiveAdapter, liveState } from '../../server/live-adapter.js';
import { LiveTrackAdapter, LIVE_TRACK_FEEDS, pausePending, standUpFromMeeting, standUpId } from '../../server/live-track.js';

const SECRET = 'SENTINEL-meeting-do-not-leak';
const NOW = Date.parse('2026-12-02T15:00:00Z');
const NY = 'America/New_York';

function worker(p: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    id: 'w1', kind: 'agent', provider: 'claude', deskId: 'd', name: 'Builder', role: 'developer', color: '#fff', status: 'idle',
    acked: false, createdBy: SECRET, createdAt: NOW - 60_000, cols: 80, rows: 24, viewers: [], viewerIds: [], prompt: SECRET, ...p,
  } as WorkerInfo;
}

function meeting(p: Partial<Meeting> = {}): Meeting {
  return {
    id: 'm1', pattern: 'debate', title: 'Pick the map renderer', prompt: `${SECRET} prompt`, output: `${SECRET}.md`,
    seats: [
      { role: 'Lead', deskId: 'chair-1', workerId: 'w1', workerName: 'Builder', tokens: 123456, cost: 9.99 },
      { role: 'Skeptic', deskId: 'chair-2', workerId: 'w2', workerName: 'Critic' },
    ],
    provider: 'claude', model: SECRET, rounds: 3, round: 1, step: 0,
    turns: [{ seat: 0, doing: `${SECRET} doing`, file: `${SECRET}/turn.md`, state: 'working' }],
    tokens: 777777, cost: 12.34, costKnown: true, status: 'running', reason: `${SECRET} reason`, calledBy: SECRET, owner: SECRET,
    startedAt: NOW - 30_000, worktree: { path: `C:/${SECRET}`, branch: SECRET, base: 'main' }, notes: `${SECRET}/notes.md`,
    commit: SECRET, review: { url: SECRET }, preview: `${SECRET} preview`, pr: 4242, issue: 4343,
    ...p,
  } as Meeting;
}

/** A floor that allows only what the observer may read; anything else throws. */
function guardedFloor(id: string, workers: WorkerInfo[], current: Meeting | null): ObservableFloor {
  const trap = (name: string, allowed: Record<string, unknown>) =>
    new Proxy(allowed, {
      get(t, k) {
        if (typeof k === 'string' && !(k in t)) throw new Error(`observer touched ${name}.${k}`);
        return (t as any)[k];
      },
    });
  return trap('floor', {
    id,
    def: { name: `Floor ${id}`, repo: `example/${id}` },
    workers: trap('workers', { list: () => workers, icathos: trap('icathos', { lastSaid: () => null, checklist: () => null }) }),
    queue: trap('queue', { state: () => ({ tasks: [], maxWorkers: 1 }) }),
    meetings: trap('meetings', { state: () => ({ current, past: [{ id: 'old', summary: SECRET }] }) }),
    // S4-M5: the floor's QA list (none here) and its pull-request facts, read only.
    qa: trap('qa', { state: () => ({ prs: [] }) }),
    github: trap('github', { extras: () => undefined }),
  }) as unknown as ObservableFloor;
}

/** The SSE wire, simulated: what an adapter receives is JSON, as EventSource hands it over. */
const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** An observer feeding a v1 LiveAdapter and a LiveTrackAdapter, frame by frame. */
function feed(o: Observer) {
  const live = new LiveAdapter({ now: () => NOW, timeZone: NY });
  const track = new LiveTrackAdapter({ epoch: 'track-1', now: () => NOW });
  const results: string[] = [];
  const send = (event: string, data: unknown) => {
    results.push(live.ingest(event, wire(data)));
    results.push(track.ingest(event, wire(data)));
  };
  send('snapshot', o.snapshot());
  const off = o.subscribe((env: ObserverEnvelope) => send('events', [env]));
  return { live, track, results, send, off };
}

// ── The observer: the meeting room ─────────────────────────────────────────────

test('a meeting leaves the office as its whitelisted fields only: never its prompt, notes, output, preview, worktree, tokens, cost, review or caller', () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'meeting', state: { current: meeting(), past: [] } });
  const s = o.snapshot();
  assert.equal(JSON.stringify([s, o.since('e1', 0)]).includes(SECRET), false, 'no sentinel in the snapshot or the log');
  assert.deepEqual(s.meetings, [{
    floor: 'f', id: 'm1', title: 'Pick the map renderer', pattern: 'debate', status: 'running',
    seats: [{ workerId: 'w1', name: 'Builder', part: 'Lead' }, { workerId: 'w2', name: 'Critic', part: 'Skeptic' }],
    round: 1, rounds: 3, startedAt: NOW - 30_000, finishedAt: null,
  }]);
  assert.deepEqual(Object.keys(s.meetings[0]).sort(), ['finishedAt', 'floor', 'id', 'pattern', 'rounds', 'round', 'seats', 'startedAt', 'status', 'title'].sort());
  assert.deepEqual(o.since('e1', 0)!.map((e) => e.event.t), ['meeting']);
});

test('the meeting room: a change is one event, no change is none, a cleared room is null, and junk is no meeting', () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'meeting', state: { current: meeting(), past: [] } });
  o.see('f', { t: 'meeting', state: { current: meeting({ tokens: 1, cost: 2, preview: 'more text' }), past: [] } });
  assert.equal(o.snapshot().seq, 1, 'tokens, cost and preview are not observed, so they are no change');
  o.see('f', { t: 'meeting', state: { current: meeting({ round: 2 }), past: [] } });
  assert.equal(o.snapshot().meetings[0].round, 2);
  o.see('f', { t: 'meeting', state: { current: meeting({ status: 'done', round: 2, finishedAt: NOW }), past: [] } });
  assert.deepEqual([o.snapshot().meetings[0].status, o.snapshot().meetings[0].finishedAt], ['done', NOW]);
  o.see('f', { t: 'meeting', state: { current: null, past: [] } });
  assert.deepEqual(o.snapshot().meetings, []);
  assert.deepEqual(o.since('e1', 3)!.map((e) => e.event), [{ t: 'meeting', floor: 'f', meeting: null }]);
  for (const bad of [{ id: '' }, { status: 'later' }, { startedAt: undefined }]) {
    assert.equal(projectMeeting('f', meeting(bad as Partial<Meeting>)), null, JSON.stringify(bad));
  }
  assert.equal(projectMeeting('f', null), null);
  const many = meeting({ seats: Array.from({ length: 12 }, (_, i) => ({ role: `R${i}`, deskId: `c${i}` })) });
  assert.equal(projectMeeting('f', many)!.seats.length, 8, 'seats are capped');
  assert.deepEqual(projectMeeting('f', many)!.seats[0], { workerId: null, name: null, part: 'R0' }, 'an empty chair: nobody, never a guess');
});

test("sync() reads each floor's meeting room through meetings.state() only, and a floor that goes away takes its meeting with it", () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [worker()], meeting()), guardedFloor('b', [], null)]);
  assert.deepEqual(o.snapshot().meetings.map((m) => [m.floor, m.id]), [['a', 'm1']]);
  assert.equal(JSON.stringify(o.snapshot()).includes(SECRET), false, "the room's past records are not read into the feed");
  const before = o.snapshot().seq;
  o.sync([guardedFloor('b', [], null)]);
  assert.deepEqual(o.snapshot().meetings, []);
  assert.ok(o.since('e1', before)!.some((e) => e.event.t === 'meeting' && e.event.floor === 'a' && e.event.meeting === null));
});

// ── The observer: pause ───────────────────────────────────────────────────────

test("a worker's pause leaves the office as a yes or no only: never who paused it or when", () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'worker.update', worker: worker() });
  assert.equal(o.snapshot().workers[0].paused, false);
  o.see('f', { t: 'worker.update', worker: worker({ paused: { by: SECRET, at: 12345 } }) });
  assert.equal(o.snapshot().workers[0].paused, true);
  assert.equal(o.snapshot().seq, 2, 'pausing is one change');
  o.see('f', { t: 'worker.update', worker: worker({ paused: { by: 'someone else', at: 99999 } }) });
  assert.equal(o.snapshot().seq, 2, 'who and when are not observed, so they are no change');
  const all = JSON.stringify([o.snapshot(), o.since('e1', 0)]);
  assert.equal(all.includes(SECRET) || all.includes('12345') || all.includes('someone else'), false);
});

// ── The v1 stream ─────────────────────────────────────────────────────────────

test('v1: a paused worker at rest is paused (the owner\'s doing); mid-turn it keeps its real state until the turn ends', () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'worker.update', worker: worker({ status: 'working', workingSince: NOW - 5_000 }) });
  const { live, results } = feed(o);
  const state = () => live.snapshot().workers.find((w) => w.id === 'w1')!;
  assert.equal(state().state, 'working');
  o.see('f', { t: 'worker.update', worker: worker({ status: 'working', workingSince: NOW - 5_000, paused: { by: 'x', at: 1 } }) });
  assert.equal(state().state, 'working', 'a pause never stops a running turn');
  o.see('f', { t: 'worker.update', worker: worker({ status: 'done', waitingSince: NOW, paused: { by: 'x', at: 1 } }) });
  assert.deepEqual([state().state, state().stateSource, state().blocker], ['paused', 'command', null]);
  o.see('f', { t: 'worker.update', worker: worker({ status: 'done', waitingSince: NOW }) });
  assert.deepEqual([state().state, state().stateSource], ['done', 'hook'], 'resumed: back to the real state, nothing typed');
  assert.ok(results.every((r) => r === 'ok'), results.join());
  for (const status of ['starting', 'working', 'needs_input', 'exited', 'offline'] as const) {
    assert.notEqual(liveState({ status, exitCode: null, waitingSince: null, paused: true }, new Date(NOW).toISOString()).state, 'paused', status);
  }
  for (const status of ['idle', 'done'] as const) {
    assert.equal(liveState({ status, exitCode: null, waitingSince: null, paused: true }, new Date(NOW).toISOString()).state, 'paused', status);
    assert.equal(liveState({ status, exitCode: null, waitingSince: null }, new Date(NOW).toISOString()).state, status, 'an older observer: no pause known');
  }
});

test('v1: meeting events are read and skipped (seq stays in step); an older observer without meetings or pause still works', () => {
  const o = new Observer(500, 'e1');
  o.see('f', { t: 'worker.update', worker: worker() });
  const { live, results } = feed(o);
  const v1 = live.snapshot().seq;
  o.see('f', { t: 'meeting', state: { current: meeting(), past: [] } });
  o.see('f', { t: 'worker.update', worker: worker({ status: 'working' }) });
  assert.ok(results.every((r) => r === 'ok'), results.join());
  assert.equal(live.snapshot().workers[0].state, 'working', 'the event after a meeting event still applies');
  assert.equal(live.snapshot().seq, v1 + 1, 'the meeting itself is no v1 event');
  assert.equal(live.observerResume(), 'e1:3');

  const old = new LiveAdapter({ now: () => NOW, timeZone: NY });
  const w = { id: 'w1', floor: 'f', name: 'Builder', role: null, provider: 'codex', status: 'idle', waitingSince: null, workingSince: null, exitCode: null, createdAt: NOW };
  assert.equal(old.ingest('snapshot', { epoch: 'x', seq: 0, workers: [w], tasks: [], limits: { claude: null, codex: null } }), 'ok');
  assert.equal(old.snapshot().workers[0].state, 'idle');
  assert.equal(old.ingest('snapshot', { epoch: 'x', seq: 0, workers: [{ ...w, paused: 'yes' }], tasks: [], limits: { claude: null, codex: null } }), 'invalid');
});

// ── The track stream ──────────────────────────────────────────────────────────

test("track: each floor's meeting room is a stand-up at its district's war table, start to end", () => {
  const o = new Observer(500, 'e1');
  o.sync([guardedFloor('a', [worker()], meeting())]);
  const { track, results } = feed(o);
  const t = () => track.trackSnapshot();
  assert.equal(t().trackVersion, TRACK_VERSION);
  assert.equal(t().origin.kind, 'live');
  assert.deepEqual(t().feeds, LIVE_TRACK_FEEDS);
  assert.equal(t().feeds.standups, true);
  assert.deepEqual(t().districts, [{ id: 'a', name: 'Floor a', repo: 'example/a', source: 'office' }]);
  assert.deepEqual(t().standUps, [{
    id: standUpId('a', 'm1'), district: 'a', title: 'Pick the map renderer', kind: 'debate', status: 'running',
    seats: [{ workerId: 'w1', name: 'Builder', part: 'Lead' }, { workerId: 'w2', name: 'Critic', part: 'Skeptic' }],
    round: 1, rounds: 3, startedAt: new Date(NOW - 30_000).toISOString(), endedAt: null, source: 'office',
  }]);
  const now = standUpsNow(t(), 'a');
  assert.equal(now.kind === 'known' && now.running.length, 1);
  assert.equal(standUpOf(t(), 'w2')?.id, standUpId('a', 'm1'));

  o.see('a', { t: 'meeting', state: { current: meeting({ round: 2 }), past: [] } });
  assert.equal(t().standUps[0].round, 2);
  o.see('a', { t: 'meeting', state: { current: meeting({ round: 2, status: 'stopped', finishedAt: NOW }), past: [] } });
  assert.deepEqual([t().standUps[0].status, t().standUps[0].endedAt], ['stopped', new Date(NOW).toISOString()]);
  assert.equal(standUpOf(t(), 'w2'), null, 'nobody sits at a finished stand-up');
  o.see('a', { t: 'meeting', state: { current: meeting({ id: 'm2', pattern: 'review', startedAt: NOW }), past: [] } });
  assert.deepEqual(t().standUps.map((s) => [s.id, s.kind]), [[standUpId('a', 'm2'), 'review']], 'the next meeting replaces the last in the room');
  o.see('a', { t: 'meeting', state: { current: null, past: [] } });
  assert.deepEqual(t().standUps, [], 'a cleared room: no stand-up');
  assert.ok(results.every((r) => r === 'ok'), results.join());
  assert.equal(JSON.stringify([t(), track.trackEventsSince('track-1', 0)]).includes(SECRET), false);
});

test('track: a meeting that is not a true record is left out, never repaired; rounds are given only when they make sense', () => {
  const m = (p: Partial<Meeting>) => projectMeeting('a', meeting(p))!;
  assert.equal(standUpFromMeeting(m({ seats: [] })), null, 'nobody at the table');
  assert.equal(standUpFromMeeting(m({ status: 'done', finishedAt: undefined })), null, 'finished, with no end time');
  assert.equal(standUpFromMeeting(m({ status: 'done', finishedAt: NOW - 60_000 })), null, 'ends before it starts');
  assert.deepEqual([standUpFromMeeting(m({ round: 0 }))!.round, standUpFromMeeting(m({ round: 0 }))!.rounds], [null, null]);
  assert.deepEqual([standUpFromMeeting(m({ round: 5, rounds: 3 }))!.round, standUpFromMeeting(m({ round: 5, rounds: 3 }))!.rounds], [null, null]);
  assert.equal(standUpFromMeeting(m({ status: 'running', finishedAt: NOW }))!.endedAt, null, 'running: no end, whatever else is said');

  const o = new Observer(500, 'e1');
  const { track } = feed(o);
  o.see('a', { t: 'meeting', state: { current: meeting(), past: [] } });
  assert.equal(track.trackSnapshot().standUps.length, 1);
  o.see('a', { t: 'meeting', state: { current: meeting({ status: 'done', finishedAt: undefined }), past: [] } });
  assert.deepEqual(track.trackSnapshot().standUps, [], 'its earlier record is withdrawn, not left running');
});

test("track: a pause asked mid-turn is pending until the worker comes to rest; v1 then shows it paused", () => {
  const o = new Observer(500, 'e1');
  o.see('a', { t: 'worker.update', worker: worker({ status: 'working' }) });
  const { live, track, results } = feed(o);
  const pausing = () => track.trackSnapshot().pausing.map((p) => p.workerId);
  const v1 = () => live.snapshot().workers[0].state;
  o.see('a', { t: 'worker.update', worker: worker({ status: 'working', paused: { by: 'x', at: 1 } }) });
  assert.deepEqual([pausing(), v1()], [['w1'], 'working']);
  assert.equal(track.trackSnapshot().pausing[0].requestedAt, new Date(NOW).toISOString());
  o.see('a', { t: 'worker.update', worker: worker({ status: 'needs_input', paused: { by: 'x', at: 1 } }) });
  assert.deepEqual(pausing(), ['w1'], 'still mid-turn');
  o.see('a', { t: 'worker.update', worker: worker({ status: 'done', paused: { by: 'x', at: 1 } }) });
  assert.deepEqual([pausing(), v1()], [[], 'paused'], 'took effect');
  o.see('a', { t: 'worker.update', worker: worker({ status: 'working', paused: { by: 'x', at: 1 } }) });
  o.see('a', { t: 'worker.update', worker: worker({ status: 'working' }) });
  assert.deepEqual(pausing(), [], 'withdrawn');
  o.see('a', { t: 'worker.update', worker: worker({ status: 'working', paused: { by: 'x', at: 1 } }) });
  o.see('a', { t: 'worker.remove', workerId: 'w1' });
  assert.deepEqual(pausing(), [], 'a worker that went home is pending nothing');
  assert.ok(results.every((r) => r === 'ok'), results.join());
  assert.equal(pausePending({ ...wire(o.snapshot()).workers[0], provider: 'gemini', paused: true, status: 'working' } as any), false);
});

test('track: a new observer (an office restart) is reconciled into events under the same track epoch; gaps and junk resync or are refused', () => {
  const a = new Observer(500, 'obs-a');
  a.sync([guardedFloor('a', [worker({ status: 'working', paused: { by: 'x', at: 1 } })], meeting()), guardedFloor('b', [], meeting({ id: 'mb' }))]);
  const { track } = feed(a);
  assert.deepEqual(track.trackSnapshot().districts.map((d) => d.id), ['a', 'b']);
  assert.deepEqual(track.trackSnapshot().pausing.map((p) => p.workerId), ['w1']);
  const seq = track.trackSnapshot().seq;

  const b = new Observer(500, 'obs-b');
  b.sync([guardedFloor('a', [worker({ status: 'idle' })], meeting({ round: 3 }))]);
  assert.equal(track.ingest('snapshot', wire(b.snapshot())), 'ok');
  const s = track.trackSnapshot();
  assert.equal(s.epoch, 'track-1', 'one track epoch per adapter');
  assert.deepEqual(s.districts.map((d) => d.id), ['a']);
  assert.deepEqual(s.standUps.map((x) => [x.id, x.round]), [[standUpId('a', 'm1'), 3]]);
  assert.deepEqual(s.pausing, []);
  const after = track.trackEventsSince('track-1', seq)!;
  assert.deepEqual(after.map((e) => e.seq), after.map((_, i) => seq + 1 + i), 'contiguous');
  assert.equal(track.observerResume(), `obs-b:${b.snapshot().seq}`);

  assert.equal(track.ingest('events', [{ epoch: 'obs-b', seq: b.snapshot().seq + 2, event: { t: 'floor.gone', id: 'a' } }]), 'resync');
  assert.equal(track.ingest('events', [{ epoch: 'obs-b', seq: b.snapshot().seq + 1, event: { t: 'meeting', floor: 'a', meeting: { floor: 'zzz', id: 'x' } } }]), 'invalid');
  assert.equal(track.ingest('events', [{ epoch: 'obs-b', seq: b.snapshot().seq + 1, event: { t: 'meeting', floor: 'a', meeting: { ...wire(b.snapshot()).meetings[0], floor: 'other' } } }]), 'invalid', "another floor's meeting");
  assert.equal(track.ingest('snapshot', { ...wire(b.snapshot()), meetings: [{ floor: 'a' }] }), 'invalid');
  assert.equal(track.trackSnapshot().seq, s.seq, 'nothing refused was applied');
});

test('track: read-only (talk answers not-available), and a client can say hello at track v2', async () => {
  const track = new LiveTrackAdapter({ epoch: 'track-1', now: () => NOW });
  const r = await track.trackCommand({ type: 'talk.send', target: { kind: 'worker', workerId: 'w1' }, text: 'hi' });
  assert.deepEqual([r.ok, !r.ok && r.code], [false, 'not-available']);
  const [hello] = await handleTrackMessage(track, { type: 'track-hello', id: '1', trackVersion: TRACK_VERSION, resume: null });
  assert.equal(hello.type, 'track-snapshot');
  assert.equal(track.trackSnapshot().seq, 0);
});
