// A task's progress for Icathos: the definition-of-done checklist in the worker's own handoff,
// items ticked out of the total (owner decision F, fuzyb/ai-operations-hq#26 7331868919).
//
// HQ workers save their handoff as their first commit (AGENTS.md: work/<slug>/<objective>/<task>/handoff.md;
// some projects keep it elsewhere, e.g. icathos/docs/<lane>/<name>-handoff.md). The candidates are the
// `handoff.md` (or `<name>-handoff.md`) files in the folder the worker works in that were written since it
// was hired. When the worker's own task id is known (the `task-id:` line of the handoff it was given), the
// handoff naming that task is taken (its folder is the task id, or its own `task-id:` line says so), so a
// handoff another task brought in (a merge of main, a shared project folder) is never mistaken for its own;
// otherwise the newest candidate is taken, a best effort. Its "Definition of done" section is read for
// `- [ ]` and `- [x]` items.
//
// Read-only and bounded: a walk of at most MAX_ENTRIES entries and MAX_DEPTH levels that never
// follows a link and skips dependency, build and VCS folders; at most MAX_BYTES of a file.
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
const TASK_ID = /^[A-Za-z0-9][\w.-]{0,80}$/;
/** `task-id: <id>` at the start of a line (front matter, or an assignment's first lines); what follows the id is ignored. */
const TASK_LINE = /^\s*task-id:\s*([A-Za-z0-9][\w.-]{0,80})/im;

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

/** The task id a handoff text names on its `task-id:` line, or null. */
export function taskIdOf(text: string | undefined): string | null {
  const m = text ? TASK_LINE.exec(text) : null;
  return m ? m[1] : null;
}

/** Handoff files under `root` modified at or after `sinceMs`, newest first, by a bounded walk that follows no links. */
export function handoffCandidates(root: string, sinceMs: number): string[] {
  const found: { file: string; mtime: number }[] = [];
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
          if (m >= sinceMs) found.push({ file: full, mtime: m });
        } catch { /* gone meanwhile */ }
      }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => b.mtime - a.mtime).map((f) => f.file);
}

function readHead(file: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const len = Math.min(stat.size, MAX_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, 0);
    return buf.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The worker's own handoff under `root`: with `taskId`, the newest candidate whose folder is that task
 * id or whose `task-id:` line names it (none: undefined, never another task's); without it, the newest.
 */
export function findHandoff(root: string, sinceMs: number, taskId?: string | null): string | undefined {
  const all = handoffCandidates(root, sinceMs);
  if (!taskId || !TASK_ID.test(taskId)) return all[0];
  return all.find((f) => path.basename(path.dirname(f)) === taskId || taskIdOf(readHead(f) ?? '') === taskId);
}

/** The checklist of the worker's handoff under `root` (its worktree or project folder), or null. */
export function readChecklist(root: string, sinceMs: number, taskId?: string | null): Checklist | null {
  const file = findHandoff(root, sinceMs, taskId);
  const text = file ? readHead(file) : null;
  return text === null ? null : parseChecklist(text);
}
