import type { WorkerInfo } from '../../shared/protocol.js';
import type { Ctx } from './context.js';

/**
 * Whether a worker's plan usage holds anything the office would start for it by itself (the owner
 * inbox's deliveries, the chief wake-up): unknown or used-up usage holds. It reuses the desk's existing
 * reading, never a new provider call: the hiring account's own Claude limits, else the office's.
 */
export function usageHeld(ctx: Ctx, worker: WorkerInfo, floorId: string): boolean {
  const owner = ctx.floors.get(floorId)?.workers.ownerOf(worker.id);
  const limits = owner ? (worker.provider === 'claude' ? ctx.accountLimits.get(owner)?.reader.state : null) :
    worker.provider === 'claude' ? ctx.limits.state : worker.provider === 'codex' ? ctx.codexLimits.state : null;
  return !limits?.at || !limits.windows.length || limits.windows.some((w) => w.pct >= 100);
}
