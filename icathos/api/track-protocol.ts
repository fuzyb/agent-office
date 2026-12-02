// The track stream's wire messages and its one new command, `talk.send`.
//
// Separate message types from v1 (`track-hello`, `track-snapshot`, ...), so a v1 `ClientStore`
// ignores them and a v1-only server answers `track-hello` with its own `invalid-message` error:
// the client then says Stage 3 data is not available. Pause and resume stay the v1 commands
// (`worker.pause`, `worker.resume`); assign and send-home are not Stage 3 writes.

import type { CommandErrorCode } from './protocol.js';
import type { DistrictId, WorkerId } from './model.js';
import { TRACK_VERSION, type ReadonlyTrackEnvelope, type ReadonlyTrackSnapshot } from './track.js';

export type TalkTarget =
  | { kind: 'worker'; workerId: WorkerId }
  | { kind: 'district'; districtId: DistrictId };

/** Talk to one unit (the Chief is a unit: see `chiefsOf`) or to every unit in a district. */
export type TrackCommand = { type: 'talk.send'; target: TalkTarget; text: string };

export type TrackCommandType = TrackCommand['type'];

export type TrackCommandErrorCode = CommandErrorCode | 'unknown-district';

export interface TalkRefusal {
  workerId: WorkerId;
  code: CommandErrorCode;
  message: string;
}

export type TrackCommandResult =
  /**
   * Processed. `delivered` got the message typed to them; `refused` did not, each with a reason.
   * A message is posted to the stream only when something was delivered; `seq` is the track
   * position at which it is visible (the current position when nothing was delivered).
   */
  | { ok: true; seq: number; delivered: WorkerId[]; refused: TalkRefusal[] }
  | { ok: false; code: TrackCommandErrorCode; message: string };

/** Client → server. */
export type TrackClientMessage =
  /** Like v1 `hello`: the first message on every (re)connect and the resync request after a gap. */
  | { type: 'track-hello'; id: string; trackVersion: number; resume: { epoch: string; seq: number } | null }
  | { type: 'track-command'; id: string; command: TrackCommand };

/** Server → client. */
export type TrackServerMessage =
  | { type: 'track-snapshot'; id: string; snapshot: ReadonlyTrackSnapshot }
  | { type: 'track-resumed'; id: string; epoch: string; fromSeq: number; events: readonly ReadonlyTrackEnvelope[] }
  | { type: 'track-events'; events: readonly ReadonlyTrackEnvelope[] }
  | { type: 'track-command-result'; id: string; result: TrackCommandResult }
  | { type: 'track-error'; code: 'unsupported-version' | 'invalid-message'; message: string };

/** The same bound as v1 `worker.talk`. */
export const MAX_TALK_TEXT = 4000;
const MAX_ID = 200;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;

function parseTarget(v: unknown): TalkTarget | null {
  if (!isObj(v)) return null;
  if (v.kind === 'worker') return isId(v.workerId) ? { kind: 'worker', workerId: v.workerId } : null;
  if (v.kind === 'district') return isId(v.districtId) ? { kind: 'district', districtId: v.districtId } : null;
  return null;
}

/** Validate an untrusted track command; `null` when it is not one. Unknown fields are dropped. */
export function parseTrackCommand(v: unknown): TrackCommand | null {
  if (!isObj(v) || v.type !== 'talk.send') return null;
  const target = parseTarget(v.target);
  if (!target) return null;
  if (typeof v.text !== 'string' || v.text.trim() === '' || v.text.length > MAX_TALK_TEXT) return null;
  return { type: 'talk.send', target, text: v.text };
}

/** Validate an untrusted track client message; `null` when it is not one. */
export function parseTrackClientMessage(v: unknown): TrackClientMessage | null {
  if (!isObj(v)) return null;
  if (v.type === 'track-hello') {
    if (typeof v.trackVersion !== 'number' || !isId(v.id)) return null;
    if (v.resume === null || v.resume === undefined) return { type: 'track-hello', id: v.id, trackVersion: v.trackVersion, resume: null };
    const r = v.resume;
    if (!isObj(r) || !isId(r.epoch) || !Number.isSafeInteger(r.seq) || (r.seq as number) < 0) return null;
    return { type: 'track-hello', id: v.id, trackVersion: v.trackVersion, resume: { epoch: r.epoch, seq: r.seq as number } };
  }
  if (v.type === 'track-command') {
    if (!isId(v.id)) return null;
    const command = parseTrackCommand(v.command);
    return command ? { type: 'track-command', id: v.id, command } : null;
  }
  return null;
}

export function trackHello(id: string, resume: { epoch: string; seq: number } | null): TrackClientMessage {
  return { type: 'track-hello', id, trackVersion: TRACK_VERSION, resume };
}
