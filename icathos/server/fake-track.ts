// FAKE track backend: in-memory and deterministic, with no processes, files, network or model
// calls. Everything it serves is labelled `origin.kind: 'fixture'` unless a test says otherwise,
// and none of it is evidence that Stage 3 works against a live office.
//
// `talk.send` follows the same delivery rules as the proposed office route (`talkRefusal` in
// api/track.ts): only `idle` or `done` units get the message; everyone else is refused with a
// reason. A message is posted to the stream only when something was delivered. Nothing is typed
// anywhere: delivery here is just the posted message.
//
// Drivers (`putDistrict`, `post`, `addMedia`, `recordShipped`, ...) stand in for what the office
// feed will provide.

import type { ReadonlySnapshot } from '../api/events.js';
import type { DataOrigin, DistrictId, Iso, WorkerId } from '../api/model.js';
import { own, type DeepReadonly } from '../api/own.js';
import {
  applyTrackEvent, emptyTrack, talkRefusal,
  type District, type MediaRef, type Milestone, type ReadonlyTrackEnvelope, type ReadonlyTrackSnapshot,
  type ShippedItem, type StandUp, type TrackEvent, type TrackFeeds, type TrackMessage,
} from '../api/track.js';
import type { TalkRefusal, TrackCommand, TrackCommandResult } from '../api/track-protocol.js';
import { FIXTURE_ORIGIN } from './fake-adapter.js';
import type { TrackAdapter } from './track-adapter.js';

export const ALL_FEEDS: TrackFeeds = Object.freeze({
  districts: true, milestones: true, chat: true, team: true, replies: true, media: true, shipped: true, progress: true, standups: true,
});

export interface FakeTrackOptions {
  epoch: string;
  now: () => number;
  /** The v1 state the talk rules read (worker states, districts). */
  core: () => ReadonlySnapshot;
  origin?: DataOrigin;
  feeds?: TrackFeeds;
  logLimit?: number;
}

export class FakeTrackBackend implements TrackAdapter {
  private snap: ReadonlyTrackSnapshot;
  private log: ReadonlyTrackEnvelope[] = [];
  private readonly listeners = new Set<(env: ReadonlyTrackEnvelope) => void>();
  private readonly logLimit: number;
  private nextMessage = 1;

  constructor(private readonly opts: FakeTrackOptions) {
    this.logLimit = opts.logLimit ?? 500;
    this.snap = emptyTrack(opts.epoch, this.iso(), opts.origin ?? FIXTURE_ORIGIN, opts.feeds ?? ALL_FEEDS);
  }

  // ── TrackAdapter ───────────────────────────────────────────────────────────

  trackSnapshot(): ReadonlyTrackSnapshot {
    return this.snap;
  }

  trackEventsSince(epoch: string, seq: number): readonly ReadonlyTrackEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq) return null;
    if (seq === this.snap.seq) return Object.freeze([]);
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null;
    return Object.freeze(this.log.filter((e) => e.seq > seq));
  }

  subscribeTrack(listener: (env: ReadonlyTrackEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async trackCommand(c: TrackCommand): Promise<TrackCommandResult> {
    return this.talk(c);
  }

  /** The synchronous core of `trackCommand`, for tests and in-process previews. */
  talk(c: TrackCommand): TrackCommandResult {
    const core = this.opts.core();
    const t = c.target;
    let recipients: DeepReadonly<ReadonlySnapshot['workers'][number]>[];
    if (t.kind === 'worker') {
      const w = core.workers.find((x) => x.id === t.workerId);
      if (!w) return { ok: false, code: 'unknown-worker', message: `No worker ${t.workerId}.` };
      recipients = [w];
    } else {
      const d = this.snap.districts.find((x) => x.id === t.districtId);
      if (!d) return { ok: false, code: 'unknown-district', message: `No district ${t.districtId}.` };
      recipients = core.workers.filter((w) => w.district === d.id);
      if (recipients.length === 0) return { ok: false, code: 'not-available', message: `No units are in ${d.name} right now.` };
    }
    const delivered: WorkerId[] = [];
    const refused: TalkRefusal[] = [];
    for (const w of recipients) {
      const no = talkRefusal(w);
      if (no) refused.push({ workerId: w.id, ...no });
      else delivered.push(w.id);
    }
    if (delivered.length === 0) return { ok: true, seq: this.snap.seq, delivered, refused };
    const to: TrackMessage['to'] = t.kind === 'worker'
      ? { kind: 'worker', workerId: recipients[0].id, name: recipients[0].name }
      : { kind: 'district', districtId: t.districtId };
    const seq = this.post({ channel: 'chat', from: { kind: 'owner' }, to, text: c.text, media: [], source: 'command' });
    return { ok: true, seq, delivered, refused };
  }

  // ── Drivers ────────────────────────────────────────────────────────────────

  putDistrict(d: DeepReadonly<District>): number {
    return this.emit({ type: 'district.upserted', district: d as District });
  }

  removeDistrict(id: DistrictId): number {
    return this.emit({ type: 'district.removed', districtId: id });
  }

  putMilestone(m: DeepReadonly<Milestone>): number {
    return this.emit({ type: 'milestone.upserted', milestone: m as Milestone });
  }

  removeMilestone(id: string): number {
    return this.emit({ type: 'milestone.removed', milestoneId: id });
  }

  /** Post a message; it gets the next id and the current time unless given. */
  post(m: DeepReadonly<Omit<TrackMessage, 'id' | 'at'> & { id?: string; at?: Iso }>): number {
    const message = { ...m, id: m.id ?? `${this.snap.epoch}-m${this.nextMessage++}`, at: m.at ?? this.iso() } as TrackMessage;
    return this.emit({ type: 'message.posted', message });
  }

  addMedia(m: DeepReadonly<MediaRef>): number {
    return this.emit({ type: 'media.added', media: m as MediaRef });
  }

  removeMedia(id: string): number {
    return this.emit({ type: 'media.removed', mediaId: id });
  }

  recordShipped(item: DeepReadonly<ShippedItem>): number {
    return this.emit({ type: 'shipped.recorded', item: item as ShippedItem });
  }

  requestPause(workerId: WorkerId): number {
    return this.emit({ type: 'pause.requested', workerId });
  }

  clearPause(workerId: WorkerId): number {
    return this.emit({ type: 'pause.cleared', workerId });
  }

  /** A stand-up as a source reports it (begun, changed or ended). Refused when it isn't a true record. */
  putStandUp(s: DeepReadonly<StandUp>): number {
    return this.emit({ type: 'standup.upserted', standUp: s as StandUp });
  }

  removeStandUp(id: string): number {
    return this.emit({ type: 'standup.removed', standUpId: id });
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private emit(event: TrackEvent): number {
    const env = own({ epoch: this.snap.epoch, seq: this.snap.seq + 1, at: this.iso(), event });
    this.snap = applyTrackEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(env);
    return env.seq;
  }

  private iso(): string {
    return new Date(this.opts.now()).toISOString();
  }
}
