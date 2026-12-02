// The talk log for Icathos (owner decision C, fuzyb/ai-operations-hq#26 7331868919): every message
// Icathos DELIVERED to a worker (and, once approved separately, worker-to-worker messages), so the
// chat thread and the team channel show what was really sent. A refused message is never recorded.
//
// In memory only: nothing is written to disk, and a restart starts an empty log under a new epoch.
// The newest TALK_KEEP entries are kept. Readers (the observer) only ever get copies.

import { randomBytes } from 'node:crypto';

export const TALK_KEEP = 500;
export const TALK_TEXT_MAX = 4000;

export type TalkParty =
  | { kind: 'owner'; name: string }
  | { kind: 'worker'; workerId: string; name: string }
  | { kind: 'district'; districtId: string };

export interface TalkEntry {
  /** Unique in this log's epoch, increasing. */
  id: string;
  at: number;
  from: TalkParty;
  to: TalkParty;
  text: string;
}

export class TalkLog {
  readonly epoch = randomBytes(6).toString('hex');
  private next = 1;
  private entries: TalkEntry[] = [];
  private listeners = new Set<(e: TalkEntry) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Records a delivered message and returns its entry (a copy). */
  record(from: TalkParty, to: TalkParty, text: string): TalkEntry {
    const entry: TalkEntry = { id: `${this.epoch}-${this.next++}`, at: this.now(), from: { ...from }, to: { ...to }, text: text.slice(0, TALK_TEXT_MAX) };
    this.entries.push(entry);
    if (this.entries.length > TALK_KEEP) this.entries.splice(0, this.entries.length - TALK_KEEP);
    for (const l of this.listeners) l(structuredClone(entry));
    return structuredClone(entry);
  }

  /** The newest entries, oldest first (copies). */
  recent(): TalkEntry[] {
    return structuredClone(this.entries);
  }

  subscribe(fn: (e: TalkEntry) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/** The office's one talk log. */
export const talkLog = new TalkLog();
