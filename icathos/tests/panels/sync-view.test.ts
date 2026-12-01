// The panels never say "live" while the feed may have an unresolved gap (the Claude Chief and Backend):
// "live" needs a snapshot AND exactly the store's `live`, and a snapshot never goes backwards within
// its epoch; everything else fails closed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadonlySnapshot as Snapshot } from '../../api/events.js';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { createSyncGuard, shownSync } from '../../panels/sync-view.js';

const at = (epoch: string, seq: number): Snapshot => ({ ...FIXTURE_SNAPSHOT, epoch, seq });

test('live only with a snapshot and exactly "live"', () => {
  assert.equal(shownSync(FIXTURE_SNAPSHOT, 'live'), 'live');
});

test('no snapshot is "connecting", whatever the status says (even "live")', () => {
  for (const s of ['live', 'resyncing', 'connecting', undefined, 'gap']) assert.equal(shownSync(null, s), 'connecting');
});

test('a snapshot with any status but "live" is "resyncing": last synced, not live', () => {
  for (const s of ['resyncing', 'connecting', 'stale', 'gap', 'Live', ' live', '', null, undefined, 1, {}]) {
    assert.equal(shownSync(FIXTURE_SNAPSHOT, s), 'resyncing', `status ${JSON.stringify(s)}`);
  }
});

test('a snapshot that goes backwards within its epoch (a late or stale reply) is never live', () => {
  const g = createSyncGuard();
  assert.equal(g.shown(at('e1', 5), 'live'), 'live');
  assert.equal(g.shown(at('e1', 7), 'live'), 'live');
  assert.equal(g.shown(at('e1', 6), 'live'), 'resyncing', 'seq 6 after seq 7 in the same epoch');
  assert.equal(g.shown(at('e1', 6), 'live'), 'resyncing', 'still behind');
  assert.equal(g.shown(at('e1', 7), 'live'), 'live', 'caught up again');
  assert.equal(g.shown(at('e1', 7), 'live'), 'live', 'a repeat of the same position (a re-render) stays live');
});

test('a new epoch (a server restart) starts its sequence again: not a gap', () => {
  const g = createSyncGuard();
  assert.equal(g.shown(at('e1', 40), 'live'), 'live');
  assert.equal(g.shown(at('e2', 1), 'live'), 'live');
  assert.equal(g.shown(at('e2', 0), 'live'), 'resyncing');
});

test('the guard still fails closed on status and missing snapshots', () => {
  const g = createSyncGuard();
  assert.equal(g.shown(null, 'live'), 'connecting');
  assert.equal(g.shown(at('e1', 3), 'resyncing'), 'resyncing');
  assert.equal(g.shown(at('e1', 3), 'gap'), 'resyncing');
  // A non-live snapshot doesn't move the newest-seen position.
  assert.equal(g.shown(at('e1', 9), 'resyncing'), 'resyncing');
  assert.equal(g.shown(at('e1', 4), 'live'), 'live');
});
