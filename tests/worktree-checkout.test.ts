import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worktrees, gitError, worktreeIndex } from '../src/server/worktrees.js';

/** A project with a couple of files on main. */
function project(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-checkout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  run('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), 'a');
  writeFileSync(path.join(dir, 'b.txt'), 'b');
  run('add', '.');
  run('commit', '-qm', 'two files');
  return { dir, run };
}

test('a hire\'s worktree is made at once and its files are checked out without blocking; the worker starts once they are there', async (t) => {
  const { dir, run } = project(t);
  const made = new Worktrees(dir).createStarted('mochi-ab12');
  assert.equal(typeof made, 'object', String(made));
  if (typeof made === 'string') return;
  const abs = path.join(dir, made.path);
  // Made already: the folder and its branch, before any file is there to read.
  assert.ok(existsSync(abs));
  assert.equal(made.branch, 'office/mochi-ab12');
  assert.match(run('branch', '--list', 'office/mochi-ab12'), /office\/mochi-ab12/);
  await made.ready;
  assert.equal(readFileSync(path.join(abs, 'a.txt'), 'utf8'), 'a');
  assert.equal(readFileSync(path.join(abs, 'b.txt'), 'utf8'), 'b');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: abs, encoding: 'utf8' }).trim(), '', 'a clean checkout');
  assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: abs, encoding: 'utf8' }).trim(), 'office/mochi-ab12');
});

/** A checkout that fails the way a slow one on a busy disk did: cut off, with only git's progress on stderr. */
class SlowDisk extends Worktrees {
  protected override checkout(): Promise<unknown> {
    return Promise.reject(Object.assign(new Error('Command failed: git reset --hard --quiet'), { killed: true, stderr: 'Updating files:  41% (5120/12480)\rUpdating files:  42% (5241/12480)' }));
  }
}

test('a checkout that fails takes its worktree and branch with it, and says why, never git\'s progress', async (t) => {
  const { dir, run } = project(t);
  const made = new SlowDisk(dir).createStarted('mochi-cd34');
  if (typeof made === 'string') return assert.fail(made);
  await assert.rejects(made.ready, (err: Error) => {
    assert.match(err.message, /^Could not check out the git worktree: the checkout took longer than \d+ minutes$/);
    assert.doesNotMatch(err.message, /Updating files/);
    return true;
  });
  // Nothing left behind: no folder, no registered worktree, no branch.
  assert.equal(existsSync(path.join(dir, made.path)), false);
  assert.doesNotMatch(run('worktree', 'list'), /mochi-cd34/);
  assert.equal(run('branch', '--list', 'office/mochi-cd34'), '');
});

test('a checkout cut off with its worktree still held says what it could not remove, never leaves it unmentioned', async (t) => {
  const { dir } = project(t);
  const trees = new SlowDisk(dir);
  // Windows holding a file in the folder: git can't take the worktree out.
  const git = (trees as unknown as { git(args: string[], cwd?: string, timeout?: number): Promise<string> }).git.bind(trees);
  (trees as unknown as { git: typeof git }).git = (args, cwd, timeout) => (args[0] === 'worktree' && args[1] === 'remove' ? Promise.reject(new Error('Permission denied')) : git(args, cwd, timeout));
  const made = trees.createStarted('mochi-ef56');
  if (typeof made === 'string') return assert.fail(made);
  // The branch is still checked out in the worktree that stayed, so git won't delete it either: both are said.
  await assert.rejects(made.ready, /took longer than \d+ minutes; its worktree \S+mochi-ef56 and its branch office\/mochi-ef56 couldn't be removed, so delete them by hand$/);
});

test('an unfinished checkout is read off the disk (no index yet), and finishing it puts every file there, even after a killed git', async (t) => {
  const { dir, run } = project(t);
  const trees = new Worktrees(dir);
  const abs = path.join(dir, '.agent-office', 'worktrees', 'left-ab12');
  // What createStarted leaves when the office stops (or git is killed) before the checkout is done.
  run('worktree', 'add', '--quiet', '--no-checkout', '-b', 'office/left-ab12', abs, 'HEAD');
  assert.equal(trees.unfinished(abs), true);
  assert.match(run('-C', abs, 'status', '--porcelain'), /^D {2}a\.txt$/m, 'git takes every file as deleted');
  // A git killed partway leaves its lock behind.
  writeFileSync(`${worktreeIndex(abs)}.lock`, '');
  await trees.finishCheckout(abs);
  assert.equal(trees.unfinished(abs), false);
  assert.equal(readFileSync(path.join(abs, 'a.txt'), 'utf8'), 'a');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: abs, encoding: 'utf8' }).trim(), '');
  // Anything else is never unfinished: the project's own checkout, a finished worktree, no folder.
  assert.equal(trees.unfinished(dir), false);
  assert.equal(trees.unfinished(path.join(dir, 'nowhere')), false);
});

test('gitError: git\'s fatal line, never its progress; the error\'s own message when progress is all there is', () => {
  assert.equal(gitError({ stderr: 'Updating files:  41% (5120/12480)\rUpdating files: 100% (12480/12480), done.\n' , message: 'spawnSync git ETIMEDOUT' }), 'spawnSync git ETIMEDOUT');
  assert.equal(gitError({ stderr: "Preparing worktree (new branch 'office/x')\nfatal: a branch named 'office/x' already exists\n" }), "fatal: a branch named 'office/x' already exists");
  assert.equal(gitError({ stderr: 'warning: something\nnot a fatal line\n' }), 'not a fatal line');
  assert.equal(gitError(new Error('plain')), 'plain');
});
