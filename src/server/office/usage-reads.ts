// Whose plan usage the office reads for itself, with nobody's page open: while the chief wake-up or auto-swap
// is on, the plans its workers run on. Both hold a worker whose usage is unknown or used up (usage-held.ts), so
// without this a restarted office waits until someone opens it. With both off, nothing here reads anything.
//
// It adds no way of reading: it's the readers behind the ⏳ meter (limits.ts, codex-limits.ts), which poll while
// they're wanted. An account's reading still goes only to that account's own browsers.
import type { PlanLimitsReader } from '../limits.js';
import type { Ctx } from './context.js';

/** How often the office looks at whose usage it needs: a worker hired, a sign-in changed, a switch turned. */
export const READS_TICK_MS = 30_000;

/** Whether the office starts turns by itself, and so has to know the usage with no page open. */
export const readsUsage = (ctx: Pick<Ctx, 'chiefWake' | 'autoSwap'>): boolean => ctx.chiefWake.on || ctx.autoSwap.state().on;

export interface UsageNeeds {
  /** The office's own Claude plan. */
  office: boolean;
  /** The office's Codex plan. */
  codex: boolean;
  /** Accounts with a Claude sign-in of their own that a worker runs on. */
  accounts: Set<string>;
}

/** Whose usage the office needs now. */
export function usageNeeds(ctx: Pick<Ctx, 'chiefWake' | 'autoSwap' | 'floors' | 'accounts' | 'signins'>): UsageNeeds {
  const needs: UsageNeeds = { office: false, codex: false, accounts: new Set() };
  if (!readsUsage(ctx)) return needs;
  for (const f of ctx.floors.values()) {
    for (const w of f.workers.list()) {
      if (w.kind !== 'agent') continue;
      const owner = f.workers.ownerOf(w.id);
      if (w.provider === 'codex') needs.codex ||= !owner;
      if (w.provider !== 'claude') continue;
      if (!owner) needs.office = true;
      // An account that's gone has no sign-in left to read: its worker's usage stays unknown.
      else if (!ctx.accounts.get(owner)) continue;
      else if (ctx.signins.claudeKey(owner) === undefined) needs.office = true;
      else needs.accounts.add(owner);
    }
  }
  return needs;
}

type AccountReaders = Ctx['accountLimits'];

/** The reader for `id`'s own Claude sign-in, made afresh when that sign-in changed; undefined while it's on the office's. */
export function accountReader(readers: AccountReaders, id: string, key: string | undefined, make: () => PlanLimitsReader): PlanLimitsReader | undefined {
  if (!key) return undefined;
  let a = readers.get(id);
  if (a?.key !== key) {
    a?.reader.close();
    a = { key, reader: make() };
    readers.set(id, a);
  }
  return a.reader;
}

/** Keeps a reader going for everyone in usageNeeds, from the office's start. Returns what stops it. */
export function startUsageReads(ctx: Ctx): () => void {
  /** Read for the office since the last look. One newly needed is read now, not at its next poll. */
  let had = new Set<object>();
  /** It runs on the office's own timer: a failure is logged, never takes the office down, and stops nobody else's reads. */
  const guarded = (go: () => void) => {
    try {
      go();
    } catch (err) {
      console.error(`usage reads: ${(err as Error).message}`);
    }
  };
  const look = () => guarded(() => {
    const needs = usageNeeds(ctx);
    const now = new Set<object>();
    const keep = (reader: { refresh(): void } | undefined) => {
      if (!reader) return;
      now.add(reader);
      if (!had.has(reader)) reader.refresh();
    };
    if (needs.office) keep(ctx.limits);
    if (needs.codex) keep(ctx.codexLimits);
    for (const id of needs.accounts) guarded(() => keep(ctx.accountLimitsOf(id)));
    had = now;
  });
  look();
  const timer = setInterval(look, READS_TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
