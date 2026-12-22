// What does the swapping for auto-swap (auto-swap.ts has the setting and the limits). Once a tick it looks at the
// Claude workers, and takes a swap one step further:
//
//   ask the old one for a handoff → hire a fresh one with its brief and that handoff → wait for READY →
//   (a Chief: move the wake-up) → send the old one home → tell the fresh one to start
//
// The old one keeps its desk until the fresh one is ready, so whatever goes wrong before that is undone by
// sending the fresh one home. At most one Chief and one other desk are being swapped at a time.
//
// A Chief that has stopped can't hand off: chief-rescue.ts starts it again, and has it replaced from here
// (replaceDead) when that doesn't work.
//
// The Chief is the one worker an admin named under *Wake an idle Chief*, never one picked by a role (Decision 21).
import { DESK_BY_ID } from '../shared/layout.js';
import type { AutoSwapState, WorkerInfo } from '../shared/protocol.js';
import { isAsleep } from '../shared/status.js';
import { swapAt, windowOf, type OpenSwap, type PendingStart, type SwapLine, type SwapRecord } from './auto-swap.js';
import { ChiefRescue, answers, personAt, stoppedByHand, within } from './chief-rescue.js';
import { atRest, type WakeTarget } from './chief-wake.js';
import type { SessionTail } from './session-tail.js';
import { KEPT, MADE_CHIEF, askAgain, askHandoff, forHandover, handoffIn, saysReady, start, startDead, takeOver, takeOverDead, type SwapKind } from './swap-prompts.js';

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

/** Someone has its terminal open: it's asked only once nobody has typed there for this long (a tab left open doesn't hold it for ever). */
export const WATCHED_MS = 30 * 60_000;
/** After this many replacements in a row that didn't work out, a worker is left alone until auto-swap is set again. */
export const MAX_MISSES = 3;

/** A floor, as the runner sees it. */
export interface SwapFloor {
  workers(): WorkerInfo[];
  /** The end of a worker's own session log (session-tail.ts), and what its hooks said of its context. */
  tail(id: string): Promise<SessionTail | undefined>;
  context(id: string): {
    window?: number;
    compactAt?: number;
    /** Stuck on a trust or login screen. */
    blocked?: boolean;
    /** When its conversation couldn't be resumed and an empty one was started instead. */
    forgotAt?: number;
  };
  /** Whether the floor has work open besides this Chief's own (chief-wake.ts). */
  openWork(chief: string): boolean;
  /** Starts a stopped worker again, carrying on its conversation. Why it couldn't, if it couldn't. */
  resume(id: string, prompt: string): string | undefined;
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
  /** Hires another like `old` (its model, effort, account and label), or says why not. `stillMay` is asked right before. */
  hire(old: WorkerInfo, prompt: string, stillMay: () => boolean): Promise<WorkerInfo | string>;
  /** `fresh` takes over `old`'s open pull request. */
  inherit(old: WorkerInfo, fresh: string): void;
  /** Sends a worker home. Its worktree stays if it holds work, which is always said; that it was deleted, only if not `quiet`. */
  home(id: string, quiet?: boolean): Promise<void>;
  note(text: string, level?: 'info' | 'warn'): void;
  /** Tells the owner: `text` in the office, and `away` in the team's channel, outside it. */
  alert(text: string, away: string): void;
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

/** `start`: it tells a fresh worker to begin, so it's kept across a restart. */
type Message = { floor: string; text: string; start?: Omit<PendingStart, 'floor' | 'worker'> };
type Due = { w: WorkerInfo; why: string; rank: number; tokens: number; limit: number; window: number };
const kTokens = (n: number) => `${Math.round(n / 1000)}k tokens`;

export class SwapRunner {
  private swaps = new Map<SwapKind, Swap>();
  /** Messages still to be typed to a worker (it was starting, or waiting on someone): by worker id. */
  private pending = new Map<string, Message>();
  /** Since when someone has had a worker's terminal open, as far as the runner has seen. */
  private watched = new Map<string, number>();
  /** The last thing said to be in the way of a swap, so it's said once. */
  private told?: string;
  private recovered = false;
  /** The office is closing: whatever is under way is left as it's on disk, for the next one. */
  private closed = false;
  private rescue: ChiefRescue;
  private ticking = false;
  private timer?: NodeJS.Timeout;
  private now: () => number;

  constructor(private d: SwapDeps) {
    this.now = d.now ?? Date.now;
    this.rescue = new ChiefRescue({ ...d, now: this.now, closed: () => this.closed, swappable: (w) => this.swappable(w), replace: (...a) => this.replaceDead(...a) });
  }

  begin() {
    this.stop();
    this.closed = false;
    this.timer = setInterval(() => void this.tick(), SWAP_TICK_MS);
    this.timer.unref();
  }

  stop() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Whether this worker is part of a swap now: the chief wake-up leaves it alone meanwhile. */
  swapping(id: string): boolean {
    return this.rescue.handling(id) || [...this.swaps.values(), ...(this.recovered ? [] : this.d.record.open)].some((s) => s.old === id || s.fresh === id);
  }

  /** One look. Never throws, and never two at once: it runs on the office's own timer. */
  async tick(): Promise<void> {
    if (this.ticking || this.closed) return;
    this.ticking = true;
    try {
      if (!this.recovered) await this.recover();
      this.deliver();
      if (this.d.setting().on) {
        this.watch();
        this.rescue.watch();
      }
      if (!this.d.setting().on) this.rescue.drop();
      else if (!this.swaps.has('chief')) await this.rescue.look();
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
    if (kind === 'chief' && within(this.d.record.chiefAt, now, HOUR_MS)) return;
    const chief = this.d.chief();
    let first: (Due & { floor: string }) | undefined;
    for (const id of kind === 'chief' ? (chief ? [chief.floor] : []) : this.d.floors()) {
      const f = this.d.floor(id);
      for (const w of f?.workers() ?? []) {
        if ((chief?.floor === id && chief.worker === w.id) !== (kind === 'chief')) continue;
        if (!this.mayAsk(kind, w) || f!.pinned(w) || this.rests(w.id, now)) continue;
        const due = await this.due(kind, f!, w);
        if (due && (!first || due.rank > first.rank)) first = { ...due, floor: id };
      }
    }
    if (!first) return;
    const f = this.d.floor(first.floor);
    const w = f?.workers().find((x) => x.id === first.w.id);
    // It was measured a moment ago: whoever it is may have moved on since.
    if (!f || !w || this.closed || !this.d.setting().on || !this.mayAsk(kind, w)) return;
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
    if (!this.swappable(w) || w.paused || w.lost || w.prOpening) return false;
    if ([...this.swaps.values()].some((s) => s.old === w.id || s.fresh === w.id) || this.pending.has(w.id)) return false;
    return (atRest(w) || (kind === 'desk' && w.status === 'working')) && this.quiet(w) && this.unwatched(w);
  }

  private rests(id: string, now: number): boolean {
    const r = this.d.record.rests[id];
    if (!r || r.at < (this.d.setting().at ?? 0) || r.at > now) return !!r && r.at <= now && r.until > now;
    return r.until > now || r.misses >= MAX_MISSES;
  }

  /** Nobody has its terminal open, or they've left it open: they may be reading, or have a message half typed. */
  private unwatched(w: WorkerInfo): boolean {
    return !w.viewers.length || this.now() - Math.max(w.lastInput?.at ?? 0, this.watched.get(w.id) ?? this.now()) >= WATCHED_MS;
  }

  private watch() {
    const seen = new Set<string>();
    for (const id of this.d.floors()) {
      for (const w of this.d.floor(id)?.workers() ?? []) {
        if (!w.viewers.length) continue;
        seen.add(w.id);
        if (!this.watched.has(w.id)) this.watched.set(w.id, this.now());
      }
    }
    for (const id of this.watched.keys()) if (!seen.has(id)) this.watched.delete(id);
  }

  /** The kind of worker that's swapped at all: Claude Code, at a desk of its own, in one repository. */
  private swappable = (w: WorkerInfo): boolean => w.kind === 'agent' && w.provider === 'claude' && !w.meeting && !w.repos?.length && !DESK_BY_ID.get(w.deskId)?.station;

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
    const kept = this.d.record.rests[w.id]?.at ?? 0;
    // The hook's, like the log's, only until a turn has followed it.
    if (Math.max(compactAt >= (tail?.turnAt ?? 0) ? compactAt : 0, tail?.compactedAt ?? 0) > Math.max(set.at ?? 0, kept)) return { ...base, why: 'Claude Code is compacting it', rank: 1000 };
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
    // A time still to come says the clock was set back: from now, then.
    for (const k of ['askedAt', 'startedAt', 'hiredAt'] as const) if (s[k]! > this.now()) s[k] = this.now();
    const old = f?.workers().find((x) => x.id === s.old);
    const fresh = s.fresh ? f?.workers().find((x) => x.id === s.fresh) : undefined;
    if (f && fresh) {
      if (this.named(s, fresh.id)) return s.kind === 'chief' ? this.handOver(s, f, fresh, old) : this.undo(s, 'its replacement was made the Chief to wake');
      // Someone sent the old one home: there's nothing to go back to, so the fresh one has it.
      if (!old && (s.kind === 'desk' || this.named(s, s.old))) return this.finish(s, f, fresh, undefined);
    }
    if (!this.d.setting().on) return this.undo(s, 'auto-swap was turned off');
    if (!f || !old) return this.undo(s, `${s.name} left meanwhile`);
    if (s.kind === 'chief' && !this.named(s, s.old)) return this.undo(s, 'the Chief to wake was changed');
    if (s.kind === 'desk' && this.named(s, s.old)) return this.undo(s, 'it was made the Chief to wake');
    if (s.dead && old.paused) return this.undo(s, 'a person paused it');
    if (s.kind === 'chief' && !s.dead && isAsleep(old.status)) {
      // It stopped in the middle of its own swap. With nobody to take over yet, chief-rescue.ts sees to it.
      if (stoppedByHand(old)) return this.undo(s, 'a person stopped it');
      if (!s.fresh) return this.undo(s, 'it stopped before its handoff', 'quiet');
      s.dead = true;
      s.askedAt = this.now();
      this.save();
    }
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
    const fresh = await f.hire(old, takeOver(s.kind, { name: old.name, prompt: old.prompt, branch: old.worktree?.branch }, handoff), () => !this.closed);
    if (typeof fresh === 'string') return this.undo(s, `couldn't hire its replacement: ${fresh}`);
    s.fresh = fresh.id;
    s.freshName = fresh.name;
    s.hiredAt = this.now();
    this.save();
    this.log(s, 'hired');
  }

  /**
   * Hires a replacement for a Chief that can't be started. From there it's a swap like any other, but for the
   * handoff nobody can ask for. Why it couldn't, if it couldn't. It doesn't wait for the hour between two swaps
   * of a Chief that works (docs/auto-swap.md), but the next of those waits for it.
   */
  private async replaceDead(f: SwapFloor, w: WorkerInfo, floor: string, why: string, since: number, words: string | undefined): Promise<string | undefined> {
    const no = f.pinned(w) ?? f.full();
    if (no) return no;
    const now = this.now();
    const s: Swap = { kind: 'chief', floor, old: w.id, name: w.name, dead: true, why: `it had stopped: ${why}`, tokens: 0, limit: 0, window: 0, askedAt: since, startedAt: now, asks: 0 };
    this.swaps.set('chief', s);
    this.save();
    const named = () => this.d.chief()?.floor === floor && this.d.chief()?.worker === w.id;
    const fresh = await f.hire(w, takeOverDead(w, words), () => !this.closed && this.d.setting().on && named() && !w.paused);
    if (typeof fresh === 'string') {
      this.swaps.delete('chief');
      this.save();
      return `couldn't hire: ${fresh}`;
    }
    s.fresh = fresh.id;
    s.freshName = fresh.name;
    s.hiredAt = this.d.record.deadAt = this.now();
    this.save(s.hiredAt);
    this.log(s, 'hired');
    return undefined;
  }

  private async whenReady(s: Swap, f: SwapFloor) {
    const find = (id: string | undefined) => f.workers().find((x) => x.id === id);
    if (s.dead) {
      const old = find(s.old);
      // One with an empty conversation answers without knowing its brief: only a person makes something of that.
      if (old && (f.context(old.id).forgotAt ? !isAsleep(old.status) && personAt(old) > s.askedAt : this.rescue.back(f, old) || (await answers(f, old, s.askedAt)))) return this.undo(s, 'it runs again');
    }
    const fresh = find(s.fresh);
    if (!fresh) return this.undo(s, 'its replacement left', 'failed');
    if (fresh.status === 'exited') return this.undo(s, 'its replacement stopped', 'failed');
    if (this.now() - s.hiredAt! >= READY_MS) return this.undo(s, s.ready ? 'it had new work of its own by the time its replacement was ready' : `its replacement wasn't ready within ${READY_MS / 60_000} minutes`, 'failed');
    if (!atRest(fresh)) return;
    const said = (await f.tail(fresh.id))?.reply;
    if (!said || said.at < s.hiredAt! || !saysReady(said.text)) return;
    if (s.dead) return this.takeDead(s, f, fresh);
    // Its brief and handoff alone fill it: it would be due itself, and so would the next.
    const size = await this.due(s.kind, f, fresh);
    if (size && size.tokens >= size.limit) return this.undo(s, `its replacement was past the limit before it had started (${kTokens(size.tokens)}): set a higher one`, 'failed');
    s.ready = true;
    const old = find(s.old);
    // Someone gave it more to do since its handoff: its turn ends first, and everything is pushed again.
    if (!old || !atRest(old) || !this.quiet(old)) return;
    const last = (await f.tail(old.id))?.reply;
    if (await f.unsaved(old)) return;
    // Both were asked for a moment ago: look once more, then everything up to the send-home happens at once.
    const chiefMoved = this.named(s, s.old) !== (s.kind === 'chief') || this.named(s, fresh.id);
    if (this.closed || !this.d.setting().on || chiefMoved || find(s.old) !== old || !atRest(old) || !this.quiet(old) || find(s.fresh) !== fresh || !atRest(fresh)) return;
    const late = last && last.at > s.handoffAt! ? forHandover(last.text) : undefined;
    await this.finish(s, f, fresh, old, start(s.kind, old.name, late));
  }

  /** The replacement of a stopped Chief is ready: the wake-up moves to it, and only then does the old one go, its work kept. */
  private async takeDead(s: Swap, f: SwapFloor, fresh: WorkerInfo) {
    const old = f.workers().find((x) => x.id === s.old);
    if (!old) return;
    const was = old.status;
    const work = await f.unsaved(old);
    const here = (w: WorkerInfo) => f.workers().includes(w);
    if (this.closed || !this.d.setting().on || !this.named(s, s.old) || !here(old) || old.paused || old.status !== was || !here(fresh) || !atRest(fresh)) return;
    await this.finishDead(s, f, fresh, old, work);
  }

  private finishDead(s: Swap, f: SwapFloor, fresh: WorkerInfo, old: WorkerInfo, work: string) {
    const kept = work && old.worktree ? { work, path: old.worktree.path, branch: old.worktree.branch } : undefined;
    return this.finish(s, f, fresh, old, startDead(old.name, kept), work ? `its worktree was kept: ${work}` : undefined, kept);
  }

  /**
   * The wake-up is on the fresh Chief already: an admin named it, or the office stopped right after moving it.
   * There's no going back from that, so the swap is finished as soon as the old one can go. After 10 minutes,
   * or with auto-swap off, it's finished without that.
   */
  private async handOver(s: Swap, f: SwapFloor, fresh: WorkerInfo, old: WorkerInfo | undefined) {
    if (!old) return this.finish(s, f, fresh, undefined);
    const stays = () => this.finish(s, f, fresh, undefined, start(s.kind, old.name, undefined, true), `${old.name} is still at its desk`);
    if (!this.d.setting().on) return stays();
    if (!s.dead) {
      if (this.now() - s.hiredAt! >= READY_MS) return stays();
      if (!atRest(old) || !this.quiet(old)) return;
    }
    const work = await f.unsaved(old);
    const here = (w: WorkerInfo) => f.workers().includes(w);
    if (this.closed || !this.d.setting().on || !this.named(s, fresh.id) || !here(old) || !here(fresh)) return;
    if (s.dead) return this.finishDead(s, f, fresh, old, work);
    if (!work && atRest(old) && this.quiet(old)) return this.finish(s, f, fresh, old);
  }

  /** Whether `id` is the Chief to wake. */
  private named(s: Swap, id: string): boolean {
    const chief = this.d.chief();
    return chief?.floor === s.floor && chief.worker === id;
  }

  /** The fresh one has the work now, and the wake-up. `old` goes home, if it's there to go. All at once, up to the send-home. */
  private async finish(s: Swap, f: SwapFloor, fresh: WorkerInfo, old: WorkerInfo | undefined, text = s.dead ? startDead(s.name) : start(s.kind, s.name), reason?: string, kept?: PendingStart['kept']) {
    s.freshName = fresh.name;
    if (s.kind === 'chief' && !this.named(s, fresh.id)) this.d.moveChief({ floor: s.floor, worker: fresh.id, name: fresh.name });
    if (old) f.inherit(old, fresh.id);
    const home = old && f.home(old.id, s.dead);
    this.pending.set(fresh.id, { floor: s.floor, text, start: { kind: s.kind, name: s.name, ...(s.dead ? { dead: true } : {}), ...(kept ? { kept } : {}) } });
    // A fresh desk has its hour too: with a limit its own instructions come near, it would be swapped right away, for ever.
    if (s.kind === 'desk') this.d.record.rests[fresh.id] = { at: this.now(), until: this.now() + HOUR_MS, misses: 0 };
    this.swaps.delete(s.kind);
    if (s.dead) this.rescue.moved(fresh);
    this.save();
    this.log(s, 'swapped', reason);
    if (!s.dead) this.tell(f, true, `Auto-swap: ${fresh.name} took over from ${s.name} (${s.why})`);
    this.deliver();
    await home;
  }

  /**
   * The old one stays: its replacement, if there is one, goes home, and it's told to carry on. For a stopped
   * Chief there's nobody to tell, and a notice only when it `failed` (chief-rescue.ts), not when it wasn't needed.
   */
  private async undo(s: Swap, reason: string, how?: 'failed' | 'quiet') {
    if (this.closed) return;
    this.swaps.delete(s.kind);
    const last = this.d.record.rests[s.old];
    const misses = (last && last.at >= (this.d.setting().at ?? 0) ? last.misses : 0) + (how === 'failed' && !s.dead ? 1 : 0);
    this.d.record.rests[s.old] = { at: this.now(), until: this.now() + HOUR_MS, misses };
    this.save();
    this.log(s, 'kept', reason);
    const f = this.d.floor(s.floor);
    if (!f) return;
    // Never the one the wake-up is on, whoever put it there.
    const made = !!s.fresh && this.named(s, s.fresh);
    if (made) this.pending.set(s.fresh!, { floor: s.floor, text: MADE_CHIEF });
    const goes = !made && f.workers().some((w) => w.id === s.fresh) ? s.fresh : undefined;
    if (s.dead || how === 'quiet') {
      if (s.dead && how === 'failed') this.rescue.failed(reason);
      if (goes) await f.home(goes, true);
      return;
    }
    if (f.workers().some((w) => w.id === s.old)) this.pending.set(s.old, { floor: s.floor, text: KEPT });
    this.tell(f, false, `Auto-swap: kept ${s.name}: ${reason}${misses >= MAX_MISSES ? `. That's ${misses} times in a row, so it's left alone until auto-swap is set again` : ''}`);
    this.deliver();
    if (goes) await f.home(goes);
  }

  /**
   * The office stopped in the middle of a swap. Done as far as the send-home (the wake-up had moved, or the
   * old one has gone): it's finished. Otherwise it's undone.
   */
  private async recover() {
    this.recovered = true;
    const { open, starts } = this.d.record;
    for (const x of starts) this.pending.set(x.worker, { floor: x.floor, text: x.dead ? startDead(x.name, x.kept) : start(x.kind, x.name), start: { kind: x.kind, name: x.name, ...(x.dead ? { dead: true } : {}), ...(x.kept ? { kept: x.kept } : {}) } });
    for (const o of open) {
      const f = this.d.floor(o.floor);
      const here = (id: string | undefined) => !!id && !!f?.workers().some((w) => w.id === id);
      const s: Swap = { ...o, why: 'before the restart', tokens: 0, limit: 0, window: 0, askedAt: 0, startedAt: 0, asks: 0 };
      if (here(o.fresh) && (this.named(s, o.fresh!) || (!here(o.old) && (o.kind === 'desk' || this.named(s, o.old))))) {
        s.hiredAt = this.now();
        this.swaps.set(o.kind, s); // the step that follows finishes it
      } else {
        // The new office has just started everyone again, the Chief that had stopped too. Its replacement never
        // had its chance, so if that Chief doesn't come up, another may be hired right away.
        if (o.dead) this.d.record.deadAt = 0;
        await this.undo(s, 'the office restarted in the middle of it');
      }
    }
    this.save();
  }

  /** Types what's waiting to whoever can take it now. */
  private deliver() {
    const before = this.pending.size;
    for (const [id, m] of [...this.pending]) {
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
        if (!ok) {
          this.pending.set(id, m); // someone was typing, or it asked something: next time
          this.save();
        }
        return ok;
      });
      if (!err) this.pending.delete(id);
    }
    if (this.pending.size !== before) this.save();
  }

  // --- Saying and keeping ---------------------------------------------------------------------------

  private tell(f: SwapFloor, ok: boolean, text: string) {
    f.note(ok ? `🔄 ${text}` : `⚠️ ${text}`, ok ? 'info' : 'warn');
    this.d.outcome(ok, text, this.now());
  }

  private save(chiefAt?: number) {
    // Whoever has gone needs no rest.
    const here = new Set(this.d.floors().flatMap((id) => this.d.floor(id)?.workers().map((w) => w.id) ?? []));
    for (const id of Object.keys(this.d.record.rests)) if (!here.has(id)) delete this.d.record.rests[id];
    this.d.record.save([...this.swaps.values()].map(({ kind, floor, old, name, fresh, dead }) => ({ kind, floor, old, name, ...(fresh ? { fresh } : {}), ...(dead ? { dead } : {}) })), chiefAt, [...this.pending].flatMap(([worker, m]) => (m.start ? [{ worker, floor: m.floor, ...m.start }] : [])));
  }

  private log(s: Swap, event: SwapLine['event'], reason?: string) {
    const { kind, floor, why, tokens, limit, window } = s;
    this.d.record.log({ event, kind, floor, old: { id: s.old, name: s.name }, ...(s.fresh ? { fresh: { id: s.fresh, name: s.freshName ?? s.fresh } } : {}), why, tokens, limit, window, ...(reason ? { reason } : {}) }, this.now());
  }
}
