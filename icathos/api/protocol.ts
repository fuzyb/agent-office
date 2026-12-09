// Commands and the transport-neutral wire protocol (WebSocket, Electron IPC or in-process).
//
// Groundwork scope: worker-level commands from the unit card only. Approvals, merging, usage
// policy, Update & Restart and deploys are later, owner-gated tasks and deliberately have no
// command here. A live adapter for these commands touches Agent Office's dispatch/worker code,
// which needs the owner's approval first (see icathos/BACKEND-FEASIBILITY.md).

import { API_VERSION, type TaskId, type WorkerId } from './model.js';
import type { ReadonlyEnvelope, ReadonlySnapshot } from './events.js';

/** Provider and effort values mirror the office; floor availability is checked there. */
export type HireProvider = 'claude' | 'opencode' | 'codex' | 'grok' | 'muse' | 'dsh' | 'pi' | 'cursor' | 'custom';
export type HireEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type HireCommand = {
  type: 'worker.hire'; floorId: string; brief: string;
  provider?: HireProvider; model?: string; effort?: HireEffort;
  role?: string; name?: string; worktree?: boolean;
};

export type Command =
  | HireCommand
  | { type: 'worker.pause'; workerId: WorkerId }
  | { type: 'worker.resume'; workerId: WorkerId }
  | { type: 'worker.send-home'; workerId: WorkerId }
  | { type: 'worker.talk'; workerId: WorkerId; text: string }
  | { type: 'worker.assign'; workerId: WorkerId; taskId: TaskId };

/** Live HTTP hire answer (PR-B), separate from fixture stream sequence results. */
export type HireResult =
  | { ok: true; worker: { id: string; name: string } }
  | { ok: false; code: 'invalid' | 'unknown-district' | 'unknown-worker' | 'busy' | 'refused' | 'not-owner' | 'desktop-only' | 'not-available'; message: string };

export function parseHireResult(v: unknown): HireResult | null {
  if (!isObj(v)) return null;
  const exact = (o: Record<string, unknown>, keys: string[]) =>
    Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
  if (v.ok === true) {
    if (!exact(v, ['ok', 'worker']) || !isObj(v.worker) || !exact(v.worker, ['id', 'name'])) return null;
    const { id, name } = v.worker;
    if (typeof id !== 'string' || !/^[\w.:-]{1,64}$/.test(id) ||
      typeof name !== 'string' || !name.trim() || name.length > 512 || /[\x00-\x1f\x7f]/.test(name)) return null;
    return { ok: true, worker: { id, name } };
  }
  const codes: readonly unknown[] = ['invalid', 'unknown-district', 'unknown-worker', 'busy', 'refused', 'not-owner', 'desktop-only', 'not-available'];
  return v.ok === false && exact(v, ['ok', 'code', 'message']) && codes.includes(v.code) &&
    typeof v.message === 'string' && !!v.message.trim() && v.message.length <= 4000
    ? { ok: false, code: v.code as Extract<HireResult, { ok: false }>['code'], message: v.message } : null;
}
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

const HIRE_KEYS = new Set(['type', 'floorId', 'brief', 'provider', 'model', 'effort', 'role', 'name', 'worktree']);
const HIRE_PROVIDERS: readonly unknown[] = ['claude', 'opencode', 'codex', 'grok', 'muse', 'dsh', 'pi', 'cursor', 'custom'];
const HIRE_EFFORTS: readonly unknown[] = ['low', 'medium', 'high', 'xhigh', 'max'];


/** Agent-only: neither kind, deskId nor cleanup is accepted from the caller. */
function parseHire(v: Record<string, unknown>): HireCommand | null {
  if (Object.keys(v).some((k) => !HIRE_KEYS.has(k))) return null;
  if (typeof v.floorId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v.floorId) || v.floorId.includes('..')) return null;
  if (typeof v.brief !== 'string' || v.brief.length > MAX_TEXT) return null;
  const brief = v.brief.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
  if (!brief) return null;
  if (v.provider !== undefined && !HIRE_PROVIDERS.includes(v.provider)) return null;
  if (v.effort !== undefined && !HIRE_EFFORTS.includes(v.effort)) return null;
  if (v.worktree !== undefined && typeof v.worktree !== 'boolean') return null;
  for (const [key, cap] of [['model', 200], ['role', 200], ['name', 200]] as const) {
    if (v[key] !== undefined && (typeof v[key] !== 'string' || v[key].length > cap || !v[key].trim() || /[\x00-\x1f\x7f]/.test(v[key]))) return null;
  }
  return {
    type: 'worker.hire', floorId: v.floorId, brief,
    ...(v.provider !== undefined ? { provider: v.provider as HireProvider } : {}),
    ...(v.model !== undefined ? { model: (v.model as string).trim() } : {}),
    ...(v.effort !== undefined ? { effort: v.effort as HireEffort } : {}),
    ...(v.role !== undefined ? { role: (v.role as string).trim() } : {}),
    ...(v.name !== undefined ? { name: (v.name as string).trim() } : {}),
    ...(v.worktree !== undefined ? { worktree: v.worktree as boolean } : {}),
  };
}

/** Validate an untrusted command. Returns `null` when it is not a well-formed command. */
export function parseCommand(v: unknown): Command | null {
  if (!isObj(v)) return null;
  if (v.type === 'worker.hire') return parseHire(v);
  if (!isId(v.workerId)) return null;
  if (v.type === 'worker.send-home' && Object.keys(v).some((k) => k !== 'type' && k !== 'workerId')) return null;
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
