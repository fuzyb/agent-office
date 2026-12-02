// The release manager against throwaway local repositories: check (U-1), stage (U-1, U-6), build and test (U-2),
// current.json, and the update record. No network, no npm, no app restart.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import {
  CurrentFileError,
  ELECTRON_MESSAGE,
  MODULE_DIRS,
  PACKAGES_MESSAGE,
  STORE_MESSAGE,
  checkForUpdate,
  ensureCache,
  isInside,
  launcherHome,
  linkModules,
  prepareUpdate,
  readCurrent,
  readRecords,
  releasesDependedOn,
  rollbackCurrent,
  rolledBackShas,
  stageRelease,
  switchCurrent,
  appendRecord,
  writeCurrent,
  type Step,
} from '../../launcher/release.js';
import { pruneCandidates } from '../../launcher/decide.js';
import { BASE_FILES, fillStore, installFirst, installLegacy, makeWorld, storeOf, type World } from './world.js';

const yes = async () => true;
const none = new Set<string>();
const node = process.execPath;
/** A step that succeeds, writing a marker so a test can see it ran. */
const marker = (name: string): Step => ({ name, cwd: '.', command: node, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(name + '.ran')}, 'x')`] });
const failing = (name: string, code: number, err: string): Step => ({
  name,
  cwd: 'icathos',
  command: node,
  args: ['-e', `process.stdout.write('building...\\n'); process.stderr.write(${JSON.stringify(err)} + '\\n'); process.exit(${code})`],
});

describe('check (U-1, Decision 14)', () => {
  let w: World;
  let c1: string;
  before(async () => {
    w = await makeWorld();
    c1 = await w.commit(BASE_FILES, 'First release');
  });
  after(() => w.dispose());

  test('offers the main tip with the titles since the current release; changes nothing else', async () => {
    const res0 = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: null, checksPassed: yes, rolledBack: none });
    assert.equal(res0.kind, 'offer');
    await installFirst(w, c1);
    const evil = 'Map & echo pwned > owned.txt | $(whoami) `id` ; %PATH% "quoted" \'single\'';
    const c2 = await w.commit({ 'src/app.txt': 'version 2\n' }, 'Add the war table');
    const c3 = await w.commit({ 'src/app.txt': 'version 3\n' }, evil);
    const before = readFileSync(w.home.currentFile, 'utf8');
    const res = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: c1, checksPassed: yes, rolledBack: none });
    assert.equal(res.kind, 'offer');
    if (res.kind !== 'offer') return;
    assert.equal(res.tip, c3);
    assert.deepEqual(res.commits, [
      { sha: c3, title: evil },
      { sha: c2, title: 'Add the war table' },
    ]);
    assert.equal(res.more, false);
    // The title was data, never a command; checking wrote nothing outside the cache.
    assert.equal(existsSync(path.join(w.home.cacheRepo, 'owned.txt')), false);
    assert.equal(existsSync(path.join(process.cwd(), 'owned.txt')), false);
    assert.equal(readFileSync(w.home.currentFile, 'utf8'), before);
    assert.deepEqual(readdirSync(w.home.releasesDir), [c1]);
  });

  test('up to date when the current release is the tip', async () => {
    const tip = (await w.git(w.upstream, ['rev-parse', 'main'])).trim();
    const res = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: tip, checksPassed: yes, rolledBack: none });
    assert.deepEqual(res, { kind: 'up-to-date', current: tip, tip });
  });

  test("not offered while main's checks haven't passed, or can't be confirmed", async () => {
    const no = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: c1, checksPassed: async () => false, rolledBack: none });
    assert.equal(no.kind === 'not-offered' && no.reason, 'checks-not-passed');
    const asked: string[] = [];
    const unknown = await checkForUpdate({
      env: w.env,
      cacheRepo: w.home.cacheRepo,
      url: w.upstream,
      current: c1,
      checksPassed: async (sha) => {
        asked.push(sha);
        throw new Error('GitHub unreachable');
      },
      rolledBack: none,
    });
    assert.equal(unknown.kind === 'not-offered' && unknown.reason, 'checks-unknown');
    assert.deepEqual(asked, [(await w.git(w.upstream, ['rev-parse', 'main'])).trim()], 'only the main tip is asked about');
  });

  test('only main is ever offered: a branch, a pull request head or a newer side commit is not', async () => {
    const tip = (await w.git(w.upstream, ['rev-parse', 'main'])).trim();
    const side = await w.commit({ 'src/app.txt': 'unreviewed\n' }, 'Unreviewed work', 'feature');
    await w.git(w.upstream, ['update-ref', 'refs/pull/1/head', side]);
    const res = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: c1, checksPassed: yes, rolledBack: none });
    assert.equal(res.kind === 'offer' && res.tip, tip);
    assert.ok(res.kind === 'offer' && res.commits.every((c) => c.sha !== side));
    // The cache holds main and nothing else.
    const refs = (await w.git(w.home.cacheRepo, ['for-each-ref', '--format=%(refname)'])).trim().split('\n').filter(Boolean);
    assert.ok(refs.includes('refs/remotes/origin/main'));
    assert.ok(!refs.some((r) => r.includes('feature') || r.includes('pull')), refs.join(','));
  });

  test("a rolled-back tip isn't offered again until main moves", async () => {
    const tip = (await w.git(w.upstream, ['rev-parse', 'main'])).trim();
    appendRecord(w.home.recordFile, { who: 'owner', from: c1, to: tip, step: 'health', result: 'rolled-back', reason: 'no-version' });
    const rolled = rolledBackShas(readRecords(w.home.recordFile));
    const held = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: c1, checksPassed: yes, rolledBack: rolled });
    assert.equal(held.kind === 'not-offered' && held.reason, 'rolled-back');
    const moved = await w.commit({ 'src/app.txt': 'version 4\n' }, 'Fix the start');
    const again = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream, current: c1, checksPassed: yes, rolledBack: rolled });
    assert.equal(again.kind === 'offer' && again.tip, moved);
  });

  test('a cache pointing anywhere else offers nothing', async () => {
    const res = await checkForUpdate({ env: w.env, cacheRepo: w.home.cacheRepo, url: 'https://github.com/someone-else/agent-office.git', current: c1, checksPassed: yes, rolledBack: none });
    assert.equal(res.kind, 'error');
    assert.equal((await ensureCache({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream })).ok, true);
  });

  test("a cache folder that isn't itself a repository is refused, even inside another repository", async () => {
    const inside = path.join(w.upstream, 'not-a-cache');
    mkdirSync(inside);
    const res = await ensureCache({ env: w.env, cacheRepo: inside, url: w.upstream });
    assert.equal(res.ok, false);
  });

  test('an unreachable repository is an error, not an offer', async () => {
    const other = launcherHome(path.join(w.root, 'Other'));
    const res = await checkForUpdate({ env: w.env, cacheRepo: other.cacheRepo, url: path.join(w.root, 'no-such-repo'), current: null, checksPassed: yes, rolledBack: none });
    assert.equal(res.kind, 'error');
  });
});

describe('stage (U-1, U-6)', () => {
  let w: World;
  let c1: string;
  let store: string;
  before(async () => {
    w = await makeWorld();
    c1 = await w.commit(BASE_FILES, 'First release');
    await ensureCache({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream });
    await w.git(w.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    await installFirst(w, c1);
    store = await storeOf(w, c1);
  });
  after(() => w.dispose());

  const fetchMain = () => w.git(w.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const stage = (sha: string) =>
    stageRelease({ env: w.env, cacheRepo: w.home.cacheRepo, releasesDir: w.home.releasesDir, modulesDir: w.home.modulesDir, sha, current: readCurrent(w.home.currentFile) });

  test('refuses anything but a full SHA', async () => {
    for (const bad of ['main', 'HEAD', 'origin/main', c1.toUpperCase(), c1.slice(0, 7), `../${c1}`, `${c1} --force`, '-n', '']) {
      const res = await stage(bad);
      assert.equal(res.kind === 'refused' && res.reason, 'bad-sha', bad);
    }
  });

  test('stages the main tip beside the current release, its packages linked by junctions into the shared store', async () => {
    const c2 = await w.commit({ 'src/app.txt': 'version 2\n' }, 'Second release');
    await fetchMain();
    const res = await stage(c2);
    assert.equal(res.kind, 'staged');
    if (res.kind !== 'staged') return;
    assert.equal(res.dir, path.join(w.home.releasesDir, c2));
    assert.equal(res.reused, false);
    assert.equal(res.linked, 3); // vite, @scope, electron
    assert.equal(readFileSync(path.join(res.dir, 'src/app.txt'), 'utf8').replace(/\r\n/g, '\n'), 'version 2\n');
    assert.equal((await w.git(res.dir, ['rev-parse', 'HEAD'])).trim(), c2);
    for (const rel of ['node_modules/vite', 'node_modules/@scope', 'icathos/node_modules/electron']) {
      const p = path.join(res.dir, rel);
      assert.ok(lstatSync(p).isSymbolicLink(), `${rel} is a junction`);
      assert.equal(realpathSync(p).toLowerCase(), realpathSync(path.join(store, rel)).toLowerCase(), `${rel} lives in the store`);
      assert.ok(!isInside(w.home.releasesDir, realpathSync(p)), `${rel} is in no release folder`);
    }
    assert.ok(lstatSync(path.join(res.dir, 'node_modules/.package-lock.json')).isFile(), 'a file entry is copied');
    // The current release is untouched.
    assert.equal(readCurrent(w.home.currentFile)?.sha, c1);
    // Staging the same release again reuses the clean folder.
    const again = await stage(c2);
    assert.equal(again.kind === 'staged' && again.reused, true);
  });

  test("a leftover folder that isn't a clean checkout of the release is kept, not reused", async () => {
    const tip = (await w.git(w.upstream, ['rev-parse', 'main'])).trim();
    writeFileSync(path.join(w.home.releasesDir, tip, 'src/app.txt'), 'edited by hand\n');
    const res = await stage(tip);
    assert.equal(res.kind === 'refused' && res.reason, 'folder-taken');
    assert.equal(readFileSync(path.join(w.home.releasesDir, tip, 'src/app.txt'), 'utf8'), 'edited by hand\n');
    await w.git(path.join(w.home.releasesDir, tip), ['checkout', '--quiet', '--', 'src/app.txt']);
  });

  test('refuses a branch commit, or a main commit that is no longer the tip', async () => {
    const side = await w.commit({ 'src/app.txt': 'unreviewed\n' }, 'Unreviewed work', 'feature');
    const oldTip = (await w.git(w.upstream, ['rev-parse', 'main'])).trim();
    await w.commit({ 'src/app.txt': 'version 3\n' }, 'Third release');
    await fetchMain();
    for (const sha of [side, oldTip, c1]) {
      const res = await stage(sha);
      assert.equal(res.kind === 'refused' && res.reason, 'not-main-tip', sha);
    }
    assert.equal(existsSync(path.join(w.home.releasesDir, side)), false);
  });

  test('a changed lockfile stops the update with the reason, creating nothing (Decision 15)', async () => {
    for (const lock of ['package-lock.json', 'icathos/package-lock.json']) {
      const sha = await w.commit({ [lock]: `${BASE_FILES[lock]}\n` }, `Change ${lock}`);
      await fetchMain();
      const res = await stage(sha);
      assert.deepEqual(res, { kind: 'refused', reason: 'packages-changed', message: PACKAGES_MESSAGE });
      assert.equal(existsSync(path.join(w.home.releasesDir, sha)), false);
      await w.commit({ [lock]: BASE_FILES[lock] }, `Restore ${lock}`);
    }
  });

  test("a changed Electron pin stops the update, even if the lockfile didn't change", async () => {
    const pinned = JSON.stringify({ name: 'icathos', devDependencies: { electron: '46.0.0' } }, null, 2);
    const sha = await w.commit({ 'icathos/package.json': pinned }, 'Electron 46');
    await fetchMain();
    const res = await stage(sha);
    assert.deepEqual(res, { kind: 'refused', reason: 'electron-changed', message: ELECTRON_MESSAGE });
    assert.equal(existsSync(path.join(w.home.releasesDir, sha)), false);
    await w.commit({ 'icathos/package.json': BASE_FILES['icathos/package.json'] }, 'Back to Electron 45');
  });

  test('the first install is refused: it is the owner’s to run', async () => {
    const tip = await w.commit({ 'src/app.txt': 'version 5\n' }, 'Fifth');
    await fetchMain();
    const res = await stageRelease({ env: w.env, cacheRepo: w.home.cacheRepo, releasesDir: w.home.releasesDir, modulesDir: w.home.modulesDir, sha: tip, current: null });
    assert.equal(res.kind === 'refused' && res.reason, 'no-current');
  });

  test("a package set that isn't in the shared store is refused, creating nothing: installing it is the owner's", async () => {
    const tip = (await w.git(w.upstream, ['rev-parse', 'main'])).trim();
    const res = await stageRelease({ env: w.env, cacheRepo: w.home.cacheRepo, releasesDir: w.home.releasesDir, modulesDir: path.join(w.root, 'no-store-here'), sha: tip, current: readCurrent(w.home.currentFile) });
    assert.deepEqual(res, { kind: 'refused', reason: 'no-package-store', message: STORE_MESSAGE });
    assert.equal(existsSync(path.join(w.root, 'no-store-here')), false, 'nothing is created');
  });
});

describe('pruning never takes what the current or previous release runs on (Reviewer D, fuzyb/agent-office#48)', () => {
  let w: World;
  before(async () => {
    w = await makeWorld();
  });
  after(() => w.dispose());

  const fetchMain = () => w.git(w.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const stageAndSwitch = async (sha: string) => {
    await fetchMain();
    const res = await stageRelease({ env: w.env, cacheRepo: w.home.cacheRepo, releasesDir: w.home.releasesDir, modulesDir: w.home.modulesDir, sha, current: readCurrent(w.home.currentFile) });
    assert.equal(res.kind, 'staged', JSON.stringify(res));
    switchCurrent(w.home.currentFile, sha);
  };
  /** Every real path the release's packages (its linked folder entries) resolve to. */
  const packagePaths = (sha: string) =>
    MODULE_DIRS.flatMap((sub) => {
      const dir = path.join(w.home.releasesDir, sha, sub);
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .map((e) => path.join(dir, e))
        .filter((p) => lstatSync(p).isSymbolicLink() || lstatSync(p).isDirectory())
        .map((p) => realpathSync(p));
    });

  test("D's chained staging, r1 → r4: every release links into the store, so the oldest can go and nothing current or previous runs on does", async () => {
    const r1 = await w.commit(BASE_FILES, 'r1');
    await ensureCache({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream });
    await fetchMain();
    await installFirst(w, r1);
    const r2 = await w.commit({ 'src/app.txt': 'r2\n' }, 'r2');
    await stageAndSwitch(r2);
    const r3 = await w.commit({ 'src/app.txt': 'r3\n' }, 'r3');
    await stageAndSwitch(r3);
    const r4 = await w.commit({ 'src/app.txt': 'r4\n' }, 'r4');
    await stageAndSwitch(r4);
    const cur = readCurrent(w.home.currentFile)!;
    assert.deepEqual([cur.sha, cur.previous], [r4, r3]);

    // Every release's packages resolve into the shared store, never into another release's folder.
    const store = realpathSync(await storeOf(w, r4));
    const releases = realpathSync(w.home.releasesDir);
    for (const sha of [r1, r2, r3, r4]) {
      const paths = packagePaths(sha);
      assert.ok(paths.length >= 3, `${sha.slice(0, 7)} has its packages`);
      for (const p of paths) {
        assert.ok(isInside(store, p), `${sha.slice(0, 7)}: ${p} is in the store`);
        assert.ok(!isInside(releases, p), `${sha.slice(0, 7)}: ${p} is in no release folder`);
      }
    }

    const folders = [r1, r2, r3, r4].map((name, i) => ({ name, stagedAt: i + 1 }));
    const dependedOn = releasesDependedOn(w.home.releasesDir, [cur.sha, cur.previous!]);
    assert.deepEqual([...dependedOn], [], 'with the store, the current and previous releases depend on no other release');
    const offered = pruneCandidates(folders, cur, dependedOn, 2);
    assert.deepEqual(offered, [r2, r1]);
    // The proof that matters: nothing the current or previous release resolves into is inside an offered folder.
    for (const name of offered) {
      for (const p of [...packagePaths(cur.sha), ...packagePaths(cur.previous!)]) {
        assert.ok(!isInside(path.join(releases, name), p), `${p} would go with ${name.slice(0, 7)}`);
      }
    }
  });

  test('a new release links to the store even when the current one holds packages itself: it never chains into a release', async () => {
    const w3 = await makeWorld();
    try {
      const r1 = await w3.commit(BASE_FILES, 'r1');
      await ensureCache({ env: w3.env, cacheRepo: w3.home.cacheRepo, url: w3.upstream });
      await w3.git(w3.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
      await installLegacy(w3, r1); // r1 holds real packages, as before the store
      const store = realpathSync(await fillStore(w3, r1));
      const r2 = await w3.commit({ 'src/app.txt': 'r2\n' }, 'r2');
      await w3.git(w3.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
      const res = await stageRelease({ env: w3.env, cacheRepo: w3.home.cacheRepo, releasesDir: w3.home.releasesDir, modulesDir: w3.home.modulesDir, sha: r2, current: readCurrent(w3.home.currentFile) });
      assert.equal(res.kind, 'staged');
      for (const rel of ['node_modules/vite', 'node_modules/@scope', 'icathos/node_modules/electron']) {
        const real = realpathSync(path.join(w3.home.releasesDir, r2, rel));
        assert.ok(isInside(store, real), `${rel} resolves into the store, not into r1`);
      }
      assert.deepEqual([...releasesDependedOn(w3.home.releasesDir, [r2])], [], 'r2 depends on no release');
    } finally {
      w3.dispose();
    }
  });

  test('the safety net: a release holding packages that later ones run on (the layout before the store) is never offered', async () => {
    const w2 = await makeWorld();
    try {
      const r1 = await w2.commit(BASE_FILES, 'r1');
      await ensureCache({ env: w2.env, cacheRepo: w2.home.cacheRepo, url: w2.upstream });
      await w2.git(w2.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
      const r1dir = await installLegacy(w2, r1);
      // r2, r3 and r4 linked the old way, entry by entry into r1's own packages (D's chain).
      const shas = [r1];
      for (const n of [2, 3, 4]) {
        const sha = await w2.commit({ 'src/app.txt': `r${n}\n` }, `r${n}`);
        await w2.git(w2.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
        const dir = path.join(w2.home.releasesDir, sha);
        await w2.git(w2.home.cacheRepo, ['worktree', 'add', '--detach', '--quiet', dir, sha]);
        const from = path.join(w2.home.releasesDir, shas[shas.length - 1]);
        for (const sub of MODULE_DIRS) linkModules(path.join(from, sub), path.join(dir, sub));
        shas.push(sha);
      }
      const [, r2, r3, r4] = shas;
      assert.ok(realpathSync(path.join(w2.home.releasesDir, r4, 'node_modules/vite')).toLowerCase().startsWith(realpathSync(r1dir).toLowerCase()), 'D: r4 resolves into r1');
      const cur = { sha: r4, previous: r3 };
      const dependedOn = releasesDependedOn(w2.home.releasesDir, [r4, r3]);
      assert.deepEqual([...dependedOn], [r1]);
      const folders = shas.map((name, i) => ({ name, stagedAt: i + 1 }));
      assert.deepEqual(pruneCandidates(folders, cur, dependedOn, 2), [r2], 'r1 holds what r4 and r3 run on: never offered');
      assert.deepEqual(pruneCandidates(folders, cur, [], 2), [r2, r1], 'without the safety net, r1 would be offered (D)');
    } finally {
      w2.dispose();
    }
  });
});

describe('build and test, then no switch on failure (U-2, U-6)', () => {
  let w: World;
  let c1: string;
  before(async () => {
    w = await makeWorld();
    c1 = await w.commit(BASE_FILES, 'First release');
    await ensureCache({ env: w.env, cacheRepo: w.home.cacheRepo, url: w.upstream });
    await w.git(w.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    await installFirst(w, c1);
  });
  after(() => w.dispose());

  const next = async (title: string, files: Record<string, string> = { 'src/app.txt': `${title}\n` }) => {
    const sha = await w.commit(files, title);
    await w.git(w.home.cacheRepo, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    return sha;
  };

  test('a failing step stops there: the reason is recorded, the folder kept, current.json untouched', async () => {
    const sha = await next('Breaks the build');
    const before = readFileSync(w.home.currentFile);
    const res = await prepareUpdate({
      env: w.env,
      home: w.home,
      sha,
      who: 'owner, from the Icathos window',
      steps: [marker('one'), failing('two', 3, `src/x.ts(1,1): error TS2304: Cannot find name ${'ghp_'}${'abcdefghij'.repeat(3)}012345`), marker('three')],
    });
    assert.equal(res.kind, 'failed');
    if (res.kind !== 'failed') return;
    assert.equal(res.step, 'two');
    assert.equal(res.exit, 3);
    assert.equal(res.line, 'src/x.ts(1,1): error TS2304: Cannot find name [redacted]');
    assert.equal(res.dir, path.join(w.home.releasesDir, sha));
    assert.ok(existsSync(path.join(res.dir, 'one.ran')), 'the first step ran');
    assert.ok(!existsSync(path.join(res.dir, 'three.ran')), 'nothing ran after the failure');
    assert.ok(existsSync(res.dir), 'the folder is kept for diagnosis');
    assert.deepEqual(readFileSync(w.home.currentFile), before, 'current.json is byte-for-byte unchanged');
    const recs = readRecords(w.home.recordFile).slice(-2);
    assert.deepEqual(
      recs.map((r) => [r.step, r.result, r.from, r.to, r.exit]),
      [
        ['stage', 'ok', c1, sha, undefined],
        ['two', 'failed', c1, sha, 3],
      ],
    );
  });

  test('a passing build is ready, and still never switches', async () => {
    const sha = await next('Builds fine');
    const before = readFileSync(w.home.currentFile);
    const res = await prepareUpdate({ env: w.env, home: w.home, sha, who: 'owner', steps: [marker('one'), marker('two')] });
    assert.deepEqual(res, { kind: 'ready', dir: path.join(w.home.releasesDir, sha) });
    assert.deepEqual(readFileSync(w.home.currentFile), before);
    assert.deepEqual(readRecords(w.home.recordFile).slice(-1).map((r) => [r.step, r.result]), [['build-and-test', 'ok']]);
  });

  test('a lockfile change is refused before any step runs: nothing is ever installed', async () => {
    const sha = await next('New dependency', { 'package-lock.json': `${BASE_FILES['package-lock.json']}\n` });
    const res = await prepareUpdate({ env: w.env, home: w.home, sha, who: 'owner', steps: [marker('install')] });
    assert.deepEqual(res, { kind: 'refused', reason: 'packages-changed', message: PACKAGES_MESSAGE });
    assert.equal(existsSync(path.join(w.home.releasesDir, sha)), false);
    assert.deepEqual(readRecords(w.home.recordFile).slice(-1).map((r) => [r.step, r.result, r.reason]), [['stage', 'refused', PACKAGES_MESSAGE]]);
  });

  test('a step that would run outside the release folder is refused', async () => {
    const sha = await next('Odd step', { 'package-lock.json': BASE_FILES['package-lock.json'] });
    const escape = { ...marker('escape'), cwd: '..' as unknown as '.' };
    const res = await prepareUpdate({ env: w.env, home: w.home, sha, who: 'owner', steps: [escape] });
    assert.equal(res.kind === 'failed' && res.step, 'escape');
    assert.ok(!existsSync(path.join(w.home.releasesDir, 'escape.ran')));
  });
});

describe('current.json', () => {
  let w: World;
  before(async () => {
    w = await makeWorld();
  });
  after(() => w.dispose());
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);

  test('none yet reads as null; switch and rollback keep {sha, previous, at}', () => {
    const file = path.join(w.root, 'one', 'current.json');
    assert.equal(readCurrent(file), null);
    assert.deepEqual(switchCurrent(file, a, () => 0), { sha: a, previous: null, at: '1970-01-01T00:00:00.000Z' });
    assert.deepEqual(switchCurrent(file, b, () => 1000), { sha: b, previous: a, at: '1970-01-01T00:00:01.000Z' });
    assert.deepEqual(readCurrent(file), { sha: b, previous: a, at: '1970-01-01T00:00:01.000Z' });
    assert.deepEqual(rollbackCurrent(file, () => 2000), { from: b, to: a });
    assert.deepEqual(readCurrent(file), { sha: a, previous: null, at: '1970-01-01T00:00:02.000Z' });
    assert.throws(() => rollbackCurrent(file), CurrentFileError, 'no previous to go back to');
    assert.deepEqual(readdirSync(path.dirname(file)), ['current.json'], 'no temporary file is left behind');
  });

  test('writes are whole-file replacements and refuse invalid values', () => {
    const file = path.join(w.root, 'two', 'current.json');
    writeCurrent(file, { sha: a, previous: c, at: 'now' });
    assert.throws(() => writeCurrent(file, { sha: 'main', previous: null, at: 'now' }), CurrentFileError);
    assert.throws(() => writeCurrent(file, { sha: a, previous: '../x', at: 'now' }), CurrentFileError);
    assert.throws(() => switchCurrent(file, 'HEAD'), CurrentFileError);
    assert.deepEqual(readCurrent(file), { sha: a, previous: c, at: 'now' });
  });

  test('a damaged current.json is an error, never a guess', () => {
    const file = path.join(w.root, 'three.json');
    for (const text of ['{', '[]', 'null', JSON.stringify({ sha: 'main', previous: null, at: 'x' }), JSON.stringify({ sha: a, previous: 7, at: 'x' })]) {
      writeFileSync(file, text);
      assert.throws(() => readCurrent(file), CurrentFileError, text);
    }
  });
});

describe('the update record', () => {
  test('keeps only SHAs, the step, the result, an exit code and a redacted line', async () => {
    const w = await makeWorld();
    try {
      const sha = 'd'.repeat(40);
      const rec = appendRecord(w.home.recordFile, {
        who: 'owner\nPASSWORD=hunter2hunter2',
        from: '../../etc',
        to: sha,
        step: 'build:client',
        result: 'failed',
        reason: 'fetch https://user:s3cr3t-value@github.com/x failed\nsecond line',
        exit: 1.5,
      });
      assert.deepEqual(rec, {
        at: rec.at,
        who: 'owner PASSWORD=[redacted]',
        from: null,
        to: sha,
        step: 'build:client',
        result: 'failed',
        reason: 'fetch https://[redacted]@github.com/x failed second line',
        exit: null,
      });
      writeFileSync(w.home.recordFile, `${readFileSync(w.home.recordFile, 'utf8')}{"torn`);
      assert.equal(readRecords(w.home.recordFile).length, 1);
      assert.deepEqual([...rolledBackShas([{ ...rec, result: 'rolled-back' }])], [sha]);
    } finally {
      w.dispose();
    }
  });

  test('isInside keeps paths in their folder', () => {
    assert.equal(isInside('C:/x/releases', 'C:/x/releases/abc'), true);
    assert.equal(isInside('C:/x/releases', 'C:/x/releases'), false);
    assert.equal(isInside('C:/x/releases', 'C:/x/releases/../current.json'), false);
    assert.equal(isInside('C:/x/releases', 'C:/x/releases-other/abc'), false);
  });
});
