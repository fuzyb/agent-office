// The track stream's server boundary, beside the v1 `BackendAdapter`. Commands are asynchronous
// from the start, because the live adapter's go to the office over HTTP (design note section 2).

import type { ReadonlyTrackEnvelope, ReadonlyTrackSnapshot } from '../api/track.js';
import { TRACK_VERSION } from '../api/track.js';
import { parseTrackClientMessage, type TrackCommand, type TrackCommandResult, type TrackServerMessage } from '../api/track-protocol.js';

export interface TrackAdapter {
  trackSnapshot(): ReadonlyTrackSnapshot;
  /** Track events after `seq` in `epoch` (possibly none), or `null` when a snapshot is needed. */
  trackEventsSince(epoch: string, seq: number): readonly ReadonlyTrackEnvelope[] | null;
  /** Run a validated command. Never rejects for a bad request; resolves to an error result. */
  trackCommand(command: TrackCommand): Promise<TrackCommandResult>;
  subscribeTrack(listener: (env: ReadonlyTrackEnvelope) => void): () => void;
}

/** Answer one untrusted track client message (the whole track protocol, server side). */
export async function handleTrackMessage(adapter: TrackAdapter, raw: unknown): Promise<TrackServerMessage[]> {
  const msg = parseTrackClientMessage(raw);
  if (!msg) return [{ type: 'track-error', code: 'invalid-message', message: 'Not a valid Icathos track message.' }];
  if (msg.type === 'track-hello') {
    if (msg.trackVersion !== TRACK_VERSION) {
      return [{ type: 'track-error', code: 'unsupported-version', message: `Server speaks track v${TRACK_VERSION}, client sent v${msg.trackVersion}.` }];
    }
    if (msg.resume) {
      const events = adapter.trackEventsSince(msg.resume.epoch, msg.resume.seq);
      if (events) return [{ type: 'track-resumed', id: msg.id, epoch: msg.resume.epoch, fromSeq: msg.resume.seq, events }];
    }
    return [{ type: 'track-snapshot', id: msg.id, snapshot: adapter.trackSnapshot() }];
  }
  let result: TrackCommandResult;
  try {
    result = await adapter.trackCommand(msg.command);
  } catch {
    result = { ok: false, code: 'not-available', message: 'The command could not be run.' };
  }
  return [{ type: 'track-command-result', id: msg.id, result }];
}
