// The two read-only facts Icathos's observer asks a floor's workers for (owner decisions E and F,
// fuzyb/ai-operations-hq#26 7331868919), kept out of the manager: a worker's last reply, from its own
// session transcript under its OWN config folder (last-message.ts), and the definition-of-done
// checklist in its own handoff (handoff-checklist.ts). Read only when the observer asks (while an
// Icathos reader watches), never stored on the worker or sent to the floor, and cached: a transcript
// is re-read only when it changed, a checklist looked up at most every CHECKLIST_TTL_MS per worker.

import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { WorkerInfo } from '../../shared/protocol.js';
import { readChecklist, taskIdOf, type Checklist } from './handoff-checklist.js';
import { readLastSaid, type LastSaid, type TranscriptRef } from './last-message.js';
import type { Worker } from './types.js';

/** How often a worker's handoff checklist is looked up again, at most. */
export const CHECKLIST_TTL_MS = 30_000;

export interface IcathosReadsDeps {
  /** The manager's own record of a worker (read only). */
  worker(id: string): Worker | undefined;
  /** Where the worker works: its worktree, workspace or the project. */
  cwd(info: WorkerInfo): string;
  /** The environment its CLI runs with: the office's, or the hiring account's own sign-ins in place. */
  env(owner: string | undefined): Record<string, string>;
}

/** The worker's own Claude config folders: CLAUDE_CONFIG_DIR when set, else ~/.claude (as Claude Code finds it). */
export function claudeHomes(env: Record<string, string | undefined>): string[] {
  if (env.CLAUDE_CONFIG_DIR) return [path.resolve(env.CLAUDE_CONFIG_DIR)];
  const homes = [homedir(), env.HOME, env.USERPROFILE].filter((h): h is string => !!h).map((h) => path.resolve(h, '.claude'));
  return [...new Set(homes)];
}

export class IcathosReads {
  private said = new Map<string, { key: string; value: LastSaid | null }>();
  private lists = new Map<string, { at: number; value: Checklist | null }>();

  constructor(private readonly deps: IcathosReadsDeps, private readonly now: () => number = Date.now) {}

  /** The worker's last reply from its own transcript, or null (another file, unreadable, or none yet). */
  lastSaid(id: string): LastSaid | null {
    const w = this.deps.worker(id);
    if (!w) this.said.delete(id);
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

  /** Where this worker's own transcript may be: its file, its session and each config folder of its own. */
  private refs(w: Worker): TranscriptRef[] {
    const sessionId = w.info.sessionId!;
    if (w.info.provider === 'claude' && w.tracker.transcript) {
      const file = w.tracker.transcript;
      return claudeHomes(this.deps.env(w.owner)).map((home) => ({ provider: 'claude', file, sessionId, home }));
    }
    if (w.info.provider === 'codex') {
      const s = w.state as { transcript?: string; home?: string } | undefined;
      if (s?.transcript && s.home) return [{ provider: 'codex', file: s.transcript, sessionId, home: s.home }];
    }
    return [];
  }
}
