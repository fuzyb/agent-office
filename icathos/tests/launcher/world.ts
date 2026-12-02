// A throwaway world for the release manager's tests: a local "upstream" repository standing in for
// fuzyb/agent-office, and a launcher home under the system temp folder. No network, no npm, no real app.
// Git runs isolated from the person's own git configuration (an empty global config, no system config).
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanEnv, run } from '../../launcher/process.js';
import { launcherHome, writeCurrent, type LauncherHome } from '../../launcher/release.js';

export interface World {
  root: string;
  upstream: string;
  home: LauncherHome;
  env: Record<string, string>;
  /** Write files in upstream and commit them on `branch` (default main); returns the new SHA. */
  commit(files: Record<string, string>, title: string, branch?: string): Promise<string>;
  /** Run git in a folder; throws on failure. */
  git(cwd: string, args: string[]): Promise<string>;
  dispose(): void;
}

export const BASE_FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'fake-office', devDependencies: { vite: '^8.0.0' } }, null, 2),
  'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/vite': { version: '8.0.0' } } }, null, 2),
  'icathos/package.json': JSON.stringify({ name: 'icathos', devDependencies: { electron: '45.5.0' } }, null, 2),
  'icathos/package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/electron': { version: '45.5.0' } } }, null, 2),
  'src/app.txt': 'version 1\n',
};

export async function makeWorld(): Promise<World> {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-launcher-'));
  const upstream = path.join(root, 'upstream');
  const home = launcherHome(path.join(root, 'LocalAppData'));
  const globalConfig = path.join(root, 'gitconfig');
  writeFileSync(globalConfig, '');
  const env = { ...cleanEnv(process.env), GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' };

  const git = async (cwd: string, args: string[]) => {
    const res = await run('git', ['-c', 'user.name=Launcher Test', '-c', 'user.email=launcher@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env });
    if (res.code !== 0) throw new Error(`git ${args[0]} failed: ${res.stderr.trim() || res.error}`);
    return res.stdout;
  };

  mkdirSync(upstream, { recursive: true });
  await git(upstream, ['init', '--quiet', '-b', 'main']);

  const commit = async (files: Record<string, string>, title: string, branch = 'main') => {
    const head = (await git(upstream, ['branch', '--show-current'])).trim();
    if (head !== branch) {
      const exists = (await git(upstream, ['branch', '--list', branch])).trim() !== '';
      await git(upstream, exists ? ['checkout', '--quiet', branch] : ['checkout', '--quiet', '-b', branch]);
    }
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(upstream, rel)), { recursive: true });
      writeFileSync(path.join(upstream, rel), text);
    }
    await git(upstream, ['add', '--all']);
    await git(upstream, ['commit', '--quiet', '--allow-empty', '-m', title]);
    const sha = (await git(upstream, ['rev-parse', 'HEAD'])).trim();
    if (branch !== 'main') await git(upstream, ['checkout', '--quiet', 'main']);
    return sha;
  };

  const dispose = () => {
    // Junctions first, one by one (never followed), then the throwaway folder.
    for (const dir of moduleDirs(home.releasesDir)) {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (lstatSync(p).isSymbolicLink()) unlinkSync(p);
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };

  return { root, upstream, home, env, commit, git, dispose };
}

function moduleDirs(releasesDir: string): string[] {
  const out: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(releasesDir);
  } catch {
    return out;
  }
  for (const n of names) {
    for (const sub of ['node_modules', path.join('icathos', 'node_modules')]) {
      const p = path.join(releasesDir, n, sub);
      try {
        if (lstatSync(p).isDirectory()) out.push(p);
      } catch {
        /* none */
      }
    }
  }
  return out;
}

/**
 * Stand in for the owner's first install of `sha` (which the release manager refuses to do itself): check it out
 * into releases\<sha>\ from the cache, give it a fake node_modules, and make it current.
 */
export async function installFirst(w: World, sha: string): Promise<string> {
  const dir = path.join(w.home.releasesDir, sha);
  mkdirSync(w.home.releasesDir, { recursive: true });
  await w.git(w.home.cacheRepo, ['worktree', 'add', '--detach', '--quiet', dir, sha]);
  const files: Record<string, string> = {
    'node_modules/vite/package.json': '{"name":"vite"}',
    'node_modules/@scope/pkg/index.js': 'export {};',
    'node_modules/.package-lock.json': '{}',
    'icathos/node_modules/electron/package.json': '{"name":"electron"}',
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  writeCurrent(w.home.currentFile, { sha, previous: null, at: '2026-12-01T00:00:00.000Z' });
  return dir;
}
