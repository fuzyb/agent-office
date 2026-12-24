import type { WorkerInfo } from '../../shared/protocol.js';
import type { Ctx } from './context.js';
import { readsUsage } from './usage-reads.js';

/** The plan reading `worker`'s own turns count against; null when the office has none. */
function planOf(ctx: Ctx, worker: WorkerInfo, floorId: string) {
  const owner = ctx.floors.get(floorId)?.workers.ownerOf(worker.id);
  if (worker.provider === 'codex') return owner ? null : ctx.codexLimits.state;
  if (worker.provider !== 'claude') return null;
  if (!owner) return ctx.limits.state;
  // An admin's account can run on the office's own sign-in. It has no reader of its own then.
  if (readsUsage(ctx) && ctx.accounts.get(owner) && ctx.signins.claudeKey(owner) === undefined) return ctx.limits.state;
  return ctx.accountLimits.get(owner)?.reader.state;
}

/**
 * Whether a worker's plan usage holds anything the office would start for it by itself (the owner
 * inbox's deliveries, the chief wake-up, auto-swap): unknown or used-up usage holds. It only looks at the
 * reading there is, and never asks the provider; usage-reads.ts keeps the readings coming with no page open.
 */
export function usageHeld(ctx: Ctx, worker: WorkerInfo, floorId: string): boolean {
  const limits = planOf(ctx, worker, floorId);
  return !limits?.at || !limits.windows.length || limits.windows.some((w) => w.pct >= 100);
}
