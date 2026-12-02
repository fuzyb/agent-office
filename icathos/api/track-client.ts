// The client-side store for the track stream, beside the v1 `ClientStore`. Feed it every server
// message (it ignores everything that is not a track message, as `ClientStore` ignores track
// messages), and send whatever it asks you to send.
//
// It keeps exactly the guarantees of `ClientStore` (see client.ts), with the track messages:
// state only from a snapshot plus contiguous events of one epoch; detached, deep-frozen state;
// duplicates ignored; a gap or a new epoch starts a resync; `live` only when the answer to the
// outstanding `track-hello` has been applied AND covers the highest position seen in pushes;
// an older snapshot never replaces newer state; one hello at a time and at most `maxFollowUps`
// follow-ups in a row.
//
// The logic mirrors client.ts line for line rather than sharing it, so that v1's store (already
// reviewed and relied on) is not touched by Stage 3. tests/backend/track-store.test.ts runs the
// same scenarios against both.

import { own } from './own.js';
import { applyTrackEvent, type ReadonlyTrackEnvelope, type ReadonlyTrackSnapshot } from './track.js';
import { trackHello, type TrackClientMessage } from './track-protocol.js';
import type { SyncStatus } from './client.js';

export interface TrackStoreOptions {
  send: (msg: TrackClientMessage) => void;
  onChange?: (state: ReadonlyTrackSnapshot | null, status: SyncStatus) => void;
  maxFollowUps?: number;
}

interface Position { epoch: string; seq: number }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class TrackStore {
  private _state: ReadonlyTrackSnapshot | null = null;
  private _status: SyncStatus = 'connecting';
  private _resyncs = 0;
  private _requests = 0;
  private pending: string | null = null;
  private nextId = 1;
  private seen: Position | null = null;
  private followUps = 0;
  private readonly maxFollowUps: number;

  constructor(private readonly opts: TrackStoreOptions) {
    this.maxFollowUps = opts.maxFollowUps ?? 3;
  }

  get state(): ReadonlyTrackSnapshot | null { return this._state; }
  get status(): SyncStatus { return this._status; }
  get resyncs(): number { return this._resyncs; }
  get requests(): number { return this._requests; }

  connect(): void {
    this.followUps = 0;
    this.request(this._state ? 'resyncing' : 'connecting');
  }

  /** Accepts any server message; only track messages are acted on. */
  receive(msg: unknown): void {
    if (!isObj(msg)) return;
    switch (msg.type) {
      case 'track-snapshot': {
        const m = msg as { id: string; snapshot: ReadonlyTrackSnapshot };
        if (m.id !== this.pending) return;
        this.pending = null;
        const s = this._state;
        if (!s || m.snapshot.epoch !== s.epoch || m.snapshot.seq >= s.seq) {
          this._state = own(m.snapshot);
          this.changed();
        }
        this.finish();
        return;
      }
      case 'track-resumed': {
        const m = msg as { id: string; epoch: string; events: readonly ReadonlyTrackEnvelope[] };
        if (m.id !== this.pending || !this._state) return;
        this.pending = null;
        const usable = m.epoch === this._state.epoch && this.applyAll(m.events, false);
        this.finish(usable);
        return;
      }
      case 'track-events': {
        const m = msg as { events: readonly ReadonlyTrackEnvelope[] };
        for (const env of m.events) this.see(env);
        if (!this._state) return;
        this.applyAll(m.events, true);
        return;
      }
      default:
        return;
    }
  }

  private see(env: ReadonlyTrackEnvelope): void {
    const s = this._state;
    if (s && env.epoch === s.epoch && env.seq <= s.seq) return;
    if (!this.seen || this.seen.epoch !== env.epoch) this.seen = { epoch: env.epoch, seq: env.seq };
    else if (env.seq > this.seen.seq) this.seen = { epoch: env.epoch, seq: env.seq };
  }

  private covered(): boolean {
    const s = this._state;
    if (!s) return false;
    return !this.seen || (this.seen.epoch === s.epoch && s.seq >= this.seen.seq);
  }

  private applyAll(events: readonly ReadonlyTrackEnvelope[], push: boolean): boolean {
    let next = this._state!;
    let ok = true;
    for (const env of events) {
      if (env.epoch !== next.epoch) { ok = false; break; }
      if (env.seq <= next.seq) continue;
      if (env.seq !== next.seq + 1) { ok = false; break; }
      next = applyTrackEvent(next, env);
    }
    const advanced = next !== this._state;
    this._state = next;
    if (this.seen && this.covered()) this.seen = null;
    if (advanced) this.changed();
    if (!ok && push && this.pending === null) {
      this._resyncs++;
      this.followUps = 0;
      this.request('resyncing');
    }
    return ok;
  }

  private finish(usable = true): void {
    if (usable && this.covered()) {
      this.seen = null;
      this.followUps = 0;
      this._status = 'live';
      this.changed();
      return;
    }
    if (this.followUps >= this.maxFollowUps) {
      this._status = this._state ? 'resyncing' : 'connecting';
      this.changed();
      return;
    }
    this.followUps++;
    this.request(this._state ? 'resyncing' : 'connecting');
  }

  private request(status: SyncStatus): void {
    this.seen = null;
    this.pending = `t${this.nextId++}`;
    this._requests++;
    this._status = status;
    const s = this._state;
    this.opts.send(trackHello(this.pending, s ? { epoch: s.epoch, seq: s.seq } : null));
    this.changed();
  }

  private changed(): void {
    this.opts.onChange?.(this._state, this._status);
  }
}
