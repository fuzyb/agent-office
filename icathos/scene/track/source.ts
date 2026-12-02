// The Stage 3 track stream as the scene reads it (talk beams between units, and pause requests), and its fixture.
//
// The types and the fold are the Backend desk's track contract (icathos/api/track.ts): a track snapshot, and
// `applyTrackEvent` for each event envelope. The scene reads only the team channel and `pausing` from it.
// The fixture timeline here is TEMPORARY: it SENDS events the way a track feed does (the scene never infers one),
// until the scene is given the contract's track client over a live track feed.
//
// With no track stream (the Stage 2 v1 feed, or a live office that has none yet) there is no track source at all:
// no beams, and no paused look (Stage 2's rule stands until a stream that carries Pause is present).
import type { DeepReadonly } from '../../api/own.js';
import { applyTrackEvent, emptyTrack, type ReadonlyTrackSnapshot, type TrackEvent, type TrackFeeds, type TrackMessage } from '../../api/track.js';

export interface TrackSource {
  /** The latest track state (read-only). */
  readonly state: ReadonlyTrackSnapshot;
  /** Hear each track event as it arrives, with the state after it; returns a function that stops hearing them. */
  subscribe(fn: (state: ReadonlyTrackSnapshot, event: DeepReadonly<TrackEvent>) => void): () => void;
  /** Move on to `ms` after start (the scene's clock): deliver the events that are due. */
  tick(ms: number): void;
  dispose(): void;
}

const FIXTURE_START = Date.parse('2026-12-01T14:00:00.000Z');
const iso = (ms: number) => new Date(FIXTURE_START + ms).toISOString();

/** What the fixture track provides: the team channel and replies, and nothing else (the rest is "not in the feed"). */
const FIXTURE_FEEDS: TrackFeeds = { districts: false, milestones: false, chat: false, team: true, replies: true, media: false, shipped: false, progress: false };
const FIXTURE_ORIGIN = { kind: 'fixture', label: 'FIXTURE: sample data, not live workers' } as const;

function team(id: string, ms: number, from: [string, string], to: [string, string], text: string): TrackMessage {
  return {
    id,
    at: iso(ms),
    channel: 'team',
    from: { kind: 'worker', workerId: from[0], name: from[1] },
    to: { kind: 'worker', workerId: to[0], name: to[1] },
    text,
    media: [],
    source: 'fixture',
  };
}

/** The fixture timeline's events (TEMPORARY, until a live track feed serves them), by ms after start. */
export const TRACK_TIMELINE: readonly { at: number; event: TrackEvent }[] = [
  { at: 9_000, event: { type: 'message.posted', message: team('fx-m1', 9_000, ['fx-reviewer', 'Reviewer H'], ['fx-builder', 'Builder 2'], 'Two findings on the lighting PR') } },
  { at: 11_000, event: { type: 'pause.requested', workerId: 'fx-reviewer-k' } },
  { at: 15_500, event: { type: 'message.posted', message: team('fx-m2', 15_500, ['fx-builder', 'Builder 2'], ['fx-reviewer', 'Reviewer H'], 'Fixed both: please look again') } },
  { at: 17_000, event: { type: 'message.posted', message: team('fx-m3', 17_000, ['fx-codex-chief', 'Codex Chief'], ['fx-chief', 'Claude Chief'], 'Packages list posted for Sky') } },
  // the pause takes effect when Reviewer K's turn ends: the v1 feed reports it paused (feed/source.ts) and the request clears
  { at: 18_000, event: { type: 'pause.cleared', workerId: 'fx-reviewer-k' } },
];

/** TEMPORARY: the fixture track, sending TRACK_TIMELINE's events as the scene's clock reaches them. */
export function createFixtureTrack(timeline: readonly { at: number; event: TrackEvent }[] = TRACK_TIMELINE): TrackSource {
  const epoch = 'fixture-track';
  let state = emptyTrack(epoch, iso(0), FIXTURE_ORIGIN, FIXTURE_FEEDS);
  const listeners = new Set<(s: ReadonlyTrackSnapshot, e: DeepReadonly<TrackEvent>) => void>();
  let next = 0;
  let disposed = false;
  return {
    get state() {
      return state;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    tick(ms) {
      while (!disposed && next < timeline.length && timeline[next].at <= ms) {
        const { at, event } = timeline[next++];
        state = applyTrackEvent(state, { epoch, seq: state.seq + 1, at: iso(at), event });
        for (const fn of [...listeners]) fn(state, event);
      }
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
