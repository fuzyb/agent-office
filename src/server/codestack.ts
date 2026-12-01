// The code stack (I9): how much text each floor's repository holds on its main branch, counted on the
// office's machine and sent to every browser for the Commander view's card and the tablets by each
// island's obelisk. Building-wide, made with the late services (office/services.ts): it reads the
// floors' list, and their folders, and nothing else of theirs.
//
// - Counted with read-only git (codestack-git.ts): no network, nothing written to the repository.
// - Checked once a minute: main's commit, read with rev-parse (cheap). Counted again when that moves (a
//   pull request merged and the clone has it), never more than once a minute per floor, and blobs
//   already counted are remembered, so a recount reads only what changed.
// - Each floor keeps a snapshot in its own data (<floor>/.agent-office/code-stack.json): the day, its
//   lines at the start of the day, and the latest count, so "+120 pages today" survives a restart.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CodeStackFloor, CodeStackState } from '../shared/protocol.js';
import { countText, mainCommit } from './codestack-git.js';

/** How often each floor's main commit is looked at. */
export const CHECK_MS = 60_000;
/** The snapshot keeps this many past days, for a history later on. */
const HISTORY_DAYS = 60;

/** A floor, as far as the code stack needs one. */
export interface StackFloor {
  id: string;
  name: string;
  dir: string;
}

/** What a floor's snapshot file holds. */
export interface Snapshot {
  /** The day `start` is for, YYYY-MM-DD on the office's machine. */
  day: string;
  /** Lines at the start of that day. */
  start: number;
  /** The latest count, and the commit it was of. */
  last: number;
  commit?: string;
  /** Each past day's last count, oldest first. */
  history: { day: string; lines: number }[];
}

/** YYYY-MM-DD on the office's machine. */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * A snapshot brought up to `day` with a count of `lines`: a new day starts from the last count of the
 * day before (so the change today is what landed today); the first count ever starts the day at itself.
 */
export function rollSnapshot(snap: Snapshot | null, day: string, lines: number, commit?: string): Snapshot {
  if (!snap) return { day, start: lines, last: lines, commit, history: [] };
  if (snap.day === day) return { ...snap, last: lines, commit };
  const history = [...snap.history, { day: snap.day, lines: snap.last }].slice(-HISTORY_DAYS);
  return { day, start: snap.last, last: lines, commit, history };
}

function readSnapshot(file: string): Snapshot | null {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Partial<Snapshot>;
    if (typeof s.day !== 'string' || typeof s.start !== 'number' || typeof s.last !== 'number') return null;
    return { day: s.day, start: s.start, last: s.last, commit: typeof s.commit === 'string' ? s.commit : undefined, history: Array.isArray(s.history) ? s.history.filter((h) => typeof h?.day === 'string' && typeof h?.lines === 'number') : [] };
  } catch {
    return null;
  }
}

function writeSnapshot(file: string, snap: Snapshot) {
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(snap, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // a full disk or a read-only folder shouldn't take the office down: the count still shows
  }
}

/** Where a floor keeps its snapshot: its own data folder. */
export const snapshotFile = (dir: string) => path.join(dir, '.agent-office', 'code-stack.json');

interface Kept {
  floor: CodeStackFloor;
  cache: Map<string, number | null>;
  snap: Snapshot | null;
  checkedAt: number;
}

export class CodeStack {
  private kept = new Map<string, Kept>();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(
    private floors: () => StackFloor[],
    private emit: (state: CodeStackState) => void,
    private now: () => number = Date.now,
  ) {}

  /** Starts counting: a first count soon after the office opens, then a look every minute. */
  start() {
    const first = setTimeout(() => void this.check(), 3000);
    first.unref?.();
    this.timer = setInterval(() => void this.check(), CHECK_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Every floor's count, in the building's order. */
  state(): CodeStackState {
    const day = dayOf(this.now());
    return {
      day,
      floors: this.floors().map((f) => {
        const k = this.kept.get(f.id);
        if (!k) return { id: f.id, name: f.name, lines: 0, files: 0, todayStart: 0, countedAt: 0 };
        // A day that's started since the last count: its start is that count.
        const todayStart = k.snap && k.snap.day !== day ? k.snap.last : (k.snap?.start ?? k.floor.lines);
        return { ...k.floor, name: f.name, todayStart };
      }),
    };
  }

  /**
   * Looks at every floor's main commit and counts again where it has moved (or where nothing's been
   * counted yet): one look at a time, the floors one after another. Resolves when it's done.
   */
  check(): Promise<void> {
    this.running ??= this.checkAll().finally(() => (this.running = undefined));
    return this.running;
  }

  private async checkAll() {
    const floors = this.floors();
    let changed = false;
    for (const id of this.kept.keys()) if (!floors.some((f) => f.id === id)) this.kept.delete(id);
    for (const f of floors) changed = (await this.checkFloor(f)) || changed;
    if (changed) this.emit(this.state());
  }

  /** Counts `f` again if its main has moved; true if what it shows changed. */
  private async checkFloor(f: StackFloor): Promise<boolean> {
    const now = this.now();
    let k = this.kept.get(f.id);
    if (!k) {
      const snap = readSnapshot(snapshotFile(f.dir));
      k = { floor: { id: f.id, name: f.name, lines: snap?.last ?? 0, files: 0, todayStart: snap?.start ?? 0, countedAt: 0, commit: snap?.commit }, cache: new Map(), snap, checkedAt: 0 };
      this.kept.set(f.id, k);
    }
    if (k.checkedAt && now - k.checkedAt < CHECK_MS - 1000) return false;
    k.checkedAt = now;
    let main: { ref: string; commit: string };
    try {
      main = await mainCommit(f.dir);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (k.floor.error === error) return false;
      k.floor = { ...k.floor, error };
      return true;
    }
    const day = dayOf(now);
    if (main.commit === k.floor.commit && k.floor.countedAt && k.snap?.day === day) return false;
    try {
      const { lines, files } = await countText(f.dir, main.commit, k.cache);
      // Only the blobs this commit has are worth remembering.
      if (k.cache.size > files * 3 + 1000) k.cache = new Map([...k.cache].slice(-files * 2));
      k.snap = rollSnapshot(k.snap, day, lines, main.commit);
      writeSnapshot(snapshotFile(f.dir), k.snap);
      k.floor = { id: f.id, name: f.name, ref: main.ref, commit: main.commit, lines, files, todayStart: k.snap.start, countedAt: this.now() };
      return true;
    } catch (e) {
      k.floor = { ...k.floor, error: `couldn't count it: ${e instanceof Error ? e.message : String(e)}` };
      return true;
    }
  }
}
