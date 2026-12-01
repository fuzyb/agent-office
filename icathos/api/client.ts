// The client-side store the Scene, panels and board read from. Transport-neutral: feed it
// every ServerMessage, and send whatever it asks you to send.
//
// Guarantees:
// - State only ever comes from a snapshot plus contiguous events of the same epoch.
// - `state` is a detached, deep-frozen object: a consumer cannot change it (mutation throws in
//   strict-mode code), and nothing the store was handed can change it later.
// - A duplicate or old event is ignored. A gap or an epoch change starts a resync: a `hello`
//   with a fresh id and the last good position.
// - While a hello is outstanding, the store remembers the highest stream position it SEES in
//   pushes that its state has not reached. It becomes `live` only when the answer to that hello
//   (`resumed` or `snapshot` echoing its id) has been applied AND the resulting state covers that
//   position. An answer computed before a later gap therefore cannot end the resync: the store
//   asks again. The position is forgotten as soon as the state reaches it, and when a new hello
//   is sent (its answer covers everything seen before it), so a stale position can never block a
//   reconnect, for example to a restarted office.
// - An answer never replaces newer state already applied (a `snapshot` older than the current
//   state of the same epoch is not applied).
// - No request storm: at most one hello is outstanding; an answer that does not cover what was
//   seen triggers at most one follow-up hello, up to `maxFollowUps` in a row. After that the
//   store stays `resyncing` and asks again only on new evidence (a later gapped push) or
//   `connect()`.
// - Until the first snapshot, `state` is null: the renderer shows "connecting", not empty rooms.
// - A reply that never comes (dropped connection) leaves the store `resyncing`/`connecting`;
//   the transport calls `connect()` again when it reconnects.

import { applyEvent, type ReadonlyEnvelope, type ReadonlySnapshot } from './events.js';
import { own } from './own.js';
import { hello, type ClientMessage, type ServerMessage } from './protocol.js';

export type SyncStatus = 'connecting' | 'live' | 'resyncing';

export interface ClientStoreOptions {
  /** Called whenever the store needs a message sent to the server. */
  send: (msg: ClientMessage) => void;
  /** Called after every change to `state` or `status`. */
  onChange?: (state: ReadonlySnapshot | null, status: SyncStatus) => void;
  /** Follow-up hellos allowed in a row when answers do not cover what was seen (default 3). */
  maxFollowUps?: number;
}

interface Position { epoch: string; seq: number }

export class ClientStore {
  private _state: ReadonlySnapshot | null = null;
  private _status: SyncStatus = 'connecting';
  private _resyncs = 0;
  private _requests = 0;
  /** Id of the hello whose answer we are waiting for; null when none is outstanding. */
  private pending: string | null = null;
  private nextId = 1;
  /** Highest position seen in pushes that the state must reach before the store is live. */
  private seen: Position | null = null;
  private followUps = 0;
  private readonly maxFollowUps: number;

  constructor(private readonly opts: ClientStoreOptions) {
    this.maxFollowUps = opts.maxFollowUps ?? 3;
  }

  get state(): ReadonlySnapshot | null { return this._state; }
  get status(): SyncStatus { return this._status; }
  /** Count of gap-triggered resyncs, for diagnostics and tests. */
  get resyncs(): number { return this._resyncs; }
  /** Count of hellos sent, for diagnostics and tests. */
  get requests(): number { return this._requests; }

  /** Call on every (re)connect. Resumes from the last good position when there is one. */
  connect(): void {
    this.followUps = 0;
    this.request(this._state ? 'resyncing' : 'connecting');
  }

  receive(msg: ServerMessage): void {
    switch (msg.type) {
      case 'snapshot': {
        if (msg.id !== this.pending) return; // an answer to an older hello: superseded
        this.pending = null;
        const s = this._state;
        // Never replace newer state of the same epoch with an older snapshot.
        if (!s || msg.snapshot.epoch !== s.epoch || msg.snapshot.seq >= s.seq) {
          this._state = own(msg.snapshot);
          this.changed();
        }
        this.finish();
        return;
      }
      case 'resumed': {
        if (msg.id !== this.pending || !this._state) return;
        this.pending = null;
        // An unusable answer (another epoch, or not contiguous) never counts as covering.
        const usable = msg.epoch === this._state.epoch && this.applyAll(msg.events, false);
        this.finish(usable);
        return;
      }
      case 'events':
        for (const env of msg.events) this.see(env);
        if (!this._state) return; // no base yet; the answer to our hello will cover these
        this.applyAll(msg.events, true);
        return;
      default:
        return; // command results and errors are the caller's to handle
    }
  }

  /** Remember a pushed position the state has not reached yet. */
  private see(env: ReadonlyEnvelope): void {
    const s = this._state;
    if (s && env.epoch === s.epoch && env.seq <= s.seq) return; // already applied
    if (!this.seen || this.seen.epoch !== env.epoch) this.seen = { epoch: env.epoch, seq: env.seq };
    else if (env.seq > this.seen.seq) this.seen = { epoch: env.epoch, seq: env.seq };
  }

  private covered(): boolean {
    const s = this._state;
    if (!s) return false;
    return !this.seen || (this.seen.epoch === s.epoch && s.seq >= this.seen.seq);
  }

  /**
   * Apply contiguous events. For pushes, a gap or a foreign epoch starts a resync (unless one is
   * already outstanding). Returns false on a gap.
   */
  private applyAll(events: readonly ReadonlyEnvelope[], push: boolean): boolean {
    let next = this._state!;
    let ok = true;
    for (const env of events) {
      if (env.epoch !== next.epoch) { ok = false; break; }
      if (env.seq <= next.seq) continue; // duplicate after a replay
      if (env.seq !== next.seq + 1) { ok = false; break; }
      next = applyEvent(next, env);
    }
    const advanced = next !== this._state;
    this._state = next;
    // A position the state has now reached no longer holds anything back.
    if (this.seen && this.covered()) this.seen = null;
    if (advanced) this.changed();
    if (!ok && push && this.pending === null) {
      // A new gap is new evidence: it starts a fresh, bounded resync.
      this._resyncs++;
      this.followUps = 0;
      this.request('resyncing');
    }
    return ok;
  }

  /** An answer to our hello has been applied: live if it covers what was seen, else ask again. */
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
      return; // wait for new evidence or connect()
    }
    this.followUps++;
    this.request(this._state ? 'resyncing' : 'connecting');
  }

  private request(status: SyncStatus): void {
    // Everything seen so far is covered by this hello's answer: the server emitted those positions
    // before it receives the hello, or it has restarted since and they are obsolete. Only
    // positions seen while this hello is outstanding can hold the resync back.
    this.seen = null;
    this.pending = `h${this.nextId++}`;
    this._requests++;
    this._status = status;
    const s = this._state;
    this.opts.send(hello(this.pending, s ? { epoch: s.epoch, seq: s.seq } : null));
    this.changed();
  }

  private changed(): void {
    this.opts.onChange?.(this._state, this._status);
  }
}
