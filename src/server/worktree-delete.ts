// Deletes the worktree and branch of a worker the office sends home by itself, only while that loses nothing
// (workers/worktree.ts, sendHome): note the commits it's at, look what it holds (Worktrees.inspect), ask the remote,
// then a delete that refuses by itself when anything has turned up since.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { FETCH_TIMEOUT_MS, gitError, type WorktreeRef, type Worktrees } from './worktrees.js';

const run = promisify(execFile);

/** The commits a worktree's HEAD and its branches were at ('' for one that isn't there), and those it left on a detached HEAD. */
export interface Seen {
  head: string;
  refs: Map<string, string>;
  left: string[];
}

/** The commits a worktree and its branches are at now, to delete it only while they still are (removeSeen). HEAD last: on a detached one nothing else holds a commit. Throws when git couldn't say. */
export async function seenAt(trees: Worktrees, wt: WorktreeRef): Promise<Seen> {
  const abs = wt.path ? path.join(trees.dir, wt.path) : undefined;
  const refs = new Map<string, string>();
  for (const b of new Set([wt.branch, ...(wt.made ? [wt.made] : [])])) refs.set(b, await trees.commitOf(`refs/heads/${b}`));
  const here = abs && existsSync(abs) ? abs : undefined;
  const left = here ? await trees.leftBehind(here) : [];
  return { head: here ? await trees.commitOf('HEAD', here) : '', refs, left };
}

/**
 * Why a commit that only a remote has may not be there any more, or ''. This checkout's copy of the remote's
 * branches is as old as its last fetch: once one was deleted there, the next prune drops the commit for good.
 * So the remote is asked. `landed` as in inspect.
 */
export async function notOnRemote(trees: Worktrees, seen: Seen, landed?: string): Promise<string> {
  try {
    const known = landed && /^[0-9a-f]{40,64}$/.test(landed) && (await trees.git(['cat-file', '-e', `${landed}^{commit}`]).then(() => true, () => false));
    const only: string[] = [];
    for (const tip of new Set([seen.head, ...seen.refs.values(), ...seen.left].filter(Boolean))) {
      if (Number(await trees.git(['rev-list', '--count', tip, '--not', 'HEAD', ...(known ? [landed] : [])]))) only.push(tip);
    }
    if (!only.length) return '';
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    const ask = async (args: string[]) => (await run('git', args, { cwd: trees.dir, env, encoding: 'utf8', timeout: FETCH_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout;
    const there = new Set<string>();
    for (const remote of (await trees.git(['remote'])).split('\n').filter(Boolean)) {
      // Fetched first, without pruning, whatever fetch.prune says: a branch that has moved on there is one this checkout can then look into.
      await ask(['fetch', '--quiet', '--no-tags', '--no-prune', remote]);
      for (const line of (await ask(['ls-remote', '--heads', remote])).split('\n').filter(Boolean)) there.add(line.split('\t')[0]);
    }
    for (const tip of only) {
      const holds = (await trees.git(['for-each-ref', '--format=%(objectname)', '--contains', tip, 'refs/remotes'])).split('\n').filter(Boolean); // none is an empty answer, not an empty name
      if (!holds.some((sha) => there.has(sha))) return 'commits whose branch is gone from the remote';
    }
    return '';
  } catch (err) {
    return `commits the remote couldn't be asked about (${gitError(err)})`;
  }
}

/**
 * Deletes a worktree and its branch (`cleanup` 'worktree': the folder alone) only while they are as they were
 * `seen`, before they were looked at: nothing here is forced, so what turned up since stops the delete by
 * itself. Git refuses to remove a folder with changed or new files, and to delete a branch that has moved.
 * Says what was kept and why; {} when all of it is gone.
 */
export async function removeSeen(trees: Worktrees, wt: WorktreeRef, cleanup: 'worktree' | 'all', seen: Seen): Promise<{ kept?: 'all' | 'branch'; why?: string }> {
  const abs = wt.path ? path.join(trees.dir, wt.path) : undefined;
  try {
    if (abs && existsSync(abs)) {
      if (await trees.nestedIn(abs)) return { kept: 'all', why: 'it has another worktree inside it' };
      const now = await seenAt(trees, wt);
      if (now.head !== seen.head || now.left.length !== seen.left.length || [...now.refs].some(([b, sha]) => sha !== seen.refs.get(b))) return { kept: 'all', why: 'it has a new commit' };
      await trees.git(['-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', abs]);
    }
    await trees.git(['worktree', 'prune']);
  } catch (err) {
    const said = String((err as { stderr?: unknown }).stderr ?? '');
    return { kept: 'all', why: /modified or untracked/.test(said) ? 'it has new uncommitted changes' : `git wouldn't delete it (${gitError(err)})` };
  }
  if (cleanup !== 'all') return {};
  let why: string | undefined;
  const elsewhere = await trees.git(['worktree', 'list', '--porcelain']).catch(() => undefined);
  for (const [branch, sha] of seen.refs) {
    if (branch !== wt.branch && branch !== wt.made) continue;
    try {
      if (elsewhere === undefined || elsewhere.split('\n').includes(`branch refs/heads/${branch}`)) throw new Error('checked out elsewhere');
      await trees.git(['update-ref', '-d', `refs/heads/${branch}`, sha]);
      await trees.git(['config', '--remove-section', `branch.${branch}`]).catch(() => undefined);
    } catch {
      why = `${branch} has moved on, or is in use elsewhere`;
    }
  }
  return why ? { kept: 'branch', why } : {};
}
