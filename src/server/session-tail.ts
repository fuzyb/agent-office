// The end of a Claude session's own log, for auto-swap (auto-swap.ts): how big its context is now, whether
// Claude Code just compacted it, and its last reply (where a handoff or a "ready" is).
//
// Read asynchronously, and only the end of the file: a session log runs to hundreds of megabytes, and a
// synchronous read of one holds up the whole office. Nothing read here is logged or written anywhere.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { assistantText, ownTranscript, type TranscriptRef } from './workers/last-message.js';

/** How much of the end is read, growing while it holds no answer (one huge tool result can fill the first). */
export const TAILS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024] as const;

export interface SessionTail {
  /**
   * The tokens sent with the session's latest turn (input, cache read and cache creation): its context size
   * now, never an all-time total. Right after a compaction, what that left.
   */
  tokens: number;
  /** The model that turn ran on, and when it was. */
  model?: string;
  turnAt?: number;
  /** When Claude Code last compacted it by itself, if no turn has been answered since. */
  compactedAt?: number;
  /** Its last words, as written (not cleaned: see redact), and when. */
  reply?: { text: string; at: number };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const time = (v: unknown) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** Reads `lines` from the last one back. `undefined` when they hold no context size. */
export function readTail(lines: readonly string[]): SessionTail | undefined {
  let size: Pick<SessionTail, 'tokens' | 'model' | 'turnAt' | 'compactedAt'> | undefined;
  let reply: SessionTail['reply'];
  for (let i = lines.length - 1; i >= 0 && !(size && reply); i--) {
    const line = lines[i];
    // Most lines are tool results, some of them huge: only the two kinds that matter are parsed.
    if (!line.includes('"assistant"') && !line.includes('"compact_boundary"')) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue; // half-written, or cut off by where the read began
    }
    if (!o || typeof o !== 'object' || o.isSidechain === true) continue;
    if (o.type === 'system' && o.subtype === 'compact_boundary') {
      size ??= { tokens: num(o.compactMetadata?.postTokens), ...(o.compactMetadata?.trigger === 'auto' ? { compactedAt: time(o.timestamp) } : {}) };
      continue;
    }
    if (o.type !== 'assistant') continue;
    const model = o.message?.model;
    const u = o.message?.usage;
    // Claude Code's own placeholder messages ("<synthetic>") carry no real usage.
    if (!size && u && typeof u === 'object' && model !== '<synthetic>') {
      size = { tokens: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens), ...(typeof model === 'string' ? { model } : {}), turnAt: time(o.timestamp) };
    }
    if (!reply) {
      const text = assistantText('claude', o);
      if (text.trim()) reply = { text, at: time(o.timestamp) };
    }
  }
  return size && { ...size, ...(reply ? { reply } : {}) };
}

/** Reads sessions' tails, one at a time, and again only once a log has changed. */
export class SessionTails {
  private seen = new Map<string, { key: string; tail: SessionTail | undefined }>();

  /** The tail of worker `id`'s own session log; undefined when it has none that can be read. */
  async read(id: string, refs: readonly TranscriptRef[]): Promise<SessionTail | undefined> {
    for (const ref of refs) {
      const file = ownTranscript(ref);
      if (!file) continue;
      try {
        return await this.readFile(id, file);
      } catch {
        // gone or unreadable: it has no size to go by
      }
    }
    return undefined;
  }

  /** Forgets everyone but `ids`. */
  keep(ids: ReadonlySet<string>) {
    for (const id of this.seen.keys()) if (!ids.has(id)) this.seen.delete(id);
  }

  private async readFile(id: string, file: string): Promise<SessionTail | undefined> {
    const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const st = await fd.stat();
      if (!st.isFile() || st.nlink !== 1) return undefined;
      const key = `${file}:${st.size}:${st.mtimeMs}`;
      const hit = this.seen.get(id);
      if (hit?.key === key) return hit.tail;
      let tail: SessionTail | undefined;
      for (const most of TAILS) {
        const len = Math.min(st.size, most);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fd.read(buf, 0, len, st.size - len);
        const lines = buf.toString('utf8', 0, bytesRead).split('\n');
        if (len < st.size) lines.shift(); // cut off
        tail = readTail(lines);
        if (tail?.reply || len === st.size) break;
      }
      this.seen.set(id, { key, tail });
      return tail;
    } finally {
      await fd.close();
    }
  }
}
