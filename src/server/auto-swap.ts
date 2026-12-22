import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AutoSwapState } from '../shared/protocol.js';

/**
 * Auto-swap (⚙️ Settings → *Auto-swap*): the setting, its rules and what's kept on disk. What does the
 * swapping is swap-runner.ts; what it says to the workers is swap-prompts.ts.
 *
 * A Claude session costs more and works worse the longer it gets, and Claude Code compacts it by itself as
 * its window fills. So a worker past a limit hands off and is replaced by a fresh one, with nobody clicking.
 */

export const CHIEF_LIMIT = 250_000;
export const DESK_LIMIT = 200_000;
/** What a limit may be set to: below, a fresh session's own instructions could already be past it (they've been seen to take 60k). */
export const LIMIT_MIN = 100_000;
export const LIMIT_MAX = 900_000;
/** A session is swapped by this share of its window at the latest, whatever the limit: past it, Claude Code compacts it first. */
export const WINDOW_SHARE = 0.8;
const SMALL_WINDOW = 200_000;
const BIG_WINDOW = 1_000_000;

/** A limit as asked for: undefined when it isn't one. */
export const parseLimit = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= LIMIT_MIN && v <= LIMIT_MAX ? v : undefined);

/** Whether auto-swap is on, and its limits: set by an admin, kept in .agent-office/auto-swap.json. Off until then. */
export class AutoSwap {
  private saved: AutoSwapState = { on: false, chiefLimit: CHIEF_LIMIT, deskLimit: DESK_LIMIT };
  private path: string;

  constructor(
    dataDir: string,
    private onState: (state: AutoSwapState) => void,
  ) {
    this.path = path.join(dataDir, 'auto-swap.json');
    try {
      const s = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<AutoSwapState>;
      this.saved = {
        on: s.on === true,
        chiefLimit: parseLimit(s.chiefLimit) ?? CHIEF_LIMIT,
        deskLimit: parseLimit(s.deskLimit) ?? DESK_LIMIT,
        ...(typeof s.by === 'string' && typeof s.at === 'number' ? { by: s.by, at: s.at } : {}),
        ...(s.last && typeof s.last.at === 'number' && typeof s.last.text === 'string' ? { last: { at: s.last.at, ok: s.last.ok === true, text: s.last.text } } : {}),
      };
    } catch {
      // never set: off
    }
  }

  state(): AutoSwapState {
    return { ...this.saved };
  }

  set(change: { on?: boolean; chiefLimit?: number; deskLimit?: number }, by: string) {
    this.keep({ ...change, by, at: Date.now() });
  }

  /** How a swap went, to show under the setting. */
  note(ok: boolean, text: string, at: number) {
    this.keep({ last: { at, ok, text } });
  }

  private keep(change: Partial<AutoSwapState>) {
    this.saved = { ...this.saved, ...change };
    try {
      writeFileSync(this.path, JSON.stringify(this.saved, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
    this.onState(this.state());
  }
}

/**
 * The context window of a session whose hooks haven't said: by its model, and 200k for one not known to have
 * more, since guessing low only swaps early while guessing high never swaps. `small`: Claude Code is told to
 * keep to 200k (CLAUDE_CODE_DISABLE_1M_CONTEXT). A turn bigger than that settles it.
 */
export function windowOf(model: string | undefined, tokens: number, small = false): number {
  if (tokens > SMALL_WINDOW) return BIG_WINDOW;
  if (small || !model) return SMALL_WINDOW;
  const m = /claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(model);
  if (!m) return SMALL_WINDOW;
  const version = Number(m[2]) + Number(m[3] ?? 0) / 100;
  const from: Record<string, number> = { fable: 5, mythos: 5, opus: 4.07, sonnet: 5, haiku: 5.05 };
  return /\[1m\]/i.test(model) || version >= (from[m[1]] ?? Infinity) ? BIG_WINDOW : SMALL_WINDOW;
}

/** How long a session may get: the limit, or WINDOW_SHARE of its own window when that's less. */
export const swapAt = (limit: number, window: number): number => Math.min(limit, Math.floor(window * WINDOW_SHARE));

/** A swap under way, as it's kept on disk so a restart in the middle of one can put things right. */
export interface OpenSwap {
  kind: 'chief' | 'desk';
  floor: string;
  old: string;
  name: string;
  /** The fresh worker, once it's hired. */
  fresh?: string;
  /** The old one is a Chief that stopped and couldn't be started again (chief-rescue.ts). */
  dead?: true;
}

/** A fresh worker that hasn't been told to start yet (someone was typing to it, say). */
export interface PendingStart {
  worker: string;
  floor: string;
  kind: 'chief' | 'desk';
  /** Whom it took over from. */
  name: string;
  dead?: true;
  /** What a stopped Chief left on no remote, and where. */
  kept?: { work: string; path: string; branch: string };
}

/** A worker that isn't to be swapped yet: it was kept, or it has just taken over. */
export interface Rest {
  at: number;
  until: number;
  /** How many replacements in a row didn't work out (see MAX_MISSES). */
  misses: number;
}

/** A Chief that has stopped, as it's kept on disk: how often the office has tried, and not before when it tries again. */
export interface SavedRescue {
  floor: string;
  worker: string;
  tries: number;
  next: number;
  /** The notice has gone out. */
  told?: true;
  /** Its conversation couldn't be resumed, and what runs now knows nothing. */
  blank?: true;
  /** When the office stopped trying. */
  gaveUp?: number;
}

/** One line of the swap log. Ids, names, numbers and the office's own words: never what a worker wrote. */
export interface SwapLine {
  /** The last four are a stopped Chief's: being started again, answering again, neither that nor replacing it worked, or a person stopped it. */
  event: 'started' | 'hired' | 'swapped' | 'kept' | 'resuming' | 'resumed' | 'failed' | 'left';
  kind: 'chief' | 'desk';
  floor: string;
  old: { id: string; name: string };
  fresh?: { id: string; name: string };
  /** Why it was swapped: its size, a compaction, or its merged pull request. */
  why: string;
  tokens: number;
  limit: number;
  window: number;
  /** Why the old one was kept, or what became of a stopped Chief. */
  reason?: string;
}

/** What the swaps leave on disk: the log (auto-swap-log.jsonl), the ones under way, when a Chief's last began, and a stopped Chief's tries (auto-swap-run.json). */
export class SwapRecord {
  chiefAt = 0;
  /** When a stopped Chief's replacement was last hired. */
  deadAt = 0;
  rescue?: SavedRescue;
  starts: PendingStart[] = [];
  /** By worker id. */
  rests: Record<string, Rest> = {};
  open: OpenSwap[] = [];
  private run: string;
  private file: string;

  constructor(dataDir: string) {
    this.run = path.join(dataDir, 'auto-swap-run.json');
    this.file = path.join(dataDir, 'auto-swap-log.jsonl');
    try {
      const s = JSON.parse(readFileSync(this.run, 'utf8')) as { chiefAt?: unknown; deadAt?: unknown; open?: unknown; rescue?: Partial<SavedRescue>; starts?: unknown; rests?: Record<string, Partial<Rest>> };
      if (typeof s.chiefAt === 'number') this.chiefAt = s.chiefAt;
      if (typeof s.deadAt === 'number') this.deadAt = s.deadAt;
      const r = s.rescue;
      if (typeof r?.floor === 'string' && typeof r.worker === 'string' && Number.isSafeInteger(r.tries) && r.tries! >= 0 && typeof r.next === 'number') {
        this.rescue = { floor: r.floor, worker: r.worker, tries: r.tries!, next: r.next, ...(r.told === true ? { told: true } : {}), ...(r.blank === true ? { blank: true } : {}), ...(typeof r.gaveUp === 'number' ? { gaveUp: r.gaveUp } : {}) };
      }
      if (Array.isArray(s.starts)) this.starts = s.starts.filter((x) => (x?.kind === 'chief' || x?.kind === 'desk') && [x.worker, x.floor, x.name, ...(x.kept === undefined ? [] : [x.kept?.work, x.kept?.path, x.kept?.branch])].every((v) => typeof v === 'string'));
      for (const [id, x] of Object.entries(s.rests ?? {})) if ([x?.at, x?.until, x?.misses].every((n) => typeof n === 'number')) this.rests[id] = x as Rest;
      if (Array.isArray(s.open)) this.open = s.open.filter((o) => (o?.kind === 'chief' || o?.kind === 'desk') && [o.floor, o.old, o.name].every((v) => typeof v === 'string'));
    } catch {
      // no swap yet
    }
  }

  save(open: OpenSwap[], chiefAt = this.chiefAt, starts = this.starts) {
    this.open = open;
    this.starts = starts;
    this.chiefAt = chiefAt;
    this.write();
  }

  keepRescue(rescue: SavedRescue | undefined) {
    this.rescue = rescue;
    this.write();
  }

  private write() {
    const { chiefAt, deadAt, open, rescue, starts, rests } = this;
    try {
      writeFileSync(this.run, JSON.stringify({ chiefAt, deadAt, open, rescue, starts, rests }), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }

  log(line: SwapLine, at: number) {
    try {
      appendFileSync(this.file, `${JSON.stringify({ at: new Date(at).toISOString(), ...line })}\n`, { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
