// The rollback decision (U-3's three failing releases, and the good one) and release clean-up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXIT_WATCH_MS, GATE_MS, decide, pruneCandidates, rollbackBanner, type Observed } from '../../launcher/decide.js';

const sha = 'e'.repeat(40);
const prev = 'f'.repeat(40);
const at = (ms: number, over: Partial<Observed> = {}): Observed => ({
  expectedSha: sha,
  startedAt: 1000,
  now: 1000 + ms,
  health: false,
  version: null,
  appReady: false,
  exitedAt: null,
  ...over,
});
const good = { health: true, version: sha, appReady: true };

test('a release whose backend exits at once rolls back', () => {
  assert.deepEqual(decide(at(2000, { exitedAt: 2500 })), { kind: 'rollback', reason: 'exited' });
  // Even after passing every gate, an exit inside 2 minutes rolls back.
  assert.deepEqual(decide(at(EXIT_WATCH_MS - 1, { ...good, exitedAt: 1000 + EXIT_WATCH_MS - 1 })), { kind: 'rollback', reason: 'exited' });
});

test('a release that never answers /api/version rolls back at 90 s', () => {
  assert.deepEqual(decide(at(GATE_MS - 1, { health: true, appReady: true })), { kind: 'wait' });
  assert.deepEqual(decide(at(GATE_MS, { health: true, appReady: true })), { kind: 'rollback', reason: 'no-version' });
});

test('a release whose renderer never sends app.ready rolls back at 90 s', () => {
  assert.deepEqual(decide(at(GATE_MS - 1, { health: true, version: sha })), { kind: 'wait' });
  assert.deepEqual(decide(at(GATE_MS, { health: true, version: sha })), { kind: 'rollback', reason: 'no-app-ready' });
});

test("a release whose office never answers /api/health rolls back at 90 s", () => {
  assert.deepEqual(decide(at(GATE_MS)), { kind: 'rollback', reason: 'no-health' });
});

test('a different version answering rolls back at once (the new code is not what runs)', () => {
  assert.deepEqual(decide(at(5000, { ...good, version: prev })), { kind: 'rollback', reason: 'wrong-version' });
});

test('a good release is watched until 2 minutes, then kept; a later exit is not a rollback', () => {
  assert.deepEqual(decide(at(10_000)), { kind: 'wait' });
  assert.deepEqual(decide(at(30_000, good)), { kind: 'watch' });
  assert.deepEqual(decide(at(EXIT_WATCH_MS, good)), { kind: 'keep' });
  assert.deepEqual(decide(at(EXIT_WATCH_MS + 5000, { ...good, exitedAt: 1000 + EXIT_WATCH_MS + 1 })), { kind: 'keep' });
});

test('the banner names the release, the reason and where the owner is now', () => {
  assert.equal(rollbackBanner(sha, 'no-version', prev), "The update to eeeeeee didn't start (the office didn't say its version). You're back on fffffff.");
});

test('pruning keeps the newest three and never the current, the previous or a folder not named by a SHA', () => {
  const s = (c: string) => c.repeat(40);
  const folders = [
    { name: s('1'), stagedAt: 1 },
    { name: s('2'), stagedAt: 2 },
    { name: s('3'), stagedAt: 3 },
    { name: s('4'), stagedAt: 4 },
    { name: s('5'), stagedAt: 5 },
    { name: s('6'), stagedAt: 6 },
    { name: 'notes', stagedAt: 0 },
    { name: `${s('7')}.tmp`, stagedAt: 0 },
  ];
  assert.deepEqual(pruneCandidates(folders, { sha: s('6'), previous: s('5') }, []), [s('3'), s('2'), s('1')]);
  // An older current and previous (after newer releases failed to stage) are still kept.
  assert.deepEqual(pruneCandidates(folders, { sha: s('2'), previous: s('1') }, []), [s('3')]);
  assert.deepEqual(pruneCandidates(folders, null, [], 10), []);
  assert.deepEqual(pruneCandidates([], null, []), []);
});

test('pruning never offers a release the current or previous one depends on', () => {
  const s = (c: string) => c.repeat(40);
  const folders = [1, 2, 3, 4, 5].map((n) => ({ name: s(String(n)), stagedAt: n }));
  // Release 1 holds packages that releases 4 and 5 run on (a layout from before the shared store): never offered.
  assert.deepEqual(pruneCandidates(folders, { sha: s('5'), previous: s('4') }, new Set([s('1')])), [s('2')]);
  assert.deepEqual(pruneCandidates(folders, { sha: s('5'), previous: s('4') }, []), [s('2'), s('1')]);
});
