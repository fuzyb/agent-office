import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ChiefWakeState, WorkerInfo } from '../shared/protocol.js';

/**
 * The chief wake-up (⚙️ Settings → *Wake an idle Chief*): a Chief that has come to rest while its floor
 * still has work open is sent WAKE_PROMPT, so a round that ends doesn't leave the office waiting for
 * someone to type "continue". A Chief is an agent hired as chief of staff or engineering chief.
 *
 * Why the office does it, not the Chief: a Claude Code session's own cron (CronCreate) is session-only,
 * expires after 7 days and dies with the process, which every office restart on Windows ends.
 */

/** What a Chief at rest is sent. */
export const WAKE_PROMPT = 'Read issue #26 and continue';
/** How long a Chief has been at rest, with nobody typing to it, before it's woken: inside the 10–15 minutes asked for, with the tick. */
export const WAKE_AFTER_MS = 12 * 60_000;
/** How often the office looks. A wake lands between WAKE_AFTER_MS and WAKE_AFTER_MS plus this. */
export const WAKE_TICK_MS = 60_000;

/**
 * Whether the office wakes an idle Chief, picked in ⚙️ Settings by anyone and kept in
 * .agent-office/chief-wake.json. The same on every floor; off until someone turns it on.
 */
export class ChiefWake {
  private saved?: Required<ChiefWakeState>;
  private path: string;

  constructor(
    dataDir: string,
    private onState: (state: ChiefWakeState) => void,
  ) {
    this.path = path.join(dataDir, 'chief-wake.json');
    this.restore();
  }

  get on(): boolean {
    return this.saved?.on ?? false;
  }

  state(): ChiefWakeState {
    return this.saved ? { ...this.saved } : { on: false };
  }

  set(on: boolean, by: string) {
    this.saved = { on, by, at: Date.now() };
    this.persist();
    this.onState(this.state());
  }

  private restore() {
    try {
      const s = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<ChiefWakeState>;
      if (typeof s.on === 'boolean') this.saved = { on: s.on, by: typeof s.by === 'string' ? s.by : 'someone', at: typeof s.at === 'number' ? s.at : 0 };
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

/**
 * A floor's Chiefs: agents hired as chief of staff or engineering chief. Like the owner inbox's, this only
 * picks who is sent the wake prompt, never what anyone may do (tests/worker-role-label.test.ts lists it).
 */
export function chiefsOf(workers: readonly WorkerInfo[]): WorkerInfo[] {
  return workers.filter((w) => w.kind === 'agent' && (w.role === 'chief-of-staff' || w.role === 'engineering-chief'));
}

/** At rest: its turn ended (or it never had one) and nothing holds it. Starting, working, waiting on someone, exited or offline isn't. */
export function atRest(w: WorkerInfo): boolean {
  return (w.status === 'idle' || w.status === 'done') && !w.paused && !w.meeting;
}

export type WakeVerdict = { wake: true } | { wake: false; why: 'busy' | 'no open work' | 'usage limit' | 'resting' };

/**
 * Whether to wake Chief `w` now. `restSince`: when the office first saw it at rest this time, or last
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

/** One floor, as the waker sees it. */
export interface WakeFloor {
  id: string;
  workers: () => WorkerInfo[];
  /** Whether the floor has work open: a pull request, a queue task, or another worker busy (see openWork). */
  openWork: () => boolean;
  /** Whether this worker's plan usage holds new turns (unknown or used up). */
  limited: (w: WorkerInfo) => boolean;
  /** Types `text` into worker `id` and submits it, unless `stillMay` says no at the Enter; why it couldn't, or undefined. */
  prompt: (id: string, text: string, stillMay: () => boolean) => string | undefined;
  /** Tells the people on the floor. */
  note: (text: string) => void;
}

export interface WakeDeps {
  on: () => boolean;
  floors: () => Iterable<WakeFloor>;
  now?: () => number;
}

/**
 * Looks at every floor's Chiefs once a tick (see tick) and wakes the ones that have been at rest for
 * WAKE_AFTER_MS while their floor has work open. Each Chief is woken at most once per WAKE_AFTER_MS.
 */
export class ChiefWaker {
  /** By floor and worker id: since when the Chief has been at rest, or was last woken. */
  private since = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private now: () => number;

  constructor(private d: WakeDeps) {
    this.now = d.now ?? Date.now;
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

  /** One look at every floor. Returns the ids of the Chiefs it woke (for tests). */
  tick(): string[] {
    const woke: string[] = [];
    if (!this.d.on()) {
      // Turned off: start every wait over when it's turned back on.
      this.since.clear();
      return woke;
    }
    const now = this.now();
    const seen = new Set<string>();
    for (const floor of this.d.floors()) {
      for (const w of chiefsOf(floor.workers())) {
        const key = `${floor.id}/${w.id}`;
        seen.add(key);
        if (!atRest(w)) {
          this.since.delete(key);
          continue;
        }
        const since = this.since.get(key) ?? now;
        this.since.set(key, since);
        if (!shouldWake(w, since, floor.openWork(), floor.limited(w), now).wake) continue;
        // Whether or not the prompt takes, the next try is a whole wait away.
        this.since.set(key, now);
        const typed = w.lastInput?.at;
        const err = floor.prompt(w.id, WAKE_PROMPT, () => this.d.on() && floor.workers().find((x) => x.id === w.id)?.lastInput?.at === typed);
        if (err) continue;
        woke.push(w.id);
        floor.note(`⏰ Woke ${w.name}: at rest ${Math.round((now - since) / 60_000)} min with work still open`);
      }
    }
    for (const key of [...this.since.keys()]) if (!seen.has(key)) this.since.delete(key);
    return woke;
  }
}

/** Work open on a floor: an open pull request, a queue task not done, or a worker other than the Chiefs busy. */
export function openWork(pulls: readonly { state: string }[], tasks: readonly { status: string }[], workers: readonly WorkerInfo[]): boolean {
  if (pulls.some((p) => p.state === 'OPEN' || p.state === 'DRAFT')) return true;
  if (tasks.some((t) => t.status !== 'done')) return true;
  const chiefs = new Set(chiefsOf(workers).map((w) => w.id));
  return workers.some((w) => w.kind === 'agent' && !chiefs.has(w.id) && (w.status === 'working' || w.status === 'needs_input' || w.status === 'starting'));
}
