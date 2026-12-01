// Commands and the transport-neutral wire protocol (WebSocket, Electron IPC or in-process).
//
// Groundwork scope: worker-level commands from the unit card only. Approvals, merging, usage
// policy, Update & Restart and deploys are later, owner-gated tasks and deliberately have no
// command here. A live adapter for these commands touches Agent Office's dispatch/worker code,
// which needs the owner's approval first (see icathos/BACKEND-FEASIBILITY.md).

import { API_VERSION, type TaskId, type WorkerId } from './model.js';
import type { ReadonlyEnvelope, ReadonlySnapshot } from './events.js';

export type Command =
  | { type: 'worker.pause'; workerId: WorkerId }
  | { type: 'worker.resume'; workerId: WorkerId }
  | { type: 'worker.send-home'; workerId: WorkerId }
  | { type: 'worker.talk'; workerId: WorkerId; text: string }
  | { type: 'worker.assign'; workerId: WorkerId; taskId: TaskId };

export type CommandType = Command['type'];

export type CommandErrorCode =
  | 'invalid'            // malformed command
  | 'unknown-worker'
  | 'unknown-task'
  | 'invalid-transition' // e.g. resuming a worker that is not paused
  | 'busy'               // e.g. talking to a worker mid-turn; never silently dropped
  | 'not-available';     // the adapter cannot do this (yet); the UI says so

export type CommandResult =
  /**
   * Accepted. `seq` is the stream position at which the change is visible (the event that
   * reflects it, or the current position when the command changes no state by itself, like
   * `worker.talk`: the worker's state then changes only when its CLI reports a turn).
   */
  | { ok: true; seq: number }
  | { ok: false; code: CommandErrorCode; message: string };

/** Client → server. */
export type ClientMessage =
  /**
   * First message on every (re)connect, and the resync request after a gap. With `resume`, the
   * server answers `resumed` (the events after `resume.seq`, possibly none) when it still has
   * them in the same epoch; otherwise `snapshot`. Either reply echoes `id`, which is how the
   * client knows its resync is answered (an ordinary push is never mistaken for the answer).
   */
  | { type: 'hello'; id: string; apiVersion: number; resume: { epoch: string; seq: number } | null }
  | { type: 'command'; id: string; command: Command };

/** Server → client. */
export type ServerMessage =
  /** The answer to `hello` `id`: the full current state. */
  | { type: 'snapshot'; id: string; snapshot: ReadonlySnapshot }
  /**
   * The answer to `hello` `id` with `resume`: every event after `fromSeq` up to the server's
   * current position when it answered. Empty means the client was already caught up.
   */
  | { type: 'resumed'; id: string; epoch: string; fromSeq: number; events: readonly ReadonlyEnvelope[] }
  /** Live push of new events, in order. Never an answer to a hello. */
  | { type: 'events'; events: readonly ReadonlyEnvelope[] }
  | { type: 'command-result'; id: string; result: CommandResult }
  | { type: 'error'; code: 'unsupported-version' | 'invalid-message'; message: string };

const MAX_TEXT = 4000;
const MAX_ID = 200;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
}

/** Validate an untrusted command. Returns `null` when it is not a well-formed command. */
export function parseCommand(v: unknown): Command | null {
  if (!isObj(v) || !isId(v.workerId)) return null;
  const workerId = v.workerId;
  switch (v.type) {
    case 'worker.pause':
    case 'worker.resume':
    case 'worker.send-home':
      return { type: v.type, workerId };
    case 'worker.talk':
      return typeof v.text === 'string' && v.text.trim() !== '' && v.text.length <= MAX_TEXT
        ? { type: 'worker.talk', workerId, text: v.text }
        : null;
    case 'worker.assign':
      return isId(v.taskId) ? { type: 'worker.assign', workerId, taskId: v.taskId } : null;
    default:
      return null;
  }
}

/**
 * Validate an untrusted client message (from a socket or the renderer's IPC). Unknown fields
 * are dropped, so nothing unvalidated reaches an adapter.
 */
export function parseClientMessage(v: unknown): ClientMessage | null {
  if (!isObj(v)) return null;
  if (v.type === 'hello') {
    if (typeof v.apiVersion !== 'number' || !isId(v.id)) return null;
    if (v.resume === null || v.resume === undefined) return { type: 'hello', id: v.id, apiVersion: v.apiVersion, resume: null };
    const r = v.resume;
    if (!isObj(r) || !isId(r.epoch) || !Number.isSafeInteger(r.seq) || (r.seq as number) < 0) return null;
    return { type: 'hello', id: v.id, apiVersion: v.apiVersion, resume: { epoch: r.epoch, seq: r.seq as number } };
  }
  if (v.type === 'command') {
    if (!isId(v.id)) return null;
    const command = parseCommand(v.command);
    return command ? { type: 'command', id: v.id, command } : null;
  }
  return null;
}

export function hello(id: string, resume: { epoch: string; seq: number } | null): ClientMessage {
  return { type: 'hello', id, apiVersion: API_VERSION, resume };
}
