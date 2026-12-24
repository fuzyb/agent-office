import { ChiefWaker, StartWakes, openWork, type WakeFloor } from '../chief-wake.js';
import type { Ctx } from './context.js';
import { usageHeld } from './usage-held.js';

/** Starts the chief wake-up for the Chief named in ⚙️ Settings (see server/chief-wake.ts). Returns it, to stop. One being swapped (swap-runner.ts) isn't woken. */
export function startChiefWaker(ctx: Ctx, swapping: (id: string) => boolean): ChiefWaker {
  const waker = new ChiefWaker({
    target: () => ctx.chiefWake.target(),
    starts: new StartWakes(ctx.cfg.dataDir),
    floor: (id): WakeFloor | undefined => {
      const f = ctx.floors.get(id);
      return (
        f && {
          workers: () => f.workers.list(),
          openWork: (chief) => openWork(f.github.pulls.items, f.queue.state().tasks, f.workers.list(), chief),
          limited: (w) => swapping(w.id) || usageHeld(ctx, w, f.id),
          prompt: (id, text, stillMay) => f.workers.prompt(id, text, undefined, stillMay),
          note: (text) => ctx.toastFloor(f, text),
        }
      );
    },
  });
  waker.start();
  return waker;
}
