// LIVE track adapter: the Stage 3 track stream built from Agent Office's read-only observer feed
// (GET /api/observer), the same frames the v1 LiveAdapter reads. Nothing here animates, guesses or
// schedules anything; every record is one the office reported.
//
// What it carries (and says so in `feeds`):
// - districts: the office's floors (name and repository);
// - stand-ups: each floor's meeting room (fuzyb/agent-office#60). The office keeps one meeting per
//   room, the one running or the last one until the room is cleared or the next is called, so a
//   district has at most one stand-up here. A record that is not a true one (no seats, a finished
//   meeting with no end time) is left out, never repaired;
// - pausing: a worker the owner paused (workers/pause.ts) while it was mid-turn, starting or waiting
//   on its terminal. A pause holds NEW turns only, so it takes effect when the worker comes to rest;
//   the v1 stream then shows it as `paused` and it leaves this list.
// Milestones, chat, the team channel, media, shipped and progress are not in this stream yet
// (`false`): the UI says so rather than reading an empty list as "none".
//
// Read-only: `talk.send` answers `not-available` (talk goes to the office's own route). One track
// epoch per adapter: a fresh observer snapshot is reconciled into events, so the track seq stays
// contiguous and connected clients simply receive the differences.

import type { Iso, WorkerId } from '../api/model.js';
import { own } from '../api/own.js';
import {
  applyTrackEvent, emptyTrack, standUpProblem,
  type District, type ReadonlyTrackEnvelope, type ReadonlyTrackSnapshot, type StandUp, type TrackEvent, type TrackFeeds,
} from '../api/track.js';
import type { TrackCommand, TrackCommandResult } from '../api/track-protocol.js';
import { LIVE_ORIGIN } from './live-adapter.js';
import { ObserverCursor, type IngestResult, type ObsEvent, type ObsFloor, type ObsMeeting, type ObsSnapshot, type ObsWorker } from './observer-wire.js';
import type { TrackAdapter } from './track-adapter.js';

export const LIVE_TRACK_FEEDS: TrackFeeds = Object.freeze({
  districts: true, milestones: false, chat: false, team: false, replies: false, media: false, shipped: false, progress: false, standups: true,
});

export interface LiveTrackOptions {
  /** This adapter's track epoch (one server lifetime). */
  epoch: string;
  now: () => number;
  logLimit?: number;
}

const iso = (ms: number): Iso => new Date(ms).toISOString();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The stand-up id of a floor's meeting. */
export function standUpId(floor: string, meetingId: string): string {
  return `meeting-${floor}-${meetingId}`;
}

/** A meeting as a stand-up, or null when it is not a true record (it is then left out, not repaired). */
export function standUpFromMeeting(m: ObsMeeting): StandUp | null {
  const counted = m.rounds >= 1 && m.round >= 1 && m.round <= m.rounds;
  const s: StandUp = {
    id: standUpId(m.floor, m.id),
    district: m.floor,
    title: m.title,
    kind: m.pattern,
    status: m.status,
    seats: m.seats.map((x) => ({ workerId: x.workerId, name: x.name, part: x.part })),
    round: counted ? m.round : null,
    rounds: counted ? m.rounds : null,
    startedAt: iso(m.startedAt),
    endedAt: m.status === 'running' || m.finishedAt === null ? null : iso(m.finishedAt),
    source: 'office',
  };
  return standUpProblem(s) ? null : s;
}

/** Whether a worker's pause is still to take effect: held, and not at rest yet. */
export function pausePending(w: ObsWorker): boolean {
  if (w.paused !== true || !(w.provider === 'claude' || w.provider === 'codex')) return false;
  return w.status === 'working' || w.status === 'needs_input' || w.status === 'starting';
}

export class LiveTrackAdapter implements TrackAdapter {
  private snap: ReadonlyTrackSnapshot;
  private log: ReadonlyTrackEnvelope[] = [];
  private readonly listeners = new Set<(env: ReadonlyTrackEnvelope) => void>();
  private readonly cursor = new ObserverCursor();
  /** Each floor's meeting room → the stand-up shown for it. */
  private readonly rooms = new Map<string, string>();
  private readonly logLimit: number;

  constructor(private readonly opts: LiveTrackOptions) {
    this.logLimit = opts.logLimit ?? 500;
    this.snap = emptyTrack(opts.epoch, iso(opts.now()), LIVE_ORIGIN, LIVE_TRACK_FEEDS);
  }

  // ── TrackAdapter ───────────────────────────────────────────────────────────

  trackSnapshot(): ReadonlyTrackSnapshot {
    return this.snap;
  }

  trackEventsSince(epoch: string, seq: number): readonly ReadonlyTrackEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq || seq < 0) return null;
    if (seq === this.snap.seq) return Object.freeze([]);
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null;
    return Object.freeze(this.log.filter((e) => e.seq > seq));
  }

  subscribeTrack(listener: (env: ReadonlyTrackEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Read-only: nothing is sent to the office from here. */
  async trackCommand(_c: TrackCommand): Promise<TrackCommandResult> {
    return { ok: false, code: 'not-available', message: "Talk goes to the office's own route (POST /api/icathos/command); this read-only feed only shows the result." };
  }

  // ── The observer feed ──────────────────────────────────────────────────────

  /** What to send as `?resume=` when reconnecting to the observer; null means "send a snapshot". */
  observerResume(): string | null {
    return this.cursor.resume();
  }

  /** One SSE frame from the observer: `event` is the SSE event name, `data` the parsed JSON. */
  ingest(event: string, data: unknown): IngestResult {
    return this.cursor.ingest(event, data, { rebuild: (s) => this.rebuild(s), apply: (e) => this.apply(e) });
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** A fresh observer snapshot, reconciled: whatever it no longer has is removed, the rest upserted. */
  private rebuild(s: ObsSnapshot): void {
    const floors = new Set(s.floors.map((f) => f.id));
    for (const d of this.snap.districts) if (!floors.has(d.id)) this.emit({ type: 'district.removed', districtId: d.id });
    for (const f of s.floors) this.putDistrict(f);
    const rooms = new Set(s.meetings.map((m) => m.floor));
    for (const floor of [...this.rooms.keys()]) if (!rooms.has(floor)) this.putMeeting(floor, null);
    for (const m of s.meetings) this.putMeeting(m.floor, m);
    const pending = new Set(s.workers.filter(pausePending).map((w) => w.id));
    for (const p of this.snap.pausing) if (!pending.has(p.workerId)) this.emit({ type: 'pause.cleared', workerId: p.workerId });
    for (const id of [...pending].sort()) this.putPause(id, true);
  }

  private apply(e: ObsEvent): void {
    if (e.t === 'floor') this.putDistrict(e.floor);
    else if (e.t === 'floor.gone') {
      this.putMeeting(e.id, null);
      if (this.snap.districts.some((d) => d.id === e.id)) this.emit({ type: 'district.removed', districtId: e.id });
    } else if (e.t === 'meeting') this.putMeeting(e.floor, e.meeting);
    else if (e.t === 'worker') this.putPause(e.worker.id, pausePending(e.worker));
    else if (e.t === 'worker.gone') this.putPause(e.id, false);
    // tasks, pulls and limits are v1 facts (live-adapter.ts).
  }

  private putDistrict(f: ObsFloor): void {
    const next: District = { id: f.id, name: f.name, repo: f.repo, source: 'office' };
    if (same(this.snap.districts.find((d) => d.id === f.id), next)) return;
    this.emit({ type: 'district.upserted', district: next });
  }

  /** A floor's meeting room now: its stand-up replaced, updated or removed. */
  private putMeeting(floor: string, m: ObsMeeting | null): void {
    const next = m ? standUpFromMeeting(m) : null;
    const shown = this.rooms.get(floor);
    if (shown !== undefined && shown !== next?.id) {
      this.rooms.delete(floor);
      if (this.snap.standUps.some((s) => s.id === shown)) this.emit({ type: 'standup.removed', standUpId: shown });
    }
    if (!next) return;
    this.rooms.set(floor, next.id);
    if (same(this.snap.standUps.find((s) => s.id === next.id), next)) return;
    this.emit({ type: 'standup.upserted', standUp: next });
  }

  private putPause(workerId: WorkerId, pending: boolean): void {
    const listed = this.snap.pausing.some((p) => p.workerId === workerId);
    if (pending && !listed) this.emit({ type: 'pause.requested', workerId });
    else if (!pending && listed) this.emit({ type: 'pause.cleared', workerId });
  }

  private emit(event: TrackEvent): number {
    const env = own({ epoch: this.snap.epoch, seq: this.snap.seq + 1, at: iso(this.opts.now()), event });
    this.snap = applyTrackEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(env);
    return env.seq;
  }
}
