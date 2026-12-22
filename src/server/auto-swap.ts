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
/** What a limit may be set to: below, a fresh session's own instructions could already be past it. */
export const LIMIT_MIN = 50_000;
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
}

/** One line of the swap log. Ids, names, numbers and the office's own words: never what a worker wrote. */
export interface SwapLine {
  event: 'started' | 'hired' | 'swapped' | 'kept';
  kind: 'chief' | 'desk';
  floor: string;
  old: { id: string; name: string };
  fresh?: { id: string; name: string };
  /** Why it was swapped: its size, a compaction, or its merged pull request. */
  why: string;
  tokens: number;
  limit: number;
  window: number;
  /** Why the old one was kept. */
  reason?: string;
}

/** What the swaps leave on disk: the log (auto-swap-log.jsonl), the ones under way and when a Chief's last began (auto-swap-run.json). */
export class SwapRecord {
  chiefAt = 0;
  open: OpenSwap[] = [];
  private run: string;
  private file: string;

  constructor(dataDir: string) {
    this.run = path.join(dataDir, 'auto-swap-run.json');
    this.file = path.join(dataDir, 'auto-swap-log.jsonl');
    try {
      const s = JSON.parse(readFileSync(this.run, 'utf8')) as { chiefAt?: unknown; open?: unknown };
      if (typeof s.chiefAt === 'number') this.chiefAt = s.chiefAt;
      if (Array.isArray(s.open)) this.open = s.open.filter((o) => (o?.kind === 'chief' || o?.kind === 'desk') && [o.floor, o.old, o.name].every((v) => typeof v === 'string'));
    } catch {
      // no swap yet
    }
  }

  save(open: OpenSwap[], chiefAt = this.chiefAt) {
    this.open = open;
    this.chiefAt = chiefAt;
    try {
      writeFileSync(this.run, JSON.stringify({ chiefAt, open }), { mode: 0o600 });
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
