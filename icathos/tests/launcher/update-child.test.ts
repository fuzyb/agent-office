// L6: the update process (update-child.ts). Each step on stand-ins in a temp launcher home: the owner rule asked
// before and after every wait and last before the restart request; nothing done on a refusal. Then the real process,
// forked as the office forks it, asking the office's owner rule over IPC. No office, GitHub, build or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendRecord, launcherHome, writeCurrent, type CheckResult, type LauncherHome, type PrepareResult } from '../../launcher/release.js';
import { readRestartRequest, restartRequestFile } from '../../launcher/restart.js';
import {
  handleCheck, handleMessage, handlePrepare, handleRequest, homeFrom, parseOwnerStep, recheck, refusalOf, UPDATE_WHO, type ChildDeps, type OwnerStep, type Refusal,
} from '../../launcher/update-child.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const NOT_OWNER: Refusal = { code: 'not-owner', message: 'Only the owner can do this.' };

function home(t: { after(fn: () => void): void }): LauncherHome {
  const root = mkdtempSync(path.join(tmpdir(), 'icathos-upd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const h = launcherHome(path.join(root, 'LocalAppData'));
  mkdirSync(h.home, { recursive: true });
  writeCurrent(h.currentFile, { sha: OLD, previous: null, at: new Date(Date.now() - 86_400_000).toISOString() });
  return h;
}

interface Rig { deps: ChildDeps; calls: string[]; prepared: number }
/** Stand-ins: `owner` answers each re-check in turn (null = still the owner). */
function rig(o: { owner?: (Refusal | null)[]; connected?: () => boolean; prepare?: PrepareResult; tip?: string | null; built?: boolean } = {}): Rig {
  const answers = [...(o.owner ?? [])];
  const r: Rig = { calls: [], prepared: 0, deps: undefined as unknown as ChildDeps };
  r.deps = {
    connected: o.connected ?? (() => true),
    askOwner: async () => {
      r.calls.push('askOwner');
      return answers.length ? answers.shift()! : null;
    },
    check: async () => ({ kind: 'offer', current: OLD, tip: NEW, commits: [{ sha: NEW, title: 'A change' }], more: false }) as CheckResult,
    prepare: async (p) => {
      r.calls.push(`prepare:${p.sha.slice(0, 7)}:${p.who}`);
      r.prepared++;
      return o.prepare ?? { kind: 'ready', dir: 'x' };
    },
    tip: async () => {
      r.calls.push('tip');
      return o.tip === undefined ? NEW : o.tip;
    },
    releaseExists: () => true,
    steps: () => [],
    now: () => Date.now(),
  };
  return r;
}

const step = (h: LauncherHome, t: 'prepare' | 'request'): OwnerStep => ({ t, home: h, sha: NEW, by: 'Owner' });
const built = (h: LauncherHome) => appendRecord(h.recordFile, { who: UPDATE_WHO, from: OLD, to: NEW, step: 'build-and-test', result: 'ok' });

// ── The messages ─────────────────────────────────────────────────────────────────

test('homeFrom: only an absolute <LocalAppData>\\Icathos folder', () => {
  const local = path.join(tmpdir(), 'LA');
  assert.equal(homeFrom(path.join(local, 'Icathos'))?.home, path.join(local, 'Icathos'));
  for (const bad of [path.join(local, 'Other'), 'Icathos', '', 42, null, path.join(local, 'Icathos', 'launcher')]) assert.equal(homeFrom(bad), null, String(bad));
});

test('a prepare or request message: exactly t, home, sha and by; no proof, network or data folder ever crosses', (t) => {
  const h = home(t);
  const m = { t: 'prepare', home: h.home, sha: NEW, by: 'Owner' };
  assert.equal(parseOwnerStep(m)?.sha, NEW);
  for (const bad of [{ ...m, proof: 'k' }, { ...m, network: true }, { ...m, sha: 'main' }, { ...m, t: 'switch' }, { ...m, home: tmpdir() }, { ...m, by: '' }, { t: 'prepare' }]) {
    assert.equal(parseOwnerStep(bad), null, JSON.stringify(Object.keys(bad)));
  }
});

test('refusalOf: null, or a bounded code and message; anything else is not an answer', () => {
  assert.equal(refusalOf(null), null);
  assert.deepEqual(refusalOf(NOT_OWNER), NOT_OWNER);
  for (const bad of [undefined, {}, { code: '' , message: 'm' }, { code: 'x'.repeat(41), message: 'm' }, 'not-owner']) assert.equal(refusalOf(bad), undefined);
});

test('recheck: a closed channel is a refusal before and after the office answers', async () => {
  assert.equal((await recheck({ connected: () => false, askOwner: async () => null }))?.code, 'office-gone');
  let open = true;
  assert.equal((await recheck({ connected: () => open, askOwner: async () => ((open = false), null) }))?.code, 'office-gone');
  assert.equal((await recheck({ connected: () => true, askOwner: async () => { throw new Error('x'); } }))?.code, 'office-gone');
});

// ── prepare ──────────────────────────────────────────────────────────────────────

test('prepare: the owner rule first; refused, nothing is prepared', async (t) => {
  const r = rig({ owner: [NOT_OWNER] });
  const a = await handlePrepare(step(home(t), 'prepare'), r.deps);
  assert.deepEqual([a.ok, a.code], [false, 'not-owner']);
  assert.equal(r.prepared, 0);
  const gone = rig({ connected: () => false });
  assert.equal((await handlePrepare(step(home(t), 'prepare'), gone.deps)).code, 'office-gone');
  assert.equal(gone.prepared, 0);
});

test('prepare: asked again after the build; refused then, the build is kept but nothing restarts', async (t) => {
  const r = rig({ owner: [null, NOT_OWNER] });
  const a = await handlePrepare(step(home(t), 'prepare'), r.deps);
  assert.deepEqual(r.calls, ['askOwner', `prepare:bbbbbbb:${UPDATE_WHO}`, 'askOwner']);
  assert.equal(a.ok, false);
  assert.match(a.message, /kept, but nothing restarts/);
});

test("prepare: the release manager's answers, as the owner reads them", async (t) => {
  assert.deepEqual(await handlePrepare(step(home(t), 'prepare'), rig().deps), { ok: true, code: 'ready', message: 'bbbbbbb is built and tested.' });
  const pkg = await handlePrepare(step(home(t), 'prepare'), rig({ prepare: { kind: 'refused', reason: 'packages-changed', message: 'This update changes packages; installing them is yours to run.' } }).deps);
  assert.deepEqual([pkg.ok, pkg.code, pkg.message], [false, 'packages-changed', 'This update changes packages; installing them is yours to run.']);
  const failed = await handlePrepare(step(home(t), 'prepare'), rig({ prepare: { kind: 'failed', step: 'icathos:test', exit: 1, line: 'not ok 3', dir: null } }).deps);
  assert.match(failed.message, /didn't pass icathos:test: not ok 3\. Nothing was switched\./);
});

// ── request ──────────────────────────────────────────────────────────────────────

test("request: judged like the launcher would, then the owner rule last, right before it is written", async (t) => {
  const h = home(t);
  built(h);
  const r = rig();
  const a = await handleRequest(step(h, 'request'), r.deps);
  assert.deepEqual([a.ok, a.code], [true, 'requested']);
  assert.deepEqual(r.calls, ['tip', 'askOwner'], 'every wait first, the owner rule last');
  const written = readRestartRequest(h.home);
  assert.deepEqual([written?.sha, written?.by], [NEW, 'Owner']);
});

test('request: refused by the judgement (not built, not the tip), nothing is written and the owner is not even asked', async (t) => {
  const notBuilt = home(t);
  const r1 = rig();
  assert.match((await handleRequest(step(notBuilt, 'request'), r1.deps)).message, /build and self-test haven't passed/);
  const moved = home(t);
  built(moved);
  const r2 = rig({ tip: 'c'.repeat(40) });
  assert.match((await handleRequest(step(moved, 'request'), r2.deps)).message, /isn't main's latest commit/);
  for (const [h, r] of [[notBuilt, r1], [moved, r2]] as const) {
    assert.equal(existsSync(restartRequestFile(h.home)), false);
    assert.ok(!r.calls.includes('askOwner'));
  }
});

test('request: the owner rule refuses (or the office is gone) right before: nothing is written', async (t) => {
  for (const deps of [rig({ owner: [NOT_OWNER] }).deps, rig({ connected: () => false }).deps]) {
    const h = home(t);
    built(h);
    const a = await handleRequest(step(h, 'request'), deps);
    assert.equal(a.ok, false);
    assert.equal(existsSync(restartRequestFile(h.home)), false);
  }
});

// ── check, and anything else ─────────────────────────────────────────────────────

test('check: what the release manager found, from the current release; a bad home checks nothing', async (t) => {
  const h = home(t);
  const a = await handleCheck({ t: 'check', home: h.home }, rig().deps);
  assert.deepEqual([a.ok, a.code, a.check?.kind], [true, 'offer', 'offer']);
  assert.equal((await handleCheck({ t: 'check', home: tmpdir() }, rig().deps)).code, 'refused');
  assert.equal((await handleCheck({ t: 'check', home: h.home, extra: 1 }, rig().deps)).code, 'refused');
});

test('anything else is refused; a step that throws answers failed', async (t) => {
  for (const m of [null, 'prepare', { t: 'switch' }, { t: 'request' }]) assert.equal((await handleMessage(m, rig().deps)).code, 'refused');
  const h = home(t);
  const boom = rig();
  boom.deps.prepare = async () => { throw new Error('disk'); };
  assert.equal((await handleMessage({ t: 'prepare', home: h.home, sha: NEW, by: 'Owner' }, boom.deps)).code, 'failed');
});

test('the update process imports nothing of src/ and never touches the desktop proof', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'launcher', 'update-child.ts'), 'utf8');
  assert.doesNotMatch(src, /from '\.\.\/\.\.\/src\//);
  assert.doesNotMatch(src, /desktop-proof|proofNow|x-icathos-desktop-proof/);
});

// ── The real process ─────────────────────────────────────────────────────────────

test("the real process: a prepare asks the office's owner rule over IPC first, and stops on the office's refusal", async (t) => {
  const h = home(t);
  const child = fork(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'launcher', 'update-child.ts'), [], {
    execArgv: ['--import', import.meta.resolve('tsx')], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json', windowsHide: true,
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  const asked: unknown[] = [];
  const result = await new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no answer from the update process')), 30_000);
    child.on('message', (m: { t?: string; n?: number; result?: unknown }) => {
      if (m.t === 'recheck') {
        asked.push(m);
        child.send({ t: 'recheck', n: m.n, refusal: NOT_OWNER });
      } else if (m.t === 'result') {
        clearTimeout(timer);
        resolve(m.result);
      }
    });
    child.send({ t: 'prepare', home: h.home, sha: NEW, by: 'Owner' });
  });
  assert.deepEqual(asked, [{ t: 'recheck', n: 1 }]);
  assert.deepEqual(result, { ok: false, code: 'not-owner', message: 'Only the owner can do this. Nothing was prepared.' });
  assert.equal(existsSync(h.releasesDir), false, 'nothing staged');
});
