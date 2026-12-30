import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ChiefWakeState, WorkerInfo } from '../shared/protocol.js';

/**
 * The chief wake-up (⚙️ Settings → *Wake an idle Chief*): the one Chief an admin names there (a worker on
 * one floor) is sent WAKE_PROMPT once it has come to rest while its own floor still has work open, so a
 * round that ends doesn't leave the office waiting for someone to type "continue".
 *
 * Who is woken is named, never read off a role: one worker, on one floor (Decision 21: the owner's notes
 * go to one Chief, and nobody else; a role is a label). The prompt means something to that worker's own
 * instructions, so nobody else is ever sent it.
 *
 * Why the office does it, not the Chief: a Claude Code session's own cron (CronCreate) is session-only,
 * expires after 7 days and dies with the process, which every office restart on Windows ends.
 */

/** What the named Chief is sent. */
export const WAKE_PROMPT = 'Read issue #26 and continue';
/** How long the Chief has been at rest, with nobody typing to it, before it's woken: inside the 10–15 minutes asked for, with the tick. */
export const WAKE_AFTER_MS = 12 * 60_000;
/** After an office start the first wake comes this long after the Chief comes to rest: the restart may have cut its round short. */
export const START_WAKE_MS = 2 * 60_000;
/** An office that starts again this soon after sending that one (it crashed) doesn't send another. */
export const START_WAKE_GAP_MS = 10 * 60_000;
/** How often the office looks. A wake lands between WAKE_AFTER_MS and WAKE_AFTER_MS plus this. */
export const WAKE_TICK_MS = 60_000;
/** A wake whose turn worked less than this found nothing to do: the next wait doubles, up to MAX_WAIT_MS. */
export const QUICK_TURN_MS = 2 * 60_000;
/** The longest the wait grows to while wake after wake finds nothing to do. */
export const MAX_WAIT_MS = 60 * 60_000;

/** The Chief to wake: its floor and its worker id, and its name as it was when picked (for Settings). */
export interface WakeTarget {
  floor: string;
  worker: string;
  name: string;
}

/**
 * Whether the office wakes the named Chief, and which one, picked in ⚙️ Settings by an admin and kept in
 * .agent-office/chief-wake.json. Off, with nobody named, until someone turns it on.
 */
export class ChiefWake {
  private saved?: ChiefWakeState;
  private path: string;

  constructor(
    dataDir: string,
    private onState: (state: ChiefWakeState) => void,
  ) {
    this.path = path.join(dataDir, 'chief-wake.json');
    this.restore();
  }

  /** On, with a Chief named. */
  get on(): boolean {
    return this.target() !== null;
  }

  /** Who to wake while it's on; null while it's off. */
  target(): WakeTarget | null {
    const s = this.saved;
    return s?.on && s.floor && s.worker ? { floor: s.floor, worker: s.worker, name: s.name ?? s.worker } : null;
  }

  state(): ChiefWakeState {
    return this.saved ? { ...this.saved } : { on: false };
  }

  /** Turns it on for `target`, or off (null). */
  set(target: WakeTarget | null, by: string) {
    this.saved = target ? { on: true, ...target, by, at: Date.now() } : { on: false, by, at: Date.now() };
    this.persist();
    this.onState(this.state());
  }

  private restore() {
    try {
      const s = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<ChiefWakeState>;
      if (typeof s.on !== 'boolean') return;
      const named = typeof s.floor === 'string' && typeof s.worker === 'string';
      this.saved = {
        on: s.on && named,
        ...(named ? { floor: s.floor, worker: s.worker, name: typeof s.name === 'string' ? s.name : s.worker } : {}),
        by: typeof s.by === 'string' ? s.by : 'someone',
        at: typeof s.at === 'number' ? s.at : 0,
      };
    } catch {
      // never set: off
    }
  }

  private persist() {
    try {
      writeFileSync(this.path, JSON.stringify(this.saved ?? {}, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}

/** When the wake after an office start was last sent, on disk: an office that crashes and starts again doesn't repeat it. */
export class StartWakes {
  private path: string;

  constructor(dataDir: string) {
    this.path = path.join(dataDir, 'chief-wake-start.json');
  }

  /** Whether one was sent less than START_WAKE_GAP_MS ago. A time still to come says the clock was set back: it doesn't count. */
  recent(now: number): boolean {
    try {
      const at = (JSON.parse(readFileSync(this.path, 'utf8')) as { at?: unknown }).at;
      return typeof at === 'number' && at <= now && now - at < START_WAKE_GAP_MS;
    } catch {
      return false; // never sent
    }
  }

  /** Notes one, before it's sent. False when that can't be kept: then it isn't sent, or every crash would send it again. */
  note(now: number): boolean {
    try {
      writeFileSync(this.path, JSON.stringify({ at: now }), { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }
}

/** At rest: its turn ended (or it never had one) and nothing holds it. Starting, working, waiting on someone, exited or offline isn't. */
export function atRest(w: WorkerInfo): boolean {
  return (w.status === 'idle' || w.status === 'done') && !w.paused && !w.meeting;
}

const keyOf = (t: WakeTarget) => `${t.floor}/${t.worker}`;

export type WakeVerdict = { wake: true } | { wake: false; why: 'busy' | 'no open work' | 'usage limit' | 'resting' };

/**
 * Whether to wake the Chief `w` now. `restSince`: when the office first saw it at rest this time, or last
 * woke it, whichever is later. Someone typing in its terminal restarts the wait (`lastInput`), so a
 * person half-way through a message is never typed over.
 */
export function shouldWake(w: WorkerInfo, restSince: number, openWork: boolean, limited: boolean, now: number, after = WAKE_AFTER_MS): WakeVerdict {
  if (!atRest(w)) return { wake: false, why: 'busy' };
  if (!openWork) return { wake: false, why: 'no open work' };
  if (limited) return { wake: false, why: 'usage limit' };
  const quietSince = Math.max(restSince, w.lastInput?.at ?? 0);
  if (now - quietSince < after) return { wake: false, why: 'resting' };
  return { wake: true };
}

/** The named Chief's floor, as the waker sees it. */
export interface WakeFloor {
  workers: () => WorkerInfo[];
  /** Whether this floor has work open other than the Chief's own turn (see openWork). */
  openWork: (chief: string) => boolean;
  /** Whether this worker's plan usage holds new turns (unknown or used up). */
  limited: (w: WorkerInfo) => boolean;
  /** Types `text` into worker `id` and submits it, unless `stillMay` says no at the Enter; why it couldn't, or undefined. */
  prompt: (id: string, text: string, stillMay: () => boolean) => string | undefined;
  /** Tells the people on the floor. */
  note: (text: string) => void;
}

export interface WakeDeps {
  /** Who to wake, while it's on (ChiefWake.target). */
  target: () => WakeTarget | null;
  /** A floor of the building by id, while it's open. */
  floor: (id: string) => WakeFloor | undefined;
  /** The office just started: the Chief named now is due its first wake after START_WAKE_MS, unless one was just sent. */
  starts?: Pick<StartWakes, 'recent' | 'note'>;
  now?: () => number;
}

/**
 * Looks at the named Chief once a tick (see tick) and wakes it when it has been at rest for WAKE_AFTER_MS
 * while its own floor has work open. At most once per WAKE_AFTER_MS; only the first wake after an office
 * start comes sooner, after START_WAKE_MS. Nobody else is ever prompted.
 */
export class ChiefWaker {
  /**
   * The named Chief (by floor and id): since when it has been at rest, or was last woken (`at`); how long
   * the wait is now (`wait`); and, after a wake, when that was and how long it had worked by then (`woke`).
   */
  private since?: { key: string; at: number; wait: number; woke?: { at: number; worked: number } };
  /** The Chief (by floor and id) still due its wake after the office's start. */
  private startDue?: string;
  private startedAt: number;
  private timer?: NodeJS.Timeout;
  private now: () => number;

  constructor(private d: WakeDeps) {
    this.now = d.now ?? Date.now;
    this.startedAt = this.now();
    try {
      const target = d.starts && d.target();
      if (target && !d.starts!.recent(this.startedAt)) this.startDue = keyOf(target);
    } catch (err) {
      // It's made while the office starts: the usual wait, then, never an office that doesn't start.
      console.error(`chief wake-up: ${(err as Error).message}`);
    }
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.tick(), WAKE_TICK_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One look. Returns the id of the Chief it woke, if it did (for tests). Never throws: it runs on the office's own timer. */
  tick(): string | undefined {
    try {
      return this.look();
    } catch (err) {
      console.error(`chief wake-up: ${(err as Error).message}`);
      return undefined;
    }
  }

  private look(): string | undefined {
    const target = this.d.target();
    // Switched off, or another Chief named: that one isn't who the office started with.
    if (this.startDue && (!target || keyOf(target) !== this.startDue)) this.startDue = undefined;
    const floor = target ? this.d.floor(target.floor) : undefined;
    const w = target && floor?.workers().find((x) => x.id === target.worker && x.kind === 'agent');
    // Off, nobody named, or the named Chief not at its desk (sent home, its floor closed): everything starts over.
    if (!target || !floor || !w) {
      this.since = undefined;
      return undefined;
    }
    const key = keyOf(target);
    const now = this.now();
    if (this.since?.key !== key) this.since = { key, at: now, wait: WAKE_AFTER_MS };
    const s = this.since;
    // Busy: the wait starts again once it's back at rest (the backoff and the last wake are kept).
    if (!atRest(w)) {
      s.at = Number.POSITIVE_INFINITY;
      return undefined;
    }
    if (s.at === Number.POSITIVE_INFINITY) s.at = now;
    // The last wake led to real work, or someone has typed to it since: back to the first wait at once.
    if (s.woke && ((w.lastInput?.at ?? 0) > s.woke.at || (w.workedMs ?? 0) - s.woke.worked >= QUICK_TURN_MS)) {
      s.woke = undefined;
      s.wait = WAKE_AFTER_MS;
    }
    // A person has typed to it since the start: they have it going again, and get the usual wait to answer it.
    if (w.lastInput && !w.lastInput.worker && w.lastInput.at >= this.startedAt) this.startDue = undefined;
    if (!shouldWake(w, s.at, floor.openWork(w.id), floor.limited(w), now, this.startDue ? START_WAKE_MS : s.wait).wake) return undefined;
    if (this.startDue && !this.d.starts!.note(now)) {
      this.startDue = undefined; // the usual wait, then
      return undefined;
    }
    // Due, and the last wake (if any) led to no real work and nobody typed since (that was reset above): it
    // found nothing to do, so the wait doubles, and this wake waits for that.
    if (s.woke) {
      s.woke = undefined;
      s.wait = Math.min(s.wait * 2, MAX_WAIT_MS);
      if (!shouldWake(w, s.at, true, false, now, s.wait).wake) return undefined;
    }
    const since = s.at;
    // Whether or not the prompt takes, the next try is a whole wait away (after an office start, START_WAKE_MS until one takes).
    s.at = now;
    const typed = w.lastInput?.at;
    const err = floor.prompt(w.id, WAKE_PROMPT, () => {
      // At the Enter: still on for this Chief, nobody typed meanwhile, and it's still at rest.
      const t = this.d.target();
      const still = floor.workers().find((x) => x.id === w.id);
      return t?.floor === target.floor && t.worker === w.id && !!still && still.lastInput?.at === typed && atRest(still);
    });
    if (err) return undefined;
    this.startDue = undefined;
    s.woke = { at: now, worked: w.workedMs ?? 0 };
    floor.note(`⏰ Sent ${w.name} “${WAKE_PROMPT}”: at rest ${Math.round((now - since) / 60_000)} min with work still open on this floor`);
    return w.id;
  }
}

/** Work open on a floor: an open pull request, a queue task not done, or a worker other than the Chief busy. */
export function openWork(pulls: readonly { state: string }[], tasks: readonly { status: string }[], workers: readonly WorkerInfo[], chief: string): boolean {
  if (pulls.some((p) => p.state === 'OPEN' || p.state === 'DRAFT')) return true;
  if (tasks.some((t) => t.status !== 'done')) return true;
  return workers.some((w) => w.kind === 'agent' && w.id !== chief && (w.status === 'working' || w.status === 'needs_input' || w.status === 'starting'));
}
