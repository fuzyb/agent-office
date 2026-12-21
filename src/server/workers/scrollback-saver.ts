/**
 * The every-15-seconds scrollback save (manager.ts), without stalling the office.
 *
 * It used to serialize every changed terminal and write it with writeFileSync in one go, on the main
 * thread. With 18 busy desks on a loaded Windows machine one such pass measured 0.6 to 3 s, every
 * 15 s, and the office answered nothing meanwhile: not the page, not the workers' hooks (whose curl
 * gives up after 3 s, leaving sockets in CLOSE_WAIT), not the office-workers tools. Now one worker is
 * saved per turn of the event loop and the write doesn't block, so a pass holds the office for one
 * terminal's serialize at most, and anything waiting is answered between workers.
 */

/** What a pass needs of a worker: its id, and whether its terminal changed since it was last saved. */
export interface Savable {
  readonly info: { readonly id: string };
  unsaved?: boolean;
}

export interface SaverDeps<W extends Savable> {
  /** What to keep of its terminal now, or undefined to skip it (no terminal, or it has left). */
  tail(w: W): string | undefined;
  /** Writes it without blocking the office; rejects when it couldn't. */
  write(id: string, data: string): Promise<void>;
  /** Hands the event loop back before the next worker. Default: a macrotask (setImmediate), so sockets and timers run. */
  nextTurn?: () => Promise<void>;
}

export const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class ScrollbackSaver<W extends Savable> {
  private running = false;
  /** The worker whose write is in flight right now, if any. */
  private inFlight?: string;

  constructor(private d: SaverDeps<W>) {}

  /** Whether a pass is under way (the next timer tick then skips, rather than starting a second one). */
  get busy(): boolean {
    return this.running;
  }

  /**
   * Whether this worker's write is in flight. Its `unsaved` was cleared when the write started, so the
   * office's shutdown asks this too and saves it synchronously: the write might not finish before the
   * process exits (and the store makes the newer synchronous save win, see ScrollbackStore.saveAsync).
   */
  writing(id: string): boolean {
    return this.inFlight === id;
  }

  /**
   * Saves every worker whose terminal changed, one per turn of the event loop. A write that fails
   * leaves the worker marked unsaved, for the next pass. Says how many it saved.
   */
  async pass(workers: Iterable<W>): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let saved = 0;
    try {
      for (const w of [...workers]) {
        if (!w.unsaved) continue;
        const data = this.d.tail(w);
        if (data === undefined) continue;
        // Cleared before the write: output that arrives while it's being written marks it again.
        w.unsaved = false;
        this.inFlight = w.info.id;
        try {
          await this.d.write(w.info.id, data);
          saved++;
        } catch {
          w.unsaved = true;
        } finally {
          this.inFlight = undefined;
        }
        await (this.d.nextTurn ?? nextTurn)();
      }
    } finally {
      this.running = false;
    }
    return saved;
  }
}
