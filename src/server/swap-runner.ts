// What does the swapping for auto-swap (auto-swap.ts has the setting and the limits). Once a tick it looks at the
// Claude workers, and takes a swap one step further:
//
//   ask the old one for a handoff → hire a fresh one with its brief and that handoff → wait for READY →
//   (a Chief: move the wake-up) → send the old one home → tell the fresh one to start
//
// The old one keeps its desk until the fresh one is ready, so whatever goes wrong before that is undone by
// sending the fresh one home. At most one Chief and one other desk are being swapped at a time.
//
// The Chief is the one worker an admin named under *Wake an idle Chief*, never one picked by a role (Decision 21).
import { DESK_BY_ID } from '../shared/layout.js';
import type { AutoSwapState, WorkerInfo } from '../shared/protocol.js';
import { isBusy } from '../shared/status.js';
import { swapAt, windowOf, type OpenSwap, type SwapLine, type SwapRecord } from './auto-swap.js';
import { atRest, type WakeTarget } from './chief-wake.js';
import type { SessionTail } from './session-tail.js';
import { KEPT, askAgain, askHandoff, forHandover, handoffIn, saysReady, start, takeOver, type SwapKind } from './swap-prompts.js';

export const SWAP_TICK_MS = 30_000;
/** A Chief's swaps begin at least this far apart, whether or not they worked. A desk that was kept is left alone as long. */
export const HOUR_MS = 60 * 60_000;
/** From the hire until the fresh worker has said it's ready. */
export const READY_MS = 10 * 60_000;
/** From asking until the handoff is in and everything is pushed: a desk may have a step to finish. */
export const HANDOFF_MS = 30 * 60_000;
/** Nobody has typed to a worker for this long before it's asked, or sent home. */
export const QUIET_MS = 2 * 60_000;
/** At rest this long after being asked, with no handoff: it's asked once more. */
export const NO_ANSWER_MS = 2 * 60_000;

/** A floor, as the runner sees it. */
export interface SwapFloor {
  workers(): WorkerInfo[];
  /** The end of a worker's own session log (session-tail.ts), and what its hooks said of its context. */
  tail(id: string): Promise<SessionTail | undefined>;
  context(id: string): { window?: number; compactAt?: number };
  /** Why the office can't swap this one, if it can't (its queue task, say). */
  pinned(w: WorkerInfo): string | undefined;
  /** Its pull request merged and it has none open, and it doesn't go home by itself. */
  landed(w: WorkerInfo): boolean;
  /** What only its worktree holds ("1 uncommitted change"), or ''. */
  unsaved(w: WorkerInfo): Promise<string>;
  limited(w: WorkerInfo): boolean;
  /** Why nobody can be hired now: the worker limit, the budget, no free desk. */
  full(): string | undefined;
  prompt(id: string, text: string, stillMay: () => boolean): string | undefined;
  /** Hires another like `old` (its model, effort, account and label), or says why not. */
  hire(old: WorkerInfo, prompt: string): Promise<WorkerInfo | string>;
  /** `fresh` takes over `old`'s open pull request. */
  inherit(old: WorkerInfo, fresh: string): void;
  /** Sends a worker home. Its worktree stays if it holds work. */
  home(id: string): Promise<void>;
  note(text: string, level?: 'info' | 'warn'): void;
}

export interface SwapDeps {
  setting(): AutoSwapState;
  /** The Chief the office wakes (ChiefWake.target), and naming another. */
  chief(): WakeTarget | null;
  moveChief(to: WakeTarget): void;
  floors(): string[];
  floor(id: string): SwapFloor | undefined;
  record: SwapRecord;
  /** Shows how a swap went under the setting. */
  outcome(ok: boolean, text: string, at: number): void;
  /** Claude Code is told to keep to 200k windows (see windowOf). */
  smallWindows?: boolean;
  now?: () => number;
}

interface Swap extends OpenSwap {
  why: string;
  tokens: number;
  limit: number;
  window: number;
  /** When it was (last) asked for its handoff, when it was first, and how often. */
  askedAt: number;
  startedAt: number;
  asks: number;
  /** Since the fresh one was hired. */
  hiredAt?: number;
  freshName?: string;
  /** The fresh one has said it's ready. */
  ready?: boolean;
  /** When the handoff was given: anything the old one says later is passed on too. */
  handoffAt?: number;
}

type Due = { w: WorkerInfo; why: string; rank: number; tokens: number; limit: number; window: number };
const kTokens = (n: number) => `${Math.round(n / 1000)}k tokens`;

export class SwapRunner {
  private swaps = new Map<SwapKind, Swap>();
  /** Messages still to be typed to a worker (it was starting, or waiting on someone): by worker id. */
  private pending = new Map<string, { floor: string; text: string }>();
  /** Desks that were kept: not before when they may be asked again. */
  private later = new Map<string, number>();
  /** The last thing said to be in the way of a swap, so it's said once. */
  private told?: string;
  private recovered = false;
  private ticking = false;
  private timer?: NodeJS.Timeout;
  private now: () => number;

  constructor(private d: SwapDeps) {
    this.now = d.now ?? Date.now;
  }

  begin() {
    this.stop();
    this.timer = setInterval(() => void this.tick(), SWAP_TICK_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Whether this worker is part of a swap now: the chief wake-up leaves it alone meanwhile. */
  swapping(id: string): boolean {
    return [...this.swaps.values(), ...(this.recovered ? [] : this.d.record.open)].some((s) => s.old === id || s.fresh === id);
  }

  /** One look. Never throws, and never two at once: it runs on the office's own timer. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (!this.recovered) await this.recover();
      this.deliver();
      for (const kind of ['chief', 'desk'] as const) {
        const s = this.swaps.get(kind);
        if (s) await this.step(s);
        else if (this.d.setting().on) await this.look(kind);
      }
    } catch (err) {
      console.error(`auto-swap: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  // --- Who is due -----------------------------------------------------------------------------------

  private async look(kind: SwapKind) {
    const now = this.now();
    if (kind === 'chief' && now - this.d.record.chiefAt < HOUR_MS) return;
    const chief = this.d.chief();
    let first: (Due & { floor: string }) | undefined;
    for (const id of kind === 'chief' ? (chief ? [chief.floor] : []) : this.d.floors()) {
      const f = this.d.floor(id);
      for (const w of f?.workers() ?? []) {
        if ((chief?.floor === id && chief.worker === w.id) !== (kind === 'chief')) continue;
        if (!this.mayAsk(kind, w) || f!.pinned(w) || (this.later.get(w.id) ?? 0) > now) continue;
        const due = await this.due(kind, f!, w);
        if (due && (!first || due.rank > first.rank)) first = { ...due, floor: id };
      }
    }
    if (!first) return;
    const f = this.d.floor(first.floor);
    const w = f?.workers().find((x) => x.id === first.w.id);
    // It was measured a moment ago: whoever it is may have moved on since.
    if (!f || !w || !this.d.setting().on || !this.mayAsk(kind, w)) return;
    if (f.limited(w)) return; // as the wake-up: no new turns while its plan usage is unknown or used up
    const full = f.full();
    if (full) {
      const text = `⚠️ Auto-swap: ${w.name} is due for a fresh session (${first.why}), but nobody can be hired: ${full}`;
      if (this.told !== text) f.note(text, 'warn');
      this.told = text;
      return;
    }
    this.told = undefined;
    const s: Swap = { kind, floor: first.floor, old: w.id, name: w.name, why: first.why, tokens: first.tokens, limit: first.limit, window: first.window, askedAt: now, startedAt: now, asks: 0 };
    if (this.ask(s, f, w, askHandoff(kind))) return; // not taken: it's looked at again next time
    this.swaps.set(kind, s);
    this.save(kind === 'chief' ? now : undefined);
    this.log(s, 'started');
    f.note(`🔄 Auto-swap: asked ${w.name} for a handoff (${s.why})`);
  }

  /**
   * Whether a worker can be asked for its handoff now. The Chief only at rest. Another desk may be working:
   * what's typed then waits until Claude Code can take it, and it finishes its step first. Never one that's
   * asking something (the prompt would answer it), nor while someone is typing.
   */
  private mayAsk(kind: SwapKind, w: WorkerInfo): boolean {
    if (w.kind !== 'agent' || w.provider !== 'claude' || w.paused || w.meeting || w.repos?.length || w.lost || w.prOpening || DESK_BY_ID.get(w.deskId)?.station) return false;
    if ([...this.swaps.values()].some((s) => s.old === w.id || s.fresh === w.id) || this.pending.has(w.id)) return false;
    return (atRest(w) || (kind === 'desk' && w.status === 'working')) && this.quiet(w);
  }

  private quiet = (w: WorkerInfo) => this.now() - (w.lastInput?.at ?? 0) >= QUIET_MS;

  private async due(kind: SwapKind, f: SwapFloor, w: WorkerInfo): Promise<Due | undefined> {
    const set = this.d.setting();
    const tail = await f.tail(w.id);
    const { window: said, compactAt = 0 } = f.context(w.id);
    const tokens = tail?.tokens ?? 0;
    const window = said ?? windowOf(tail?.model, tokens, this.d.smallWindows);
    const limit = swapAt(kind === 'chief' ? set.chiefLimit : set.deskLimit, window);
    const base = { w, tokens, limit, window };
    // One from before auto-swap was last set, or from a swap that was undone, is old news.
    const kept = (this.later.get(w.id) ?? HOUR_MS) - HOUR_MS;
    if (Math.max(compactAt, tail?.compactedAt ?? 0) > Math.max(set.at ?? 0, kept)) return { ...base, why: 'Claude Code is compacting it', rank: 1000 };
    if (tokens >= limit) return { ...base, why: `${kTokens(tokens)}, past ${kTokens(limit)}`, rank: 1 + tokens / limit };
    if (kind === 'desk' && atRest(w) && f.landed(w)) return { ...base, why: 'its pull request merged', rank: 1 };
    return undefined;
  }

  /** Types a request for the handoff. Why it couldn't be, if it couldn't. */
  private ask(s: Swap, f: SwapFloor, w: WorkerInfo, text: string): string | undefined {
    const typed = w.lastInput?.at;
    const err = f.prompt(w.id, text, () => {
      const still = f.workers().find((x) => x.id === w.id);
      return !!still && this.d.setting().on && still.lastInput?.at === typed && !still.paused && (atRest(still) || (s.kind === 'desk' && still.status === 'working'));
    });
    if (err) return err;
    s.askedAt = this.now();
    s.asks++;
    return undefined;
  }

  // --- One swap, a step at a time -------------------------------------------------------------------

  private async step(s: Swap) {
    const f = this.d.floor(s.floor);
    const old = f?.workers().find((x) => x.id === s.old);
    if (!this.d.setting().on) return this.undo(s, 'auto-swap was turned off');
    if (!f || !old) return this.undo(s, `${s.name} left meanwhile`);
    const chief = this.d.chief();
    if (s.kind === 'chief' && (chief?.floor !== s.floor || chief.worker !== s.old)) return this.undo(s, 'the Chief to wake was changed');
    if (s.kind === 'desk' && chief?.worker === s.old) return this.undo(s, 'it was made the Chief to wake');
    return s.fresh ? this.whenReady(s, f) : this.whenHandedOff(s, f, old);
  }

  private async whenHandedOff(s: Swap, f: SwapFloor, old: WorkerInfo) {
    const now = this.now();
    if (now - s.startedAt >= HANDOFF_MS) return this.undo(s, `no handoff with everything pushed within ${HANDOFF_MS / 60_000} minutes`);
    if (!atRest(old)) return;
    const reply = (await f.tail(old.id))?.reply;
    const handoff = reply && reply.at >= s.askedAt ? handoffIn(reply.text) : undefined;
    const work = await f.unsaved(old);
    // Both took a while: if it has started another turn since, that one has to end first.
    if (!atRest(old)) return;
    if (!handoff || work) {
      // Its reply can reach the log a moment after its turn ends.
      if (now - s.askedAt < NO_ANSWER_MS || !this.quiet(old)) return;
      const problem = work ? `your worktree still has ${work}` : 'there is no HANDOFF in your reply';
      if (s.asks >= 2) return this.undo(s, work ? `it still has ${work}` : 'it gave no handoff');
      this.ask(s, f, old, askAgain(problem));
      return;
    }
    if (f.limited(old)) return;
    const full = f.full();
    if (full) return this.undo(s, full);
    s.handoffAt = reply!.at;
    const fresh = await f.hire(old, takeOver(s.kind, { name: old.name, prompt: old.prompt, branch: old.worktree?.branch }, handoff));
    if (typeof fresh === 'string') return this.undo(s, `couldn't hire its replacement: ${fresh}`);
    s.fresh = fresh.id;
    s.freshName = fresh.name;
    s.hiredAt = this.now();
    this.save();
    this.log(s, 'hired');
  }

  private async whenReady(s: Swap, f: SwapFloor) {
    const find = (id: string | undefined) => f.workers().find((x) => x.id === id);
    const fresh = find(s.fresh);
    if (!fresh) return this.undo(s, 'its replacement left');
    if (fresh.status === 'exited') return this.undo(s, 'its replacement stopped');
    if (this.now() - s.hiredAt! >= READY_MS) return this.undo(s, s.ready ? 'it had new work of its own by the time its replacement was ready' : `its replacement wasn't ready within ${READY_MS / 60_000} minutes`);
    if (!atRest(fresh)) return;
    const said = (await f.tail(fresh.id))?.reply;
    if (!said || said.at < s.hiredAt! || !saysReady(said.text)) return;
    s.ready = true;
    const old = find(s.old);
    // Someone gave it more to do since its handoff: its turn ends first, and everything is pushed again.
    if (!old || !atRest(old) || !this.quiet(old)) return;
    const last = (await f.tail(old.id))?.reply;
    if (await f.unsaved(old)) return;
    // Both were asked for a moment ago: look once more, then everything up to the send-home happens at once.
    const chief = this.d.chief();
    const chiefMoved = s.kind === 'chief' ? chief?.worker !== s.old : chief?.worker === s.old;
    if (!this.d.setting().on || chiefMoved || find(s.old) !== old || !atRest(old) || !this.quiet(old) || find(s.fresh) !== fresh || !atRest(fresh)) return;
    if (s.kind === 'chief') this.d.moveChief({ floor: s.floor, worker: fresh.id, name: fresh.name });
    f.inherit(old, fresh.id);
    const home = f.home(old.id);
    this.pending.set(fresh.id, { floor: s.floor, text: start(s.kind, old.name, last && last.at > s.handoffAt! ? forHandover(last.text) : undefined) });
    this.swaps.delete(s.kind);
    this.save();
    this.log(s, 'swapped');
    this.tell(f, true, `Auto-swap: ${fresh.name} took over from ${old.name} (${s.why})`);
    this.deliver();
    await home;
  }

  /** The old one stays: its replacement, if there is one, goes home, and it's told to carry on. */
  private async undo(s: Swap, reason: string) {
    this.swaps.delete(s.kind);
    this.later.set(s.old, this.now() + HOUR_MS);
    this.save();
    this.log(s, 'kept', reason);
    const f = this.d.floor(s.floor);
    if (!f) return;
    if (f.workers().some((w) => w.id === s.old)) this.pending.set(s.old, { floor: s.floor, text: KEPT });
    this.tell(f, false, `Auto-swap: kept ${s.name}: ${reason}`);
    this.deliver();
    if (s.fresh && f.workers().some((w) => w.id === s.fresh)) await f.home(s.fresh);
  }

  /**
   * The office stopped in the middle of a swap. Done as far as the send-home (the wake-up had moved, or the
   * old one has gone): it's finished. Otherwise it's undone.
   */
  private async recover() {
    this.recovered = true;
    for (const o of this.d.record.open) {
      const f = this.d.floor(o.floor);
      const here = (id: string | undefined) => !!id && !!f?.workers().some((w) => w.id === id);
      const s: Swap = { ...o, why: 'before the restart', tokens: 0, limit: 0, window: 0, askedAt: 0, startedAt: 0, asks: 0 };
      if (f && here(o.fresh) && (!here(o.old) || (o.kind === 'chief' && this.d.chief()?.worker === o.fresh))) {
        this.pending.set(o.fresh!, { floor: o.floor, text: start(o.kind, o.name) });
        this.log(s, 'swapped');
        const old = f.workers().find((w) => w.id === o.old);
        if (old && !isBusy(old.status) && !(await f.unsaved(old))) await f.home(o.old);
      } else await this.undo(s, 'the office restarted in the middle of it');
    }
    this.save();
  }

  /** Types what's waiting to whoever can take it now. */
  private deliver() {
    for (const [id, m] of this.pending) {
      const f = this.d.floor(m.floor);
      const w = f?.workers().find((x) => x.id === id);
      if (!f || !w) {
        this.pending.delete(id);
        continue;
      }
      if (!atRest(w) && w.status !== 'working') continue;
      const typed = w.lastInput?.at;
      const err = f.prompt(id, m.text, () => {
        const still = f.workers().find((x) => x.id === id);
        const ok = !!still && still.lastInput?.at === typed && !still.paused && (atRest(still) || still.status === 'working');
        if (!ok) this.pending.set(id, m); // someone was typing, or it asked something: next time
        return ok;
      });
      if (!err) this.pending.delete(id);
    }
  }

  // --- Saying and keeping ---------------------------------------------------------------------------

  private tell(f: SwapFloor, ok: boolean, text: string) {
    f.note(ok ? `🔄 ${text}` : `⚠️ ${text}`, ok ? 'info' : 'warn');
    this.d.outcome(ok, text, this.now());
  }

  private save(chiefAt?: number) {
    this.d.record.save([...this.swaps.values()].map(({ kind, floor, old, name, fresh }) => ({ kind, floor, old, name, ...(fresh ? { fresh } : {}) })), chiefAt);
  }

  private log(s: Swap, event: SwapLine['event'], reason?: string) {
    const { kind, floor, why, tokens, limit, window } = s;
    this.d.record.log({ event, kind, floor, old: { id: s.old, name: s.name }, ...(s.fresh ? { fresh: { id: s.fresh, name: s.freshName ?? s.fresh } } : {}), why, tokens, limit, window, ...(reason ? { reason } : {}) }, this.now());
  }
}
