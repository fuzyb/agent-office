// Counting the text on a repository's main branch for the code stack (codestack.ts), with git's own
// read-only plumbing: which commit main is at (rev-parse), what files it has (ls-tree), and their
// contents (one `cat-file --batch`, streamed and counted as it comes, never held whole). Nothing here
// writes to the repository or touches the network: it reads what's already in the clone.
import { execFile, spawn } from 'node:child_process';
import { BINARY_SNIFF_BYTES, countsAsText } from '../shared/codestack.js';

/** Never prompt for anything: there's nobody at the office's terminal to answer. */
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };

function git(dir: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 60_000, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/**
 * The main branch to count and the commit it's at: origin's default branch as this clone last
 * fetched it (the office fetches before it cuts a worktree), else origin/main or origin/master,
 * else a local main or master.
 */
export async function mainCommit(dir: string): Promise<{ ref: string; commit: string }> {
  const candidates: string[] = [];
  try {
    const head = (await git(dir, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])).trim();
    if (head) candidates.push(head);
  } catch {
    // no origin, or origin's HEAD was never set
  }
  candidates.push('origin/main', 'origin/master', 'main', 'master');
  for (const ref of [...new Set(candidates)]) {
    try {
      const commit = (await git(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).trim();
      if (commit) return { ref, commit };
    } catch {
      // not this one
    }
  }
  throw new Error('no main branch to count (no origin/main, origin/master, main or master)');
}

/** A file on the branch: its blob, its size in bytes, and its path. */
export interface TreeFile {
  sha: string;
  size: number;
  path: string;
}

/** Every regular file in `commit`'s tree that could be text (by its name: see countsAsText). */
export async function textFiles(dir: string, commit: string): Promise<TreeFile[]> {
  const out = await git(dir, ['ls-tree', '-r', '-z', '--long', '--full-tree', commit]);
  const files: TreeFile[] = [];
  for (const entry of out.split('\0')) {
    if (!entry) continue;
    // "<mode> <type> <sha> <size>\t<path>"
    const tab = entry.indexOf('\t');
    const [mode, type, sha, size] = entry.slice(0, tab).split(/\s+/);
    const path = entry.slice(tab + 1);
    // Blobs only: not submodules (commits); and not symlinks (mode 120000), whose "text" is a path.
    if (type !== 'blob' || mode === '120000') continue;
    if (!countsAsText(path)) continue;
    files.push({ sha, size: Number(size), path });
  }
  return files;
}

/**
 * Counts the lines in each of `shas` the cache doesn't know yet, and adds them to it: a number of
 * lines, or null for a binary file (a NUL in its first 8000 bytes, as git tells them apart). One
 * `git cat-file --batch` for the lot, each blob counted as its bytes stream past.
 */
export function countBlobs(dir: string, shas: readonly string[], cache: Map<string, number | null>): Promise<void> {
  const todo = [...new Set(shas)].filter((s) => !cache.has(s));
  if (!todo.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', '--batch'], { cwd: dir, env: GIT_ENV, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let header = '';
    /** The blob being read: its sha, the bytes left, how far into it we are, its newlines, its last byte, whether it's binary. */
    let blob: { sha: string; left: number; seen: number; lines: number; last: number; binary: boolean } | null = null;
    /** After a blob's bytes, git writes one newline before the next header. */
    let skipNewline = false;
    child.stdout.on('data', (chunk: Buffer) => {
      let i = 0;
      while (i < chunk.length) {
        if (skipNewline) {
          skipNewline = false;
          i++;
          continue;
        }
        if (!blob) {
          const nl = chunk.indexOf(10, i);
          if (nl < 0) {
            header += chunk.toString('latin1', i);
            break;
          }
          header += chunk.toString('latin1', i, nl);
          i = nl + 1;
          const [sha, type, size] = header.split(' ');
          header = '';
          if (type === 'missing' || type !== 'blob') {
            cache.set(sha, null);
            continue;
          }
          blob = { sha, left: Number(size), seen: 0, lines: 0, last: 10, binary: false };
          if (blob.left === 0) {
            cache.set(sha, 0);
            blob = null;
            skipNewline = true;
          }
          continue;
        }
        const end = Math.min(chunk.length, i + blob.left);
        for (let k = i; k < end; k++) {
          const b = chunk[k];
          if (b === 10) blob.lines++;
          else if (b === 0 && blob.seen + (k - i) < BINARY_SNIFF_BYTES) blob.binary = true;
        }
        blob.seen += end - i;
        blob.left -= end - i;
        if (end > i) blob.last = chunk[end - 1];
        i = end;
        if (blob.left === 0) {
          cache.set(blob.sha, blob.binary ? null : blob.last === 10 ? blob.lines : blob.lines + 1);
          blob = null;
          skipNewline = true;
        }
      }
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`git cat-file exited ${code}`))));
    child.stdin.on('error', () => {
      // it closed early: 'close' says how
    });
    child.stdin.end(`${todo.join('\n')}\n`);
  });
}

/** What a branch holds: its lines of text and the files they're in. */
export async function countText(dir: string, commit: string, cache: Map<string, number | null>): Promise<{ lines: number; files: number }> {
  const files = await textFiles(dir, commit);
  await countBlobs(
    dir,
    files.map((f) => f.sha),
    cache,
  );
  let lines = 0;
  let counted = 0;
  for (const f of files) {
    const n = cache.get(f.sha);
    if (n == null) continue;
    lines += n;
    counted++;
  }
  return { lines, files: counted };
}
