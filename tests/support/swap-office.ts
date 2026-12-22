// A fake office for auto-swap's tests (swap-runner.test.ts, chief-rescue.test.ts): one floor, fake workers, a
// hand-turned clock, and a real record on disk.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SwapRecord } from '../../src/server/auto-swap.js';
import type { WakeTarget } from '../../src/server/chief-wake.js';
import type { SessionTail } from '../../src/server/session-tail.js';
import { SWAP_TICK_MS, SwapRunner, type SwapFloor } from '../../src/server/swap-runner.js';
import type { AutoSwapState, WorkerInfo } from '../../src/shared/protocol.js';

export const MIN = 60_000;
export const T0 = 1_700_000_000_000;
export const SMALL = 200_000;
export const BIG = 1_000_000;

export type Fake = WorkerInfo & { tokens: number; window?: number; model?: string; compactAt?: number; compactedAt?: number; said?: { text: string; at: number }; unsaved?: string; merged?: boolean; blocked?: boolean; forgotAt?: number; turnAt?: number };

export function worker(id: string, tokens = 10_000, more: Partial<Fake> = {}): Fake {
  return { id, kind: 'agent', provider: 'claude', model: 'opus', deskId: 'desk-1', name: id, color: '#fff', status: 'done', acked: false, createdBy: 'test', createdAt: 0, cols: 80, rows: 24, viewers: [], prompt: `Brief of ${id}`, sessionId: `session-${id}`, tokens, window: BIG, ...more } as Fake;
}

/** An office with one floor of fake workers, a hand-turned clock and a real record on disk. */
export function office(t: { after(fn: () => void): void }, workers: Fake[], opts: { chief?: string | null; dir?: string; set?: Partial<AutoSwapState> } = {}) {
  const dir = opts.dir ?? mkdtempSync(path.join(tmpdir(), 'auto-swap-'));
  if (!opts.dir) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const chiefId = opts.chief === undefined ? 'chief' : opts.chief;
  const o = {
    dir,
    now: T0,
    workers,
    set: { on: true, chiefLimit: 250_000, deskLimit: 200_000, at: 0, ...opts.set } as AutoSwapState,
    chief: (chiefId === null ? null : { floor: 'f', worker: chiefId, name: chiefId }) as WakeTarget | null,
    /** Everything that happened, in order. */
    did: [] as string[],
    typed: [] as { id: string; text: string; stillMay: () => boolean }[],
    hires: [] as { old: string; prompt: string }[],
    notes: [] as string[],
    outcomes: [] as { ok: boolean; text: string }[],
    full: undefined as string | undefined,
    limited: false,
    pinned: undefined as string | undefined,
    refuseHire: undefined as string | undefined,
    /** Why a prompt can't be typed, if it can't. */
    prompt: undefined as ((id: string) => string | undefined) | undefined,
    openWork: true,
    /** What was resumed, and what becomes of it: it takes a turn, unless a test says otherwise. */
    resumed: [] as { id: string; prompt: string }[],
    onResume: ((w) => void Object.assign(w, { status: 'working' })) as (w: Fake) => string | undefined | void,
    alerts: [] as string[],
    /** The same, as the team's channel outside the office gets them. */
    away: [] as string[],
    /** A worker's process ends. */
    stops(id: string, exitCode: number | undefined = 1) {
      Object.assign(o.get(id), { status: 'exited', exitCode, exitedAt: o.now });
    },
    /** Runs while a worktree is being looked at, which takes a while. */
    meanwhile: undefined as (() => void) | undefined,
    get: (id: string) => o.workers.find((w) => w.id === id)!,
    /** A worker ends its turn with these words. */
    says(id: string, text: string) {
      Object.assign(o.get(id), { said: { text, at: o.now }, status: 'done' });
    },
    log: () => (existsSync(path.join(dir, 'auto-swap-log.jsonl')) ? readFileSync(path.join(dir, 'auto-swap-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    events: () => o.log().map((l) => l.event as string),
    last: (id: string) => o.typed.filter((x) => x.id === id).at(-1)?.text ?? '',
    asked: () => o.typed.filter((x) => /about to replace you/.test(x.text)).map((x) => x.id),
    async run(ms: number) {
      for (let t = 0; t < ms; t += SWAP_TICK_MS) {
        o.now += SWAP_TICK_MS;
        await o.runner.tick();
      }
    },
    runner: undefined as unknown as SwapRunner,
  };
  const floor: SwapFloor = {
    workers: () => o.workers,
    tail: async (id): Promise<SessionTail | undefined> => {
      const w = o.get(id);
      return w && { tokens: w.tokens, model: 'claude-opus-5-5', ...(w.turnAt ? { turnAt: w.turnAt } : {}), ...(w.compactedAt ? { compactedAt: w.compactedAt } : {}), ...(w.said ? { reply: w.said } : {}) };
    },
    context: (id) => ({ window: o.get(id)?.window, compactAt: o.get(id)?.compactAt, blocked: o.get(id)?.blocked, forgotAt: o.get(id)?.forgotAt }),
    openWork: () => o.openWork,
    resume: (id, prompt) => {
      o.resumed.push({ id, prompt });
      o.did.push(`resume ${id}`);
      Object.assign(o.get(id), { status: 'starting', exitCode: undefined, exitedAt: undefined });
      return o.onResume(o.get(id)) || undefined;
    },
    pinned: () => o.pinned,
    landed: (w) => !!(w as Fake).merged,
    unsaved: async (w) => {
      await null;
      o.meanwhile?.();
      return (w as Fake).unsaved ?? '';
    },
    limited: () => o.limited,
    full: () => o.full,
    prompt: (id, text, stillMay) => {
      const no = o.prompt?.(id);
      if (no) return no;
      o.typed.push({ id, text, stillMay });
      o.did.push(`prompt ${id}`);
      return undefined;
    },
    hire: async (old, prompt, stillMay) => {
      await null;
      o.meanwhile?.();
      if (!stillMay()) return 'something changed meanwhile';
      if (o.refuseHire) return o.refuseHire;
      const fresh = worker(`${old.id}-2`, 0, { status: 'working', name: `${old.name} 2`, prompt, model: old.model });
      o.workers.push(fresh);
      o.hires.push({ old: old.id, prompt });
      o.did.push(`hire ${fresh.id}`);
      return fresh;
    },
    inherit: (old, fresh) => void o.did.push(`inherit ${old.id} ${fresh}`),
    home: async (id) => {
      o.workers = o.workers.filter((w) => w.id !== id);
      o.did.push(`home ${id}`);
    },
    note: (text) => void o.notes.push(text),
    alert: (text, away) => {
      o.alerts.push(text);
      o.away.push(away);
    },
  };
  o.runner = new SwapRunner({
    setting: () => o.set,
    chief: () => o.chief,
    moveChief: (to) => {
      o.chief = to;
      o.did.push(`wake ${to.worker}`);
    },
    floors: () => ['f'],
    floor: (id) => (id === 'f' ? floor : undefined),
    record: new SwapRecord(dir),
    outcome: (ok, text) => void o.outcomes.push({ ok, text }),
    now: () => o.now,
  });
  return o;
}
