// What the office does with a worker's worktree when it sends it home by itself: nothing that's on no remote is
// ever deleted, not even what turns up between the look and the delete. Real git, on throwaway repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PtyHost } from '../src/server/ptys.js';
import { startedBy, stopWorker } from '../src/server/stop-worker.js';
import { notOnRemote } from '../src/server/worktree-delete.js';
import { WorkerTrees } from '../src/server/workers/worktree.js';
import { Worktrees } from '../src/server/worktrees.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A project with an origin and a worker's worktree in it. `at`: what happens right before or after a git call the office makes. */
function project(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'wt-delete-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const origin = path.join(root, 'origin.git');
  const dir = path.join(root, 'project');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main', dir);
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'a');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'worktree', 'add', '-q', '-b', 'office/x', 'wt');
  const wt = path.join(dir, 'wt');
  const trees = new Worktrees(dir);
  const run = trees.git.bind(trees);
  const p = {
    dir, wt, origin, trees,
    before: undefined as ((args: string[]) => void) | undefined,
    after: undefined as ((args: string[]) => void) | undefined,
    commit: () => (git(wt, 'commit', '-q', '--allow-empty', '-m', 'b'), git(wt, 'rev-parse', 'HEAD')),
    branch: () => git(dir, 'for-each-ref', '--format=%(objectname)', 'refs/heads/office/x'),
    home: async (running = '') => {
      const info = { id: 'x', name: 'X', worktree: { path: 'wt', branch: 'office/x' } } as unknown as WorkerInfo;
      const { note, error } = await new WorkerTrees({ trees, dir } as any).sendHome(info, undefined, undefined, undefined, running);
      return error ?? note ?? '';
    },
  };
  trees.git = async (args, ...more) => {
    p.before?.(args);
    const out = await run(args, ...more);
    p.after?.(args);
    return out;
  };
  return p;
}
/** Does something once, at the first call that matches. */
const once = (when: (args: string[]) => boolean, what: () => void) => {
  let done = false;
  return (args: string[]) => {
    if (done || !when(args)) return;
    done = true;
    what();
  };
};

test('a worktree that holds nothing goes, with its branch, also once its work is on the remote', async (t) => {
  const p = project(t);
  p.commit();
  git(p.wt, 'push', '-q', 'origin', 'office/x');
  assert.equal(await p.home(), "Deleted X's worktree and branch office/x");
  assert.deepEqual([existsSync(p.wt), p.branch()], [false, '']);
});

test('a file that appears after the check: folder and branch are kept, whatever the repository hides', async (t) => {
  const p = project(t);
  git(p.dir, 'config', 'status.showUntrackedFiles', 'no');
  const late = path.join(p.wt, 'late.txt');
  // Right after the look at its files, and then right before the delete itself.
  p.after = once((a) => a[0] === 'status', () => writeFileSync(late, 'x'));
  assert.equal(await p.home(), "Kept X's worktree and branch office/x — it has new uncommitted changes");
  assert.equal(readFileSync(late, 'utf8'), 'x');
  rmSync(late);
  p.after = undefined;
  p.before = once((a) => a.includes('remove'), () => writeFileSync(late, 'y'));
  assert.match(await p.home(), /^Kept X's worktree and branch/);
  assert.equal(readFileSync(late, 'utf8'), 'y');
  assert.ok(p.branch());
});

test('a commit that appears after the check: folder and branch are kept', async (t) => {
  const p = project(t);
  let sha = '';
  p.after = once((a) => a[0] === 'rev-list', () => (sha = p.commit()));
  assert.equal(await p.home(), "Kept X's worktree and branch office/x — it has a new commit");
  assert.deepEqual([existsSync(p.wt), p.branch()], [true, sha]);
});

test('a commit that appears after the check on a detached HEAD, its branch checked out again', async (t) => {
  const q = project(t);
  // After the look has been through the commits it left behind: only the comparison right before the delete can tell.
  q.after = once((a) => a[0] === 'rev-list' && a.length === 5 && a[4] === 'HEAD', () => {
    git(q.wt, 'checkout', '-q', '--detach');
    q.commit();
    git(q.wt, 'checkout', '-q', 'office/x');
  });
  assert.match(await q.home(), /^Kept X's worktree and branch .* a new commit/);
});

test('a commit that appears after the check on a HEAD that stays detached, where no branch ever has it', async (t) => {
  const p = project(t);
  let sha = '';
  p.after = once((a) => a[0] === 'rev-list' && a.length === 5 && a[4] === 'HEAD', () => {
    git(p.wt, 'checkout', '-q', '--detach');
    sha = p.commit();
  });
  assert.match(await p.home(), /^Kept X's worktree and branch .* a new commit/);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), sha);
});

test('a commit that appears once git has begun: the branch is deleted only at the commit that was checked', async (t) => {
  let sha = '';
  const r = project(t);
  r.before = once((a) => a.includes('remove'), () => (sha = r.commit()));
  assert.match(await r.home(), /^Deleted X's worktree and kept its branch — office\/x has moved on/);
  assert.equal(r.branch(), sha);
});

test('a commit whose branch was deleted on the remote, or that the remote cannot be asked about, is kept', async (t) => {
  const p = project(t);
  const sha = p.commit();
  git(p.wt, 'push', '-q', 'origin', 'office/x');
  git(p.dir, 'fetch', '-q', 'origin');
  renameSync(p.origin, `${p.origin}-away`);
  assert.match(await p.home(), /^Kept X's worktree and branch office\/x — it has commits the remote couldn't be asked about/);
  renameSync(`${p.origin}-away`, p.origin);
  git(p.origin, 'branch', '-D', 'office/x');
  assert.equal(await p.home(), "Kept X's worktree and branch office/x — it has commits whose branch is gone from the remote");
  assert.deepEqual([existsSync(p.wt), p.branch()], [true, sha]);
});

test('the same where every fetch prunes, and a commit on no remote branch at all never counts as pushed', async (t) => {
  const p = project(t);
  const sha = p.commit();
  git(p.wt, 'push', '-q', 'origin', 'office/x');
  git(p.dir, 'fetch', '-q', 'origin');
  git(p.origin, 'branch', '-D', 'office/x');
  git(p.dir, 'config', 'fetch.prune', 'true');
  assert.equal(await p.home(), "Kept X's worktree and branch office/x — it has commits whose branch is gone from the remote");
  assert.deepEqual([existsSync(p.wt), p.branch()], [true, sha]);
  // Nothing on the remote holds it: git's empty answer is no match for anything.
  git(p.dir, 'update-ref', '-d', 'refs/remotes/origin/office/x');
  assert.equal(await notOnRemote(p.trees, { head: sha, refs: new Map(), left: [] }), 'commits whose branch is gone from the remote');
});

/** Fails the `n`th call that matches, as one that timed out does. */
const fails = (n: number, when: (args: string[]) => boolean) => (args: string[]) => {
  if (when(args) && --n === 0) throw Object.assign(new Error('Command failed: git'), { code: null, killed: true, stderr: '' });
};

test('an unpushed commit on a detached HEAD, and one look at HEAD that fails: kept, whichever look it is', async (t) => {
  const p = project(t);
  git(p.wt, 'checkout', '-q', '--detach');
  const sha = p.commit();
  for (const n of [1, 2]) {
    p.before = fails(n, (a) => a[0] === 'rev-parse' && a[3] === 'HEAD^{commit}');
    assert.match(await p.home(), /^Kept X's worktree and branch office\/x — the office could not check it/);
    assert.equal(git(p.wt, 'rev-parse', 'HEAD'), sha);
  }
});

test('a commit left behind on a detached HEAD, and one look at the reflog that fails: kept, whichever look it is', async (t) => {
  const p = project(t);
  git(p.wt, 'checkout', '-q', '--detach');
  p.commit();
  git(p.wt, 'checkout', '-q', 'office/x');
  for (const n of [1, 2]) {
    p.before = fails(n, (a) => a[0] === 'log' && a.includes('HEAD'));
    assert.match(await p.home(), /^Kept X's worktree and branch office\/x — the office could not check it/);
    assert.ok(existsSync(p.wt));
  }
});

test('a list of running programs that cannot be read is no empty one', async () => {
  let kills = 0;
  const proc = { pid: 0, kill: () => void kills++ };
  assert.match(await stopWorker(proc, async () => undefined), /couldn't tell what it left running/);
  assert.equal(kills, 1, 'stopped all the same');
  assert.equal(await stopWorker(proc, async () => new Map([[process.pid, { ppid: 1, args: '1 office' }]])), '');
});

test('a worker that could not be stopped, and a check that fails, keep everything', async (t) => {
  const p = project(t);
  assert.equal(await p.home("its process didn't end"), "Kept X's worktree and branch office/x — its process didn't end");
  p.before = (a) => {
    if (a[0] === 'status') throw new Error('disk trouble');
  };
  assert.match(await p.home(), /^Kept X's worktree .*could not check it/);
  assert.ok(existsSync(p.wt) && p.branch());
});

test('stopping a worker stops the job it left running too, before anything is looked at', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'stop-worker-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const pidFile = path.join(root, 'pid');
  // It outlives its terminal: detached, and deaf to the hang-up.
  const job = "process.on('SIGHUP',()=>{});setTimeout(()=>{},60000)";
  writeFileSync(path.join(root, 'worker.cjs'), `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(job)}],{detached:true,stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000);`);
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  const pty = new PtyHost(root).spawn({ file: process.execPath, args: ['worker.cjs'], cwd: root, env, cols: 80, rows: 24 });
  for (let i = 0; i < 100 && !(existsSync(pidFile) && readFileSync(pidFile, 'utf8')); i++) await new Promise((r) => setTimeout(r, 100));
  const left = Number(readFileSync(pidFile, 'utf8'));
  assert.doesNotThrow(() => process.kill(left, 0), 'running');
  assert.equal(await stopWorker(pty), '');
  assert.throws(() => process.kill(left, 0), 'stopped with it');
});

test("only what the office's own worker started is ever stopped", () => {
  const procs = new Map([[10, { ppid: 1, args: '1 office' }], [20, { ppid: 10, args: '2 claude' }], [21, { ppid: 20, args: '3 job' }], [22, { ppid: 21, args: '4 its job' }], [30, { ppid: 1, args: '2 someone' }], [31, { ppid: 30, args: '3 theirs' }]]);
  assert.deepEqual(startedBy(20, procs, 10).sort(), [21, 22]);
  assert.deepEqual(startedBy(30, procs, 10), [], 'an id that is somebody else now');
  assert.deepEqual(startedBy(1, procs, 10), []);
  assert.deepEqual(startedBy(99, procs, 10), []);
  assert.deepEqual(startedBy(20, new Map([...procs, [40, { ppid: 21, args: '5 an office' }]]).set(10, { ppid: 40, args: '6 office' }), 10), [], 'an office it started is no job');
});
