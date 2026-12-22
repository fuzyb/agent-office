// The two read-only facts Icathos's observer asks a floor's workers for (owner decisions E and F,
// fuzyb/ai-operations-hq#26 7331868919), kept out of the manager: a worker's last reply, from its own
// session transcript under its OWN config folder (last-message.ts), and the definition-of-done
// checklist in its own handoff (handoff-checklist.ts). Read only when the observer asks (while an
// Icathos reader watches), never stored on the worker or sent to the floor, and cached: a transcript
// is re-read only when it changed, a checklist looked up at most every CHECKLIST_TTL_MS per worker.
//
// No sign-in is touched on this path. A worker's config folders are recorded ONCE, when the manager
// launches it (`launched`, from the environment it has just built, an account's own sign-ins already
// in place): only CLAUDE_CONFIG_DIR, HOME and USERPROFILE are kept, never a token. The reads use only
// that record. A worker the office didn't launch in this run (picked back up after a restart) has no
// record: an office worker then uses the office's own environment (no account sign-in exists for it);
// an account's worker reads nothing until it is launched again.

import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { WorkerInfo } from '../../shared/protocol.js';
import { childEnv } from './env.js';
import { readChecklist, taskIdOf, type Checklist } from './handoff-checklist.js';
import { readLastSaid, type LastSaid, type TranscriptRef } from './last-message.js';
import type { Worker } from './types.js';

/** How often a worker's handoff checklist is looked up again, at most. */
export const CHECKLIST_TTL_MS = 30_000;

/** The only parts of a worker's environment the reads ever keep: where its config folders are. */
export interface Homes {
  CLAUDE_CONFIG_DIR?: string;
  HOME?: string;
  USERPROFILE?: string;
}

const HOME_KEYS = ['CLAUDE_CONFIG_DIR', 'HOME', 'USERPROFILE'] as const;

/** Just the three folder variables, as plain strings; nothing else from `env` is kept. */
export function pickHomes(env: Record<string, string | undefined>): Homes {
  const out: Homes = {};
  for (const k of HOME_KEYS) if (typeof env[k] === 'string' && env[k]) out[k] = String(env[k]);
  return out;
}

export interface IcathosReadsDeps {
  /** The manager's own record of a worker (read only). */
  worker(id: string): Worker | undefined;
  /** Where the worker works: its worktree, workspace or the project. */
  cwd(info: WorkerInfo): string;
  /** The office's own environment (default: what workers start from, before any account's sign-ins). */
  officeEnv?(): Record<string, string | undefined>;
}

/** The worker's own Claude config folders: CLAUDE_CONFIG_DIR when set, else ~/.claude (as Claude Code finds it). */
export function claudeHomes(env: Homes): string[] {
  if (env.CLAUDE_CONFIG_DIR) return [path.resolve(env.CLAUDE_CONFIG_DIR)];
  const homes = [homedir(), env.HOME, env.USERPROFILE].filter((h): h is string => !!h).map((h) => path.resolve(h, '.claude'));
  return [...new Set(homes)];
}

export class IcathosReads {
  private said = new Map<string, { key: string; value: LastSaid | null }>();
  private lists = new Map<string, { at: number; value: Checklist | null }>();
  /** Each launched worker's config folders, as recorded at its launch (see `launched`). */
  private homes = new Map<string, Homes>();

  constructor(private readonly deps: IcathosReadsDeps, private readonly now: () => number = Date.now) {}

  /** The manager, launching a worker: keep where its config folders are (only those three variables). */
  launched(id: string, env: Record<string, string | undefined>): void {
    this.homes.set(id, pickHomes(env));
    this.said.delete(id);
  }

  /** The folders recorded for `id` (for tests: proof that nothing else was kept). */
  homesOf(id: string): Homes | undefined {
    const h = this.homes.get(id);
    return h && { ...h };
  }

  /** The worker's last reply from its own transcript, or null (another file, unreadable, or none yet). */
  lastSaid(id: string): LastSaid | null {
    const w = this.deps.worker(id);
    if (!w) {
      this.said.delete(id);
      this.homes.delete(id);
    }
    if (!w || w.info.kind !== 'agent' || !w.info.sessionId) return null;
    const refs = this.refs(w);
    if (!refs.length) return null;
    let key: string;
    try {
      const st = statSync(refs[0].file);
      key = `${refs[0].file}:${st.size}:${st.mtimeMs}:${refs.map((r) => r.home).join('|')}`;
    } catch {
      return null;
    }
    const hit = this.said.get(id);
    if (hit?.key === key) return hit.value;
    let value: LastSaid | null = null;
    for (const ref of refs) if ((value = readLastSaid(ref))) break;
    this.said.set(id, { key, value });
    return value;
  }

  /** For auto-swap (auto-swap.ts): where a Claude worker's own session log is, and what its hooks said of its context. */
  session(id: string): { refs: TranscriptRef[]; window?: number; compactAt?: number; blocked?: boolean; forgotAt?: number } {
    const w = this.deps.worker(id);
    if (!w || w.info.kind !== 'agent' || w.info.provider !== 'claude' || !w.info.sessionId) return { refs: [] };
    return { refs: this.refs(w), window: w.tracker.window, compactAt: w.tracker.compactAt, ...(w.bootBlocked ? { blocked: true } : {}), ...(w.forgotAt ? { forgotAt: w.forgotAt } : {}) };
  }

  /** The definition-of-done checklist in the worker's own handoff, ticked out of total, or null. */
  checklist(id: string): Checklist | null {
    const w = this.deps.worker(id);
    if (!w) this.lists.delete(id);
    if (!w || w.info.kind !== 'agent') return null;
    const at = this.now();
    const hit = this.lists.get(id);
    if (hit && at - hit.at < CHECKLIST_TTL_MS) return hit.value;
    const value = readChecklist(this.deps.cwd(w.info), w.info.createdAt, taskIdOf(w.info.prompt));
    this.lists.set(id, { at, value });
    return value;
  }

  /** Its recorded folders; else, for an office worker only, the office's own; an account's worker without a record: none. */
  private foldersOf(w: Worker): Homes | null {
    const recorded = this.homes.get(w.info.id);
    if (recorded) return recorded;
    return w.owner ? null : pickHomes((this.deps.officeEnv ?? childEnv)());
  }

  /** Where this worker's own transcript may be: its file, its session and each config folder of its own. */
  private refs(w: Worker): TranscriptRef[] {
    const sessionId = w.info.sessionId!;
    if (w.info.provider === 'claude' && w.tracker.transcript) {
      const homes = this.foldersOf(w);
      if (!homes) return [];
      const file = w.tracker.transcript;
      return claudeHomes(homes).map((home) => ({ provider: 'claude', file, sessionId, home }));
    }
    if (w.info.provider === 'codex') {
      const s = w.state as { transcript?: string; home?: string } | undefined;
      if (s?.transcript && s.home) return [{ provider: 'codex', file: s.transcript, sessionId, home: s.home }];
    }
    return [];
  }
}
