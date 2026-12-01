// The client-side store the Scene and the board read from. Transport-neutral: feed it every
// ServerMessage, and send whatever it asks you to send.
//
// Guarantees:
// - State only ever comes from a snapshot plus contiguous events of the same epoch.
// - A duplicate or old event is ignored; a gap or an epoch change triggers a resync (a `hello`
//   with the last good position), and nothing after the gap is applied until a snapshot or the
//   missing events arrive.
// - Until the first snapshot, `state` is null: the renderer shows "connecting", not empty rooms.

import { applyEvent, type EventEnvelope } from './events.js';
import type { Snapshot } from './model.js';
import { hello, type ClientMessage, type ServerMessage } from './protocol.js';

export type SyncStatus = 'connecting' | 'live' | 'resyncing';

export interface ClientStoreOptions {
  /** Called whenever the store needs a message sent to the server. */
  send: (msg: ClientMessage) => void;
  /** Called after every change to `state` or `status`. */
  onChange?: (state: Snapshot | null, status: SyncStatus) => void;
}

export class ClientStore {
  state: Snapshot | null = null;
  status: SyncStatus = 'connecting';
  /** Count of resyncs requested, for diagnostics and tests. */
  resyncs = 0;

  constructor(private readonly opts: ClientStoreOptions) {}

  /** Call on every (re)connect. Resumes from the last good position when there is one. */
  connect(): void {
    this.status = this.state ? 'resyncing' : 'connecting';
    this.opts.send(hello(this.state ? { epoch: this.state.epoch, seq: this.state.seq } : null));
    this.changed();
  }

  receive(msg: ServerMessage): void {
    switch (msg.type) {
      case 'snapshot':
        this.state = msg.snapshot;
        this.status = 'live';
        this.changed();
        return;
      case 'events':
        this.applyAll(msg.events);
        return;
      default:
        return; // command results and errors are the caller's to handle
    }
  }

  private applyAll(events: EventEnvelope[]): void {
    if (!this.state) return; // no base yet; the snapshot that follows our hello will cover these
    let next = this.state;
    let gap = false;
    for (const env of events) {
      if (env.epoch !== next.epoch) { gap = true; break; }
      if (env.seq <= next.seq) continue; // duplicate after a replay
      if (env.seq !== next.seq + 1) { gap = true; break; }
      next = applyEvent(next, env);
    }
    const advanced = next !== this.state;
    this.state = next;
    if (gap) {
      this.status = 'resyncing';
      this.resyncs++;
      this.opts.send(hello({ epoch: next.epoch, seq: next.seq }));
      this.changed();
    } else if (advanced || this.status === 'resyncing') {
      // A contiguous batch (even an empty replay) means we are caught up again.
      this.status = 'live';
      this.changed();
    }
  }

  private changed(): void {
    this.opts.onChange?.(this.state, this.status);
  }
}
