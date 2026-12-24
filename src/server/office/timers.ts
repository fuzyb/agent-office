import type { Ctx } from './context.js';
import { SLOW_CLIENT_BYTES } from './client.js';
import { shellRefusal } from './shell-access.js';
import { startAutoSwap } from './auto-swap.js';
import { startChiefWaker } from './chief-wake.js';
import { startUsageReads } from './usage-reads.js';

/** The office's own clocks: terminals re-sent to viewers who fell behind, and the heartbeat. Returns what stops them. */
export function startTimers(ctx: Ctx): () => void {
  const { clients } = ctx;
  const resync = setInterval(() => {
    for (const c of clients.values()) {
      if (!c.stale.size || c.ws.bufferedAmount > SLOW_CLIENT_BYTES / 8) continue;
      for (const wid of c.stale) {
        // A shell's screen goes only to whoever may use it now (office/shell-access.ts).
        const w = ctx.workerFloor(wid)?.workers.get(wid);
        if (w?.kind === 'shell' && shellRefusal(ctx.accounts.owner, c.accountId)) continue;
        const snap = c.attached.has(wid) ? ctx.workerFloor(wid)?.workers.attach(wid, c.id, c.peer.name) : undefined;
        if (snap) ctx.sendTo(c, { t: 'term.snapshot', workerId: wid, ...snap });
      }
      c.stale.clear();
    }
  }, 1000);

  // Drop dead connections so ghosts don't linger in the office.
  // Also signs out anyone `agent-office accounts` revoked, and passes on role changes made there.
  const heartbeat = setInterval(() => {
    let accountsMoved = false;
    for (const c of clients.values()) {
      if (!c.isAlive) {
        c.ws.terminate();
        continue;
      }
      const me = ctx.meOf(c.accountId);
      if (!c.out && (!ctx.stillIn(c) || c.admin !== me.admin || !!c.owner !== !!me.owner)) accountsMoved = true;
      c.isAlive = false;
      c.ws.ping();
    }
    if (accountsMoved) ctx.accountsChanged();
    // An owner named, changed, revoked or cleared at the terminal: whoever may no longer use a shell is detached.
    else ctx.sweepShellViewers();
  }, 20_000);

  // The plan usage both of these go by is read with no page open while either is on (usage-reads.ts).
  const stopReads = startUsageReads(ctx);
  // A worker whose session has grown long is replaced by a fresh one, when ⚙️ Settings says so (auto-swap.ts).
  const swapper = startAutoSwap(ctx);
  // An idle Chief is woken while its floor has work open, when ⚙️ Settings says so (chief-wake.ts).
  const waker = startChiefWaker(ctx, (id) => swapper.swapping(id));

  return () => {
    waker.stop();
    swapper.stop();
    stopReads();
    clearInterval(heartbeat);
    clearInterval(resync);
  };
}
