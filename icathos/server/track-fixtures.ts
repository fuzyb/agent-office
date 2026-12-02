// FIXTURE DATA for the track stream: districts, a milestone, chat and team-channel messages, media
// references, shipped pull requests, a pause request and stand-ups, written against the v1 fixtures
// (fixtures.ts: the same FIXTURE_NOW, workers and tasks). None of it describes a real worker,
// message, pull request or file. Every snapshot says `origin.kind: 'fixture'`, and the pull
// request numbers point at `example/fixture`, not a real repository.
//
// Media references have `url: null`: the office serves no media in Stage 3 (design note item G),
// so the panels show the reference (title, kind, role) and say the file is not served yet.

import type { ReadonlySnapshot } from '../api/events.js';
import { FIXTURE_ORIGIN } from './fake-adapter.js';
import { ALL_FEEDS, FakeTrackBackend } from './fake-track.js';
import { createFixtureBackend, FIXTURE_NOW } from './fixtures.js';

const at = (minutesAgo: number): string => new Date(FIXTURE_NOW - minutesAgo * 60_000).toISOString();

/**
 * A fake track backend loaded with the fixtures. `core` is the v1 state its talk rules read; by
 * default a fresh `createFixtureBackend()`.
 */
export function createFixtureTrackBackend(
  core: () => ReadonlySnapshot = (() => { const b = createFixtureBackend(); return () => b.snapshot(); })(),
  now: () => number = () => FIXTURE_NOW,
): FakeTrackBackend {
  const t = new FakeTrackBackend({ epoch: 'fixture-track-1', now, core, origin: FIXTURE_ORIGIN, feeds: ALL_FEEDS });
  const fixture = 'fixture' as const;

  t.putDistrict({ id: 'galexii', name: 'Galexii', repo: null, source: fixture });
  t.putDistrict({ id: 'icathos', name: 'Icathos', repo: 'example/fixture', source: fixture });

  t.putMilestone({
    id: 'fx-m1', district: 'icathos', title: 'Stage 3: talk and track', due: '2026-12-05T22:00:00.000Z',
    taskIds: ['fx-t1', 'fx-t2', 'fx-t3', 'fx-t4', 'fx-t5'], source: fixture,
  });

  // Shipped overnight (the morning window starts 18:00 New York the day before) and one earlier.
  t.recordShipped({ id: 'fx-s0', repo: 'example/fixture', number: 98, title: 'Usage bars: unknown is never 0%', district: 'icathos', taskId: null, at: '2026-11-30T15:00:00.000Z', atApproximate: true, source: fixture });
  t.recordShipped({ id: 'fx-s1', repo: 'example/fixture', number: 101, title: 'Units walk to their stations', district: 'icathos', taskId: null, at: '2026-12-01T03:10:00.000Z', atApproximate: true, source: fixture });
  t.recordShipped({ id: 'fx-s2', repo: 'example/fixture', number: 102, title: 'Task board columns from live states', district: 'icathos', taskId: null, at: '2026-12-01T13:40:00.000Z', atApproximate: true, source: fixture });

  // The owner and the Chief (chat), and units talking to each other (team channel).
  t.post({ id: 'fx-msg-1', at: at(50), channel: 'chat', from: { kind: 'owner' }, to: { kind: 'worker', workerId: 'fx-chief', name: 'Claude Chief' }, text: 'Morning. What shipped overnight?', media: [], source: fixture });
  t.post({ id: 'fx-msg-2', at: at(48), channel: 'chat', from: { kind: 'worker', workerId: 'fx-chief', name: 'Claude Chief' }, to: { kind: 'owner' }, text: 'Two PRs merged overnight: units walking, and the board columns. The package approval waits on you.', media: [], source: fixture });
  t.post({ id: 'fx-msg-3', at: at(40), channel: 'team', from: { kind: 'worker', workerId: 'fx-builder', name: 'Builder 2' }, to: { kind: 'worker', workerId: 'fx-designer', name: 'Designer' }, text: 'Is the unit art final, or should I wait?', media: [], source: fixture });
  t.post({ id: 'fx-msg-4', at: at(38), channel: 'team', from: { kind: 'worker', workerId: 'fx-designer', name: 'Designer' }, to: { kind: 'worker', workerId: 'fx-builder', name: 'Builder 2' }, text: 'Final for this stage; it is in review now.', media: ['fx-media-3'], source: fixture });
  t.post({ id: 'fx-msg-5', at: at(20), channel: 'team', from: { kind: 'worker', workerId: 'fx-reviewer', name: 'Reviewer H' }, to: { kind: 'worker', workerId: 'fx-builder', name: 'Builder 2' }, text: 'Two findings on the scene PR: a missing null check, and a test name.', media: [], source: fixture });

  // References only: no file is served in Stage 3.
  t.addMedia({ id: 'fx-media-1', kind: 'image', title: 'Citadel before the lighting pass', taskId: 'fx-t2', workerId: 'fx-builder', messageId: null, role: 'before', url: null, at: at(90), source: fixture });
  t.addMedia({ id: 'fx-media-2', kind: 'image', title: 'Citadel after the lighting pass', taskId: 'fx-t2', workerId: 'fx-builder', messageId: null, role: 'after', url: null, at: at(10), source: fixture });
  t.addMedia({ id: 'fx-media-3', kind: 'video', title: 'Unit art turnaround (8 s)', taskId: 'fx-t5', workerId: 'fx-designer', messageId: 'fx-msg-4', role: 'evidence', url: null, at: at(38), source: fixture });

  // Reviewer H was paused mid-turn: it pauses when this turn ends.
  t.requestPause('fx-reviewer');

  // Stand-ups at the Icathos war table, as the office's meeting room would report them: one that
  // finished this morning, and one running now (the Chief at the head, two units seated).
  t.putStandUp({
    id: 'fx-su-1', district: 'icathos', title: 'Review panel: the scene skeleton', kind: 'review', status: 'done',
    seats: [
      { workerId: 'fx-reviewer', name: 'Reviewer H', part: 'Lead reviewer' },
      { workerId: 'fx-designer', name: 'Designer', part: 'Visual' },
    ],
    round: 1, rounds: 1, startedAt: at(150), endedAt: at(120), source: fixture,
  });
  t.putStandUp({
    id: 'fx-su-2', district: 'icathos', title: 'Morning stand-up: Stage 3 plan', kind: 'lead', status: 'running',
    seats: [
      { workerId: 'fx-chief', name: 'Claude Chief', part: 'Lead' },
      { workerId: 'fx-builder', name: 'Builder 2', part: 'Builder' },
      { workerId: 'fx-designer', name: 'Designer', part: 'Designer' },
    ],
    round: 1, rounds: 2, startedAt: at(6), endedAt: null, source: fixture,
  });
  return t;
}
