// The client-side store the Scene, panels and board read from. Transport-neutral: feed it
// every ServerMessage, and send whatever it asks you to send.
//
// Guarantees:
// - State only ever comes from a snapshot plus contiguous events of the same epoch.
// - `state` is a detached, deep-frozen object: a consumer cannot change it (mutation throws in
//   strict-mode code), and nothing the store was handed can change it later.
// - A duplicate or old event is ignored. A gap or an epoch change starts a resync: a `hello`
//   with a fresh id and the last good position. Status stays `resyncing` until the reply to
//   THAT hello (`resumed` or `snapshot` echoing its id) has been applied. Ordinary pushes,
//   duplicates and answers to older hellos never end a resync.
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
}

export class ClientStore {
  private _state: ReadonlySnapshot | null = null;
  private _status: SyncStatus = 'connecting';
  private _resyncs = 0;
  /** Id of the hello whose answer we are waiting for; null when live. */
  private pending: string | null = null;
  private nextId = 1;

  constructor(private readonly opts: ClientStoreOptions) {}

  get state(): ReadonlySnapshot | null { return this._state; }
  get status(): SyncStatus { return this._status; }
  /** Count of gap-triggered resyncs, for diagnostics and tests. */
  get resyncs(): number { return this._resyncs; }

  /** Call on every (re)connect. Resumes from the last good position when there is one. */
  connect(): void {
    this.request(this._state ? 'resyncing' : 'connecting');
  }

  receive(msg: ServerMessage): void {
    switch (msg.type) {
      case 'snapshot':
        if (msg.id !== this.pending) return; // an answer to an older hello: superseded
        this._state = own(msg.snapshot);
        this.settle();
        return;
      case 'resumed':
        if (msg.id !== this.pending || !this._state) return;
        // The answer itself is unusable (another epoch, or not contiguous): ask again.
        if (msg.epoch !== this._state.epoch || !this.applyAll(msg.events)) { this.pending = null; this.gap(); return; }
        this.settle();
        return;
      case 'events':
        if (!this._state) return; // no base yet; the answer to our hello will cover these
        this.applyAll(msg.events);
        return;
      default:
        return; // command results and errors are the caller's to handle
    }
  }

  /** Apply contiguous events; on a gap or a foreign epoch, start a resync. Returns false on a gap. */
  private applyAll(events: readonly ReadonlyEnvelope[]): boolean {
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
    if (!ok) this.gap();
    else if (advanced) this.changed();
    return ok;
  }

  private gap(): void {
    // One resync at a time: while a hello is outstanding its answer will cover this gap too.
    if (this.pending !== null) return;
    this._resyncs++;
    this.request('resyncing');
  }

  private request(status: SyncStatus): void {
    this.pending = `h${this.nextId++}`;
    this._status = status;
    const s = this._state;
    this.opts.send(hello(this.pending, s ? { epoch: s.epoch, seq: s.seq } : null));
    this.changed();
  }

  private settle(): void {
    this.pending = null;
    this._status = 'live';
    this.changed();
  }

  private changed(): void {
    this.opts.onChange?.(this._state, this._status);
  }
}
