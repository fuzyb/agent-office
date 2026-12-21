import { ChiefWaker, openWork, type WakeFloor } from '../chief-wake.js';
import type { Ctx } from './context.js';
import { usageHeld } from './usage-held.js';

/** Starts the chief wake-up for the Chief named in ⚙️ Settings (see server/chief-wake.ts). Returns it, to stop. */
export function startChiefWaker(ctx: Ctx): ChiefWaker {
  const waker = new ChiefWaker({
    target: () => ctx.chiefWake.target(),
    floor: (id): WakeFloor | undefined => {
      const f = ctx.floors.get(id);
      return (
        f && {
          workers: () => f.workers.list(),
          openWork: (chief) => openWork(f.github.pulls.items, f.queue.state().tasks, f.workers.list(), chief),
          limited: (w) => usageHeld(ctx, w, f.id),
          prompt: (id, text, stillMay) => f.workers.prompt(id, text, undefined, stillMay),
          note: (text) => ctx.toastFloor(f, text),
        }
      );
    },
  });
  waker.start();
  return waker;
}
