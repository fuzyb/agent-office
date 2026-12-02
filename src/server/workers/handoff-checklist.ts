// A task's progress for Icathos: the definition-of-done checklist in the worker's own handoff,
// items ticked out of the total (owner decision F, fuzyb/ai-operations-hq#26 7331868919).
//
// HQ workers save their handoff as their first commit (AGENTS.md: work/<slug>/<objective>/<task>/handoff.md;
// some projects keep it elsewhere, e.g. icathos/docs/<lane>/<name>-handoff.md). So the handoff is the
// newest `handoff.md` (or `<name>-handoff.md`) in the folder the worker works in, written since it was
// hired. Its "Definition of done" section is read for `- [ ]` and `- [x]` items.
//
// Read-only and bounded: a walk of at most MAX_ENTRIES entries and MAX_DEPTH levels that never
// follows a link and skips dependency, build and VCS folders; at most MAX_BYTES of the one file.
// Only the two counts leave this module; no text, no path. No checklist means unknown (null).

import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, type Dirent } from 'node:fs';
import path from 'node:path';

export interface Checklist {
  done: number;
  total: number;
}

export const MAX_DEPTH = 6;
export const MAX_ENTRIES = 5000;
export const MAX_BYTES = 128 * 1024;
const SKIP = new Set(['node_modules', '.git', '.agent-office', 'dist', 'build', 'out', 'coverage', '.next', '.cache', 'vendor', 'private']);
const NAME = /(^|[-_.])handoff\.md$/i;

/** Ticked and total items in the "Definition of done" section of a Markdown handoff; null when it has none. */
export function parseChecklist(md: string): Checklist | null {
  const lines = md.split(/\r?\n/);
  let level = 0;
  let done = 0;
  let total = 0;
  for (const line of lines) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      if (level && h[1].length <= level) break; // the section ended
      if (!level && /^definition of done\b/i.test(h[2].replace(/[*_`]/g, '').trim())) level = h[1].length;
      continue;
    }
    if (!level) continue;
    const item = /^\s*[-*+]\s+\[([ xX])\]\s+\S/.exec(line);
    if (!item) continue;
    total++;
    if (item[1] !== ' ') done++;
  }
  return total ? { done, total } : null;
}

/** The newest handoff file under `root` modified at or after `sinceMs`, by a bounded walk that follows no links. */
export function findHandoff(root: string, sinceMs: number): string | undefined {
  let best: { file: string; mtime: number } | undefined;
  let seen = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH || seen >= MAX_ENTRIES) return;
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return;
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name.toLowerCase())) walk(full, depth + 1);
      } else if (e.isFile() && NAME.test(e.name)) {
        try {
          const m = lstatSync(full).mtimeMs;
          if (m >= sinceMs && (!best || m > best.mtime)) best = { file: full, mtime: m };
        } catch { /* gone meanwhile */ }
      }
    }
  };
  walk(root, 0);
  return best?.file;
}

/** The checklist of the worker's handoff under `root` (its worktree or project folder), or null. */
export function readChecklist(root: string, sinceMs: number): Checklist | null {
  const file = findHandoff(root, sinceMs);
  if (!file) return null;
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const len = Math.min(stat.size, MAX_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, 0);
    return parseChecklist(buf.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
