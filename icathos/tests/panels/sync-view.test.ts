// The panels never say "live" while the feed may have an uncovered gap (the Claude Chief, 2026-12-01):
// "live" needs a snapshot AND exactly the store's `live`; everything else fails closed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { shownSync } from '../../panels/sync-view.js';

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
