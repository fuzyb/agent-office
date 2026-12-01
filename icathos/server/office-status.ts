// The first live seam, proven with types only: how Agent Office's worker record maps onto the
// Icathos read model. A type-only import, so nothing from the office runtime (node-pty, timers,
// files) is loaded. A live adapter will feed `WorkerInfo` updates through this function; wiring
// those updates out of the office is the step that needs owner approval (see
// icathos/BACKEND-FEASIBILITY.md).

import type { WorkerInfo, WorkerStatus } from '../../src/shared/protocol/workers.js';
import type { Blocker, Iso, Provider, Worker, WorkerState } from '../api/model.js';

export interface MappedState {
  state: WorkerState;
  blocker: Blocker | null;
}

/** Agent Office status → Icathos state. `exited` and `offline` are not running, so they are `unknown`, with the reason as a blocker. */
export function stateFromOffice(status: WorkerStatus, info: Pick<WorkerInfo, 'exitCode' | 'waitingSince'>, nowIso: Iso): MappedState {
  const since = info.waitingSince ? new Date(info.waitingSince).toISOString() : nowIso;
  switch (status) {
    case 'starting': return { state: 'starting', blocker: null };
    case 'idle': return { state: 'idle', blocker: null };
    case 'working': return { state: 'working', blocker: null };
    case 'done': return { state: 'done', blocker: null };
    case 'needs_input':
      return { state: 'needs-you', blocker: { kind: 'needs-owner', text: 'Waiting for your answer in its terminal.', since, waitingOn: null } };
    case 'exited':
      return {
        state: 'unknown',
        blocker: { kind: 'environment', text: `Its CLI exited${info.exitCode === undefined ? '' : ` (code ${info.exitCode})`}; it can be resumed.`, since: nowIso, waitingOn: null },
      };
    case 'offline':
      return { state: 'unknown', blocker: { kind: 'environment', text: 'Not running since the office restarted; it can be resumed.', since: nowIso, waitingOn: null } };
    default: {
      const never: never = status;
      return { state: 'unknown', blocker: { kind: 'other', text: `Unrecognised office status "${String(never)}".`, since: nowIso, waitingOn: null } };
    }
  }
}

/**
 * Agent Office worker → Icathos worker, or `null` for records Icathos does not show (plain
 * shells, providers other than Claude and Codex). The task link and district are not in the
 * office record (its queue links task → worker, not worker → task), so the caller passes them.
 * A record without `provider` runs the floor's default provider, which the caller also passes.
 */
export function workerFromOffice(
  info: WorkerInfo,
  link: { taskId: string | null; district: string | null; floorDefaultProvider: string },
  nowIso: Iso,
): Worker | null {
  if (info.kind !== 'agent') return null;
  const raw = info.provider ?? link.floorDefaultProvider;
  const provider: Provider | null = raw === 'claude' || raw === 'codex' ? raw : null;
  if (!provider) return null;
  const { state, blocker } = stateFromOffice(info.status, info, nowIso);
  return {
    id: info.id,
    name: info.name,
    role: info.role || 'general-worker', // the office's DEFAULT_ROLE (shared/worker-identity.ts)
    provider,
    district: link.district,
    taskId: link.taskId,
    state,
    // The office record has no "status since" for working/idle; `workingSince` and `waitingSince` cover two states.
    stateSince: state === 'working' && info.workingSince ? new Date(info.workingSince).toISOString()
      : state === 'needs-you' || state === 'done' ? (info.waitingSince ? new Date(info.waitingSince).toISOString() : nowIso)
      : nowIso,
    stateSource: 'hook',
    blocker,
    lastMessage: null, // the office record has no "last thing it said"; its terminal is separate
    hiredAt: new Date(info.createdAt).toISOString(),
  };
}
