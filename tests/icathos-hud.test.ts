// The Icathos HUD's logic (client/features/icathos-hud/logic.ts): each worker's status in the design
// system's six, the gauges' levels and staleness, the desks list's order, and which desk is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STALE_GAUGE_MS, STATUS_ICON, deskOrder, gaugeLevel, planGauges, selectedOf, statusOf, taskOf, waitingCount } from '../src/client/features/icathos-hud/logic.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

type W = Pick<WorkerInfo, 'status' | 'lost' | 'exitCode' | 'name' | 'waitingSince'>;
const w = (name: string, status: WorkerInfo['status'], extra: Partial<W> = {}): W => ({ name, status, ...extra });

test('every office status is one of the six, with an icon and a word', () => {
  const statuses: WorkerInfo['status'][] = ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'];
  for (const s of statuses) {
    const out = statusOf({ status: s });
    assert.ok(STATUS_ICON[out.key], `${s} has an icon`);
    assert.ok(out.label.trim(), `${s} has a word`);
  }
  assert.equal(statusOf({ status: 'working' }).key, 'working');
  assert.equal(statusOf({ status: 'starting' }).key, 'working');
  assert.equal(statusOf({ status: 'needs_input' }).key, 'needs-you');
  assert.equal(statusOf({ status: 'done' }).key, 'done');
  assert.equal(statusOf({ status: 'idle' }).key, 'idle');
  assert.equal(statusOf({ status: 'offline' }).key, 'unknown');
  // Ended badly, or its worktree is gone: blocked, whatever it was doing.
  assert.equal(statusOf({ status: 'exited', exitCode: 1 }).key, 'blocked');
  assert.equal(statusOf({ status: 'exited', exitCode: 0 }).key, 'unknown');
  assert.equal(statusOf({ status: 'working', lost: { branch: 'origin' } as WorkerInfo['lost'] }).key, 'blocked');
});

test('a gauge is fine under 70%, a warning to 84%, critical from 85%, and unknown when stale or unread', () => {
  const now = 1_000_000_000;
  assert.equal(gaugeLevel(69.9, now, now), 'ok');
  assert.equal(gaugeLevel(70, now, now), 'warn');
  assert.equal(gaugeLevel(84, now, now), 'warn');
  assert.equal(gaugeLevel(85, now, now), 'over');
  assert.equal(gaugeLevel(100, now, now), 'over');
  assert.equal(gaugeLevel(10, 0, now), 'unknown', 'never read');
  assert.equal(gaugeLevel(10, now - STALE_GAUGE_MS - 1, now), 'unknown', 'older than two hours');
  assert.equal(gaugeLevel(undefined), 'unknown');
  const [session, week] = planGauges([{ label: '5h session', pct: 34.4 }, { label: 'Week', pct: 120, resetsAt: now + 1 }], now, now);
  assert.deepEqual([session.label, session.pct, session.text, session.level], ['Claude 5h session', 34, '34%', 'ok']);
  assert.deepEqual([week.pct, week.level, week.resetsAt], [100, 'over', now + 1]);
  const [stale] = planGauges([{ label: 'Week', pct: 50 }], now - STALE_GAUGE_MS - 1, now);
  assert.deepEqual([stale.pct, stale.text, stale.level], [undefined, 'unknown', 'unknown'], 'a stale reading shows no number');
});

test('the desks list puts who needs you first, longest waiting first, then blocked, working, done, idle', () => {
  const list = deskOrder([
    w('Idle Ida', 'idle'),
    w('Done Dan', 'done'),
    w('Ask Late', 'needs_input', { waitingSince: 200 }),
    w('Busy Bo', 'working'),
    w('Ask Early', 'needs_input', { waitingSince: 100 }),
    w('Broke Bea', 'exited', { exitCode: 2 }),
    w('Asleep Al', 'offline'),
    w('Aardvark', 'working'),
  ]);
  assert.deepEqual(
    list.map((x) => x.name),
    ['Ask Early', 'Ask Late', 'Broke Bea', 'Aardvark', 'Busy Bo', 'Done Dan', 'Idle Ida', 'Asleep Al'],
  );
  assert.equal(waitingCount([w('a', 'needs_input'), w('b', 'needs_input', { lost: { branch: 'origin' } as WorkerInfo['lost'] }), w('c', 'working')]), 1);
});

test('the selected desk is the one picked while it is here, else the open terminal, else the first desk', () => {
  assert.equal(selectedOf(['a', 'b', 'c'], 'b', 'c'), 'b');
  assert.equal(selectedOf(['a', 'c'], 'b', 'c'), 'c', 'the picked one went home');
  assert.equal(selectedOf(['a', 'c'], null, null), 'a');
  assert.equal(selectedOf([], 'b', 'c'), null);
});

test('its task is the office summary, else its title, what it last did, or what it was asked', () => {
  assert.equal(taskOf({ task: { name: 'n', summary: 'Ship the HUD' }, title: 't' }), 'Ship the HUD');
  assert.equal(taskOf({ title: 'A title', activity: 'Reading x' }), 'A title');
  assert.equal(taskOf({ activity: 'Reading x', prompt: 'p' }), 'Reading x');
  assert.equal(taskOf({ prompt: '  ' }), undefined);
});
