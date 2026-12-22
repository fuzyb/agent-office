// A Chief that has stopped (auto-swap.ts, docs/auto-swap.md): the office starts it again, and has it replaced
// when that doesn't work. The replacing itself is a swap like any other (swap-runner.ts); this decides when.
//
//   stopped, with work open → resume it with the wake-up prompt → it takes a turn: done
//                                                               → it doesn't: replace it
//                                                               → that fails too: a notice, and again later
//
// Only the worker named under *Wake an idle Chief*. Never one a person stopped (see stoppedByHand).
import type { WorkerInfo } from '../shared/protocol.js';
import { isAsleep } from '../shared/status.js';
import type { SavedRescue, SwapLine } from './auto-swap.js';
import { WAKE_PROMPT, atRest } from './chief-wake.js';
import type { SwapDeps, SwapFloor } from './swap-runner.js';
import { lastWords } from './swap-prompts.js';

const MIN = 60_000;
/** Whether `at` is less than `ms` ago. A time still to come says the clock was set back: it doesn't count. */
export const within = (at: number, now: number, ms: number): boolean => at <= now && now - at < ms;
/** It has been down this long before the office does anything: whoever is restarting it, or the office starting up, comes first. */
export const DOWN_MS = 2 * MIN;
/** From the resume until it has taken a turn: past this, it's running at most in name. */
export const UP_MS = 5 * MIN;
/** The wait after each try. After the last one the office stops trying. */
export const WAITS = [5 * MIN, 15 * MIN, 30 * MIN, 60 * MIN, 0] as const;
export const MAX_TRIES = WAITS.length;
/** Up for this long, it's well again, and the tries start over. */
export const STEADY_MS = 60 * MIN;
/** At most one replacement of a stopped Chief is hired in this long. */
export const REPLACE_MS = 60 * MIN;
/** Someone typing to it this shortly before it stopped is taken to have stopped it. */
export const BY_HAND_MS = 2 * MIN;

/**
 * Whether a person stopped this worker. The office has no stop button, so nothing says it outright: a person
 * types /exit or Ctrl+C in its terminal. Taken as that, on the safe side: a person typing in the two minutes
 * before it stopped, whatever its exit code; and a clean exit (code 0) at any time, since an agent quits
 * cleanly only when told to (an /exit typed mid-turn runs only when the turn ends). A crash, a killed process
 * and a failed start end with another code, or none.
 */
export function stoppedByHand(w: WorkerInfo, workers: readonly WorkerInfo[]): boolean {
  return isAsleep(w.status) && (w.exitCode === 0 || typedLast(w, workers));
}
/** When a person last typed to it, or 0. Another worker's message (`tell_worker`) goes by that worker's name. */
export const personAt = (w: WorkerInfo, workers: readonly WorkerInfo[]) => (w.lastInput && !workers.some((x) => x.name === w.lastInput!.by) ? w.lastInput.at : 0);
const typedLast = (w: WorkerInfo, workers: readonly WorkerInfo[]) => w.exitedAt !== undefined && w.exitedAt - personAt(w, workers) < BY_HAND_MS;

/** Whether `w` runs and answers: it has taken a turn since `since`, or a person has it in hand. Being started isn't enough: it may sit at a login. */
export async function answers(f: SwapFloor, w: WorkerInfo, since: number): Promise<boolean> {
  if (w.status === 'working') return true;
  if (w.status === 'needs_input') return !f.context(w.id).blocked;
  if (!atRest(w)) return false;
  return personAt(w, f.workers()) > since || ((await f.tail(w.id))?.reply?.at ?? 0) >= since;
}

interface Rescue extends SavedRescue {
  /** When it was last resumed. */
  at: number;
  /** Resumed, and not known yet whether it answers. */
  trying?: boolean;
  /** Why the last resume didn't work, until it answers after all. */
  bad?: string;
  /** To be replaced as soon as that's allowed. */
  due?: boolean;
  /** Why it was last resumed. */
  why?: string;
  /** The last resume worked. */
  held?: boolean;
  /** When a run the office started itself ended: its exit code says nothing about a person. */
  ownExit?: number;
  downSince?: number;
  upSince?: number;
  /** It was said in the log that a person stopped it. */
  left?: boolean;
  /** What it last said, read before a resume could start another conversation. */
  words?: string;
}

export interface RescueDeps extends SwapDeps {
  now(): number;
  /** The office is closing: nothing is started any more. */
  closed(): boolean;
  /** Begins a swap for a Chief that can't be started (SwapRunner.replaceDead). Why it couldn't, if it couldn't. */
  replace(f: SwapFloor, w: WorkerInfo, floor: string, why: string, since: number, words: string | undefined): Promise<string | undefined>;
  /** Whether this kind of worker is ever swapped (its agent, where it sits). */
  swappable(w: WorkerInfo): boolean;
}

export class ChiefRescue {
  private s?: Rescue;

  constructor(private d: RescueDeps) {
    const saved = d.record.rescue;
    if (saved) this.s = { ...saved, at: 0, ...(saved.blank ? { bad: 'its last conversation is gone' } : {}) };
  }

  /** Whether the office is seeing to this one now: the chief wake-up leaves it alone meanwhile. */
  handling(id: string): boolean {
    return this.d.setting().on && this.s?.worker === id && !!(this.s.trying || this.s.bad || this.s.due);
  }

  /** Auto-swap is off: what was under way is dropped. How often it was tried is kept. */
  drop() {
    if (this.s) Object.assign(this.s, { trying: false, bad: undefined, due: false, downSince: undefined, upSince: undefined });
  }

  /** One look at the Chief, and at most one step. */
  async look(): Promise<void> {
    const now = this.d.now();
    const chief = this.d.chief();
    const f = chief ? this.d.floor(chief.floor) : undefined;
    const w = f?.workers().find((x) => x.id === chief!.worker);
    if (!chief || !f || !w) return; // nobody named, or sent home: that's for a person
    if (this.s?.worker !== w.id || this.s.floor !== chief.floor) this.s = { floor: chief.floor, worker: w.id, tries: 0, next: 0, at: now };
    const s = this.s;
    const down = isAsleep(w.status);
    // Whether nothing has changed since: asked again after every wait, right before anything is started.
    const look = { status: w.status };
    const same = () => {
      const c = this.d.chief();
      const it = f.workers().find((x) => x.id === w.id);
      return !this.d.closed() && this.d.setting().on && c?.floor === chief.floor && c.worker === w.id && it?.status === look.status && !it.paused;
    };

    // Its conversation couldn't be resumed, so an empty one was started: it has no brief, whoever started it.
    const { forgotAt } = f.context(w.id);
    const inHand = personAt(w, f.workers()) > (forgotAt ?? s.at);
    if (forgotAt && !inHand && !s.blank) {
      Object.assign(s, { trying: false, held: false, bad: "its last conversation couldn't be resumed", blank: true, due: true });
      this.save();
    }
    if (s.trying || s.bad) {
      const up = s.blank ? inHand && !down : await answers(f, w, s.at);
      if (!same()) return;
      if (up) {
        if (s.trying) this.log(s, w, 'resumed', s.why ?? 'it had stopped');
        Object.assign(s, { trying: false, bad: undefined, due: false, blank: undefined, told: undefined, held: true, upSince: now });
        return this.save();
      }
    }
    if (w.paused || !this.d.swappable(w)) return;
    if (s.trying) {
      const bad = down ? `it stopped again${w.exitCode === undefined ? '' : ` (exit code ${w.exitCode})`}` : now - s.at >= UP_MS ? `it didn't answer within ${UP_MS / MIN} minutes` : undefined;
      if (!bad) return;
      Object.assign(s, { trying: false, held: false, bad, ownExit: w.exitedAt });
      if (down && typedLast(w, f.workers())) s.bad = undefined;
      else s.due = true;
      this.save();
    }
    if (!down && !s.bad) {
      s.downSince = undefined;
      s.left = false;
      s.upSince ??= now;
      if (s.tries && now - s.upSince >= STEADY_MS) {
        Object.assign(s, { tries: 0, next: 0, gaveUp: undefined, told: undefined });
        this.save();
      }
      return;
    }
    s.upSince = undefined;
    if (stoppedByHand(w, f.workers()) && (typedLast(w, f.workers()) || w.exitedAt === undefined || w.exitedAt !== s.ownExit)) {
      Object.assign(s, { bad: undefined, due: false });
      if (!s.left) this.log(s, w, 'left', 'a person stopped it');
      s.left = true;
      return;
    }
    s.downSince ??= now;
    if (now - s.downSince < DOWN_MS && !s.bad) return;
    // Set again by an admin since the office gave up: from the start.
    if (s.gaveUp !== undefined && (this.d.setting().at ?? 0) > s.gaveUp) Object.assign(s, { tries: 0, next: 0, gaveUp: undefined, told: undefined });
    if (s.gaveUp !== undefined || !f.openWork(w.id) || f.limited(w)) return;
    if (s.due) return this.replace(s, f, w, same);
    if (now < s.next && s.next - now <= Math.max(...WAITS)) return; // further off than any wait: the clock was set back
    if (s.tries >= MAX_TRIES) {
      s.bad = 'it keeps stopping';
      return this.failed(`${MAX_TRIES} tries are used up`);
    }

    // The next try.
    const tail = s.blank ? undefined : await f.tail(w.id);
    if (!same()) return;
    if (tail?.reply) s.words = lastWords(tail.reply.text);
    s.tries++;
    s.at = now;
    s.next = now + WAITS[s.tries - 1];
    s.why = w.exitCode === undefined ? 'it was offline' : `it had stopped (exit code ${w.exitCode})`;
    const no = !down || s.blank ? s.bad : !w.sessionId ? 'it has no conversation to resume' : s.held && s.tries > 2 && this.mayReplace(now) ? 'it keeps stopping' : undefined;
    if (!no) {
      this.log(s, w, 'resuming', s.why);
      const err = f.resume(w.id, WAKE_PROMPT);
      s.trying = !err;
      s.bad = err;
    } else s.bad = no;
    s.due = !s.trying;
    this.save();
    look.status = w.status;
    if (s.due) await this.replace(s, f, w, same);
  }

  /** Its replacement didn't work out either: said once, and again when the office stops trying. */
  failed(why: string) {
    const s = this.s;
    const f = s && this.d.floor(s.floor);
    const w = f?.workers().find((x) => x.id === s!.worker);
    // Not one it has tried to start: its own swap was under way when it stopped. That comes first now.
    if (!s || !f || !w || !s.tries) return;
    const end = s.tries >= MAX_TRIES;
    const wait = WAITS[Math.max(0, s.tries - 1)];
    s.due = false;
    s.next = this.d.now() + wait;
    if (end) s.gaveUp = this.d.now();
    this.log(s, w, 'failed', `${s.bad ?? 'it stopped'}; ${why}`);
    if (end || !s.told) {
      const text = `Auto-swap: the Chief ${w.name} is down. Starting it again didn't work (${s.bad ?? 'it stopped'}), and neither did replacing it (${why}). ${end ? 'The office has stopped trying: start it at its desk, or name another Chief' : `The office tries again in ${wait / MIN} minutes`}`;
      f.alert(`⚠️ ${text}`);
      this.d.outcome(false, text, this.d.now());
    }
    s.told = true;
    this.save();
  }

  /** `fresh` is the Chief now. The tries go with it: a replacement that stops as well is no fresh start. */
  moved(fresh: WorkerInfo) {
    if (!this.s) return;
    const { floor, tries, next } = this.s;
    this.s = { floor, worker: fresh.id, tries, next, at: this.d.now() };
    this.save();
  }

  private mayReplace = (now: number) => !within(this.d.record.deadAt, now, REPLACE_MS);

  private async replace(s: Rescue, f: SwapFloor, w: WorkerInfo, same: () => boolean) {
    if (!this.mayReplace(this.d.now())) return this.failed('its last replacement was hired less than an hour ago');
    const err = await this.d.replace(f, w, s.floor, s.bad ?? 'it stopped', s.at, s.words);
    if (err === undefined) {
      s.due = false;
      return;
    }
    if (same()) this.failed(err);
  }

  private save() {
    const s = this.s;
    this.d.record.keepRescue(s && { floor: s.floor, worker: s.worker, tries: s.tries, next: s.next, ...(s.told ? { told: true } : {}), ...(s.blank ? { blank: true } : {}), ...(s.gaveUp !== undefined ? { gaveUp: s.gaveUp } : {}) });
  }

  private log(s: Rescue, w: WorkerInfo, event: SwapLine['event'], reason: string) {
    this.d.record.log({ event, kind: 'chief', floor: s.floor, old: { id: w.id, name: w.name }, why: `the Chief had stopped, try ${s.tries}`, tokens: 0, limit: 0, window: 0, reason }, this.d.now());
  }
}
