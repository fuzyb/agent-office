// The Stage 3 track stream as the scene reads it (talk beams between units, and pause requests), and its fixture.
//
// The track contract is the Backend desk's (fuzyb/agent-office#40, not merged yet): until it is, the scene reads the
// TEMPORARY mirror (track/mirror.ts) and a TEMPORARY fixture timeline here, which SENDS events the way the
// contract's fake track backend will; the scene never infers one. When the contract lands, `createFixtureTrack`
// becomes the contract's TrackStore over its fake track backend, with the same interface.
//
// With no track stream (the Stage 2 v1 feed, or a live office that has none yet) there is no track source at all:
// no beams, and no paused look (Stage 2's rule stands until a stream that carries Pause is present).
import type { MirrorTrackEvent, MirrorTrackMessage, MirrorTrackSnapshot } from './mirror.js';

export interface TrackSource {
  /** The latest track state (read-only). */
  readonly state: MirrorTrackSnapshot;
  /** Hear each track event as it arrives, with the state after it; returns a function that stops hearing them. */
  subscribe(fn: (state: MirrorTrackSnapshot, event: MirrorTrackEvent) => void): () => void;
  /** Move on to `ms` after start (the scene's clock): deliver the events that are due. */
  tick(ms: number): void;
  dispose(): void;
}

const FIXTURE_START = Date.parse('2026-12-01T14:00:00.000Z');
const iso = (ms: number) => new Date(FIXTURE_START + ms).toISOString();

function team(id: string, ms: number, from: [string, string], to: [string, string], text: string): MirrorTrackMessage {
  return {
    id,
    at: iso(ms),
    channel: 'team',
    from: { kind: 'worker', workerId: from[0], name: from[1] },
    to: { kind: 'worker', workerId: to[0], name: to[1] },
    text,
  };
}

/** The fixture timeline's events (TEMPORARY, until the contract's fake track backend serves them), by ms after start. */
export const TRACK_TIMELINE: readonly { at: number; event: MirrorTrackEvent }[] = [
  { at: 9_000, event: { type: 'message.posted', message: team('fx-m1', 9_000, ['fx-reviewer', 'Reviewer H'], ['fx-builder', 'Builder 2'], 'Two findings on the lighting PR') } },
  { at: 11_000, event: { type: 'pause.requested', workerId: 'fx-reviewer-k' } },
  { at: 15_500, event: { type: 'message.posted', message: team('fx-m2', 15_500, ['fx-builder', 'Builder 2'], ['fx-reviewer', 'Reviewer H'], 'Fixed both: please look again') } },
  { at: 17_000, event: { type: 'message.posted', message: team('fx-m3', 17_000, ['fx-codex-chief', 'Codex Chief'], ['fx-chief', 'Claude Chief'], 'Packages list posted for Sky') } },
  // the pause takes effect when Reviewer K's turn ends: the v1 feed reports it paused (feed/source.ts) and the request clears
  { at: 18_000, event: { type: 'pause.cleared', workerId: 'fx-reviewer-k' } },
];

/** The track state after one event (the contract's applyTrackEvent, for the fields the scene reads). */
export function applyMirrorEvent(s: MirrorTrackSnapshot, e: MirrorTrackEvent, at: string): MirrorTrackSnapshot {
  if (e.type === 'message.posted') {
    const others = s.messages.filter((m) => m.id !== e.message.id);
    return { ...s, seq: s.seq + 1, messages: [...others, e.message] };
  }
  if (e.type === 'pause.requested') {
    if (s.pausing.some((p) => p.workerId === e.workerId)) return { ...s, seq: s.seq + 1 };
    return { ...s, seq: s.seq + 1, pausing: [...s.pausing, { workerId: e.workerId, requestedAt: at }].sort((a, b) => a.workerId.localeCompare(b.workerId)) };
  }
  return { ...s, seq: s.seq + 1, pausing: s.pausing.filter((p) => p.workerId !== e.workerId) };
}

/** TEMPORARY: the fixture track, sending TRACK_TIMELINE's events as the scene's clock reaches them. */
export function createFixtureTrack(timeline: readonly { at: number; event: MirrorTrackEvent }[] = TRACK_TIMELINE): TrackSource {
  let state: MirrorTrackSnapshot = { epoch: 'fixture-track', seq: 0, feeds: { team: true, replies: true }, messages: [], pausing: [] };
  const listeners = new Set<(s: MirrorTrackSnapshot, e: MirrorTrackEvent) => void>();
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
        state = applyMirrorEvent(state, event, iso(at));
        for (const fn of [...listeners]) fn(state, event);
      }
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
