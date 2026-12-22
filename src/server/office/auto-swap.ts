import { nextFreeSeat } from '../../shared/layout.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import { workerPr } from '../../shared/status.js';
import { SwapRecord } from '../auto-swap.js';
import type { Floor } from '../floor.js';
import { SessionTails } from '../session-tail.js';
import { SwapRunner, type SwapFloor } from '../swap-runner.js';
import { openWork } from '../chief-wake.js';
import { describeWork } from '../worktrees.js';
import type { Ctx } from './context.js';
import { usageHeld } from './usage-held.js';

const NAME_MAX = 12;

/**
 * The name of the next one like `name`: "Mochi" → "Mochi 2" → "Mochi 3". No longer than the old one (or
 * NAME_MAX): it goes into the worktree's path, and Windows only takes so much of that.
 */
export function nextName(name: string, taken: (name: string) => boolean): string {
  const [, base, was] = /^(.*?)(?: (\d{1,4}))?$/.exec(name)!;
  for (let n = Number(was ?? 1) + 1; ; n++) {
    const next = `${base.slice(0, Math.max(NAME_MAX, name.length) - `${n}`.length - 1).trimEnd()} ${n}`;
    if (!taken(next)) return next;
  }
}

/** Starts auto-swap over the building's floors (see server/swap-runner.ts). Returns it, to stop and for the chief wake-up to ask. */
export function startAutoSwap(ctx: Ctx): SwapRunner {
  const tails = new SessionTails();
  const runner = new SwapRunner({
    setting: () => ctx.autoSwap.state(),
    chief: () => ctx.chiefWake.target(),
    moveChief: (to) => ctx.chiefWake.set(to, 'Auto-swap'),
    floors: () => {
      tails.keep(new Set([...ctx.floors.values()].flatMap((f) => f.workers.list().map((w) => w.id))));
      return [...ctx.floors.keys()];
    },
    floor: (id) => {
      const f = ctx.floors.get(id);
      return f && swapFloor(ctx, f, tails);
    },
    record: new SwapRecord(ctx.cfg.dataDir),
    outcome: (ok, text, at) => ctx.autoSwap.note(ok, text, at),
    smallWindows: /^(1|true|yes|on)$/i.test(process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT ?? ''),
  });
  runner.begin();
  return runner;
}

function swapFloor(ctx: Ctx, f: Floor, tails: SessionTails): SwapFloor {
  const taken = (id: string) => f.workers.deskOccupied(id);
  const seat = () => nextFreeSeat(taken, f.plan.wing)?.id;
  return {
    workers: () => f.workers.list(),
    tail: (id) => tails.read(id, f.workers.icathos.session(id).refs),
    context: (id) => f.workers.icathos.session(id),
    pinned: (w) => {
      // The queue and a review both follow this very worker: they end first.
      if (f.queue.state().tasks.some((t) => t.workerId === w.id && t.status === 'running')) return 'its queue task is running';
      if (f.qa.store.assignments.some((a) => a.workerId === w.id && !a.evidenceId && !a.closed)) return 'it has a review to give';
      return undefined;
    },
    landed: (w) => !ctx.leaveOnMerge.on && !!f.landed(w),
    unsaved: async (w) => {
      const landed = f.landed(w);
      if (landed && !(await f.workers.holdsWork(w.id, landed.head, landed.heads))) return '';
      const state = await f.workers.inspectWorktree(w.id);
      return state ? describeWork(state) : '';
    },
    openWork: (chief) => openWork(f.github.pulls.items, f.queue.state().tasks, f.workers.list(), chief),
    resume: (id, prompt) => f.workers.resume(id, prompt),
    limited: (w) => usageHeld(ctx, w, f.id),
    full: () => ctx.ledger.hiringPaused || ctx.machine.full() || (seat() ? undefined : 'every desk and bean bag is taken'),
    prompt: (id, text, stillMay) => f.workers.prompt(id, text, undefined, stillMay),
    hire: async (old, prompt, stillMay) => {
      // As any hire (hooks/office-workers.ts): from what's on GitHub now, on the old one's own account, with its label.
      if (old.worktree) await f.workers.fetchBase();
      const desk = seat();
      if (!stillMay()) return 'something changed meanwhile';
      if (!ctx.floors.has(f.id) || !desk) return 'no desk is free';
      const names = new Set(f.workers.list().map((w) => w.name));
      const name = nextName(old.name, (n) => names.has(n));
      return f.workers.spawn(desk, 'Auto-swap', prompt, !!old.worktree, 'agent', old.provider, old.model, old.effort, undefined, f.workers.ownerOf(old.id), [], undefined, { name, role: old.role });
    },
    inherit: (old: WorkerInfo, fresh) => {
      const open = workerPr(old, f.github.pulls.items, f.queue.state().tasks);
      if (open?.state !== 'open') return;
      const url = old.pr?.number === open.number ? old.pr.url : f.github.pulls.items.find((p) => p.number === open.number)?.url;
      if (url) f.workers.linkPr(fresh, { number: open.number, url });
    },
    home: async (id, quiet) => {
      // With no choice given: its worktree goes only if it holds nothing, and nothing turns up (WorkerTrees.sendHome).
      const { note, error } = await f.sendHome(id);
      if (note && (!quiet || /\bkept\b/i.test(note))) ctx.toastFloor(f, note);
      if (error) ctx.toastFloor(f, error, 'warn');
    },
    note: (text, level) => ctx.toastFloor(f, text, level),
    alert: (text, away) => {
      ctx.toastFloor(f, text, 'warn');
      ctx.webhook.notice(away);
    },
  };
}
