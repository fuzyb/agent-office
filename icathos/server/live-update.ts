// Update & Restart's state, as the app reads it from Agent Office's observer feed (the one-click launcher's L7):
// the `update` snapshot field and `{t:'update'}` event that the office's update service publishes
// (src/server/icathos-update.ts, through src/server/observer.ts). The wire format and its validation are
// observer-wire.ts's (`asUpdate`): exact fields, each bounded; a frame that isn't one is refused whole.
//
// Transport-neutral, like the other live adapters: whoever reads the observer's SSE stream passes each frame to
// `ingest(event, data)` (icathos/scene/feed/live.ts does, beside the v1 and approvals adapters). Its cursor follows
// the same observer seq: a gap answers 'resync', and the stream reconnects for a fresh snapshot.
//
// `state()` is null when this office has no update service (it wasn't started by the Icathos launcher, or the
// observer is older than L6), or before the first snapshot (`known()` says which). Nothing here sends anything.
import { ObserverCursor, type IngestResult, type ObsUpdate } from './observer-wire.js';

export class LiveUpdateAdapter {
  private readonly cursor = new ObserverCursor();
  private current: ObsUpdate | null = null;
  private seen = false;
  private readonly listeners = new Set<() => void>();

  /** One SSE frame from the observer. */
  ingest(event: string, data: unknown): IngestResult {
    return this.cursor.ingest(event, data, {
      rebuild: (s) => this.set(s.update, true),
      apply: (e) => {
        if (e.t === 'update') this.set(e.update, false);
      },
    });
  }

  /** Update & Restart's state now (a copy): null without the update service (or before the first snapshot). */
  state(): ObsUpdate | null {
    return this.current === null ? null : structuredClone(this.current);
  }

  /** Whether a snapshot has arrived, so a null state means "no update service" rather than "not read yet". */
  known(): boolean {
    return this.seen;
  }

  /** Hear every change; returns a function that stops hearing them. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** What to send as `?resume=` when reconnecting (tests; the feed resumes at the v1 adapter's, the same seq). */
  observerResume(): string | null {
    return this.cursor.resume();
  }

  /** Drop every listener (the feed is being disposed). */
  clear(): void {
    this.listeners.clear();
  }

  private set(next: ObsUpdate | null, fromSnapshot: boolean): void {
    const firstSight = fromSnapshot && !this.seen;
    this.seen = this.seen || fromSnapshot;
    if (!firstSight && JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next === null ? null : structuredClone(next);
    for (const fn of [...this.listeners]) fn();
  }
}
