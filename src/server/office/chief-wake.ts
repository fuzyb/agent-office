import { ChiefWaker, openWork, type WakeFloor } from '../chief-wake.js';
import type { Ctx } from './context.js';
import { usageHeld } from './usage-held.js';

/** Starts the chief wake-up over every floor of the building (see server/chief-wake.ts). Returns it, to stop. */
export function startChiefWaker(ctx: Ctx): ChiefWaker {
  const waker = new ChiefWaker({
    on: () => ctx.chiefWake.on,
    floors: function* (): Generator<WakeFloor> {
      for (const f of ctx.floors.values()) {
        yield {
          id: f.id,
          workers: () => f.workers.list(),
          openWork: () => openWork(f.github.pulls.items, f.queue.state().tasks, f.workers.list()),
          limited: (w) => usageHeld(ctx, w, f.id),
          prompt: (id, text, stillMay) => f.workers.prompt(id, text, undefined, stillMay),
          note: (text) => ctx.toastFloor(f, text),
        };
      }
    },
  });
  waker.start();
  return waker;
}
