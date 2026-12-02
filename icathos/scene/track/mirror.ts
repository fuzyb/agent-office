// TEMPORARY read-only mirror of the Stage 3 track contract, until fuzyb/agent-office#40 (Backend 3) is approved and
// merged; then this file is deleted and the scene imports `icathos/api/track.js` instead. Mirrored from fuzyb/agent-office#40's head
// c9478ef (icathos/api/track.ts), ONLY the fields the scene reads, with fuzyb/agent-office#40's own names and types; no values, no
// logic. Nothing here is a contract of the scene's own: if fuzyb/agent-office#40 changes, this follows it.
//
// What the scene reads: the team channel (worker-to-worker messages: talk beams), the feeds flags for it, and pause
// requests (the paused look appears only while a track stream is present at all, see track/source.ts).

/** fuzyb/agent-office#40 TrackFeeds: only the flags the scene reads. */
export interface MirrorTrackFeeds {
  readonly team: boolean;
  readonly replies: boolean;
}

/** fuzyb/agent-office#40 Party: the worker variant is read; the others are only told apart by `kind`. */
export type MirrorParty =
  | { readonly kind: 'worker'; readonly workerId: string; readonly name: string }
  | { readonly kind: 'owner' | 'district' | 'unknown' };

/** fuzyb/agent-office#40 Channel. */
export type MirrorChannel = 'chat' | 'team';

/** fuzyb/agent-office#40 TrackMessage: only the fields the scene reads. */
export interface MirrorTrackMessage {
  readonly id: string;
  readonly at: string;
  readonly channel: MirrorChannel;
  readonly from: MirrorParty;
  readonly to: MirrorParty;
  readonly text: string;
}

/** fuzyb/agent-office#40 PauseRequest. */
export interface MirrorPauseRequest {
  readonly workerId: string;
  readonly requestedAt: string;
}

/** fuzyb/agent-office#40 TrackSnapshot: only the fields the scene reads. */
export interface MirrorTrackSnapshot {
  readonly epoch: string;
  readonly seq: number;
  readonly feeds: MirrorTrackFeeds;
  readonly messages: readonly MirrorTrackMessage[];
  readonly pausing: readonly MirrorPauseRequest[];
}

/** fuzyb/agent-office#40 TrackEvent: only the events the scene reads. */
export type MirrorTrackEvent =
  | { readonly type: 'message.posted'; readonly message: MirrorTrackMessage }
  | { readonly type: 'pause.requested'; readonly workerId: string }
  | { readonly type: 'pause.cleared'; readonly workerId: string };
