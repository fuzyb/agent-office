// S4-U2: the launcher stub's health gate and automatic rollback (plan section 3.3, U-3), on a stand-in clock,
// stand-in shells and a stand-in office that knows which release's office holds the port: no Electron, no office,
// no network, and every file in a temp folder.
// U-3 asks for three releases by name: one whose backend exits at once, one that never answers /api/version, and
// one whose renderer never sends app.ready. All three roll back by themselves. Reviewer D's two majors
// (fuzyb/agent-office#76) are here too: two launches at once, and a failed office that outlives its shell.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EXIT_WATCH_MS, GATE_MS } from '../../launcher/decide.js';
import { APP_READY_LINE, type GateDeps, type OfficeAnswer } from '../../launcher/gate.js';
import { LOCK_MAX_MS, LOCK_NAME, parseLock, staleWhy, takeLock, type LockEnv } from '../../launcher/lock.js';
import { launcherHome, readCurrent, readRecords, rolledBackShas, writeCurrent } from '../../launcher/release.js';
import { backendPidLine, createLifecycleInput } from '../../shell/lifecycle.js';
import {
  backendPidOf, bannerFile, GATE_STEP, HANDED_OFF_STEP, launch, nodeShell, OFFICE_PORT, PORT_FREE_MS, PREVIOUS_CHECK_MS, ROLLBACK_START_STEP,
  SHELL_FOCUS_LINE, SHELL_LINES, SHELL_QUIT_FOR_UPDATE_LINE, shellEnv, shellLine, electronExe, spawnFailureOf, type ShellLine, type SpawnFailure, type Started, type StubDeps,
} from '../../launcher/stub.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

const ok = (body: unknown): OfficeAnswer => ({ status: 200, body: JSON.stringify(body) });
const healthy = () => ok({ ok: true });
const versionIs = (sha: string | null) => () => ok({ sha });

/** The office on the port: whose it is, and what it answers (by ms since the new release started). */
interface Office { owner: FakeShell | 'other'; health: (ms: number) => OfficeAnswer; version: (ms: number) => OfficeAnswer }

interface Scenario {
  /** The new release's office answers; none at all when both are absent. */
  health?: (ms: number) => OfficeAnswer;
  version?: (ms: number) => OfficeAnswer;
  /** The new shell exits as soon as it starts. */
  exitsAtOnce?: boolean;
  /** The new shell reports its backend's pid (default: when its office comes up). */
  reportsBackend?: boolean;
  /** When (ms after start) the new shell says app.ready; never when undefined. */
  appReadyAt?: number;
  /** The new release's office keeps the port even after stop(): the backend can't be stopped. */
  unkillable?: boolean;
  /** Another instance of the new release already holds the port, started elsewhere. */
  otherInstance?: boolean;
  /** What the previous release answers as its version (default: itself). */
  previousVersion?: string;
  /** The old release's office still holds the port at first, and leaves it after this many ms (a slow quit). */
  oldOfficeQuitsAfter?: number;
}

/** A stand-in shell. Like the real one (stub.ts nodeShell), an exit that already happened is told to late listeners. */
class FakeShell implements Started {
  stopped = false;
  backend: number | null = null;
  /** Whether the stub asked this start for its own backend (gated, or the previous release after a rollback). */
  ownBackend = false;
  sent: string[] = [];
  send(line: ShellLine) { this.sent.push(line); return true; }
  private lines: ((l: string) => void)[] = [];
  private exits: ((c: number | null) => void)[] = [];
  private exited: number | null | undefined;
  constructor(readonly sha: string, private onStop: (s: FakeShell) => void) {}
  onLine(cb: (l: string) => void) { this.lines.push(cb); }
  onExit(cb: (c: number | null) => void) { if (this.exited !== undefined) cb(this.exited); else this.exits.push(cb); }
  backendPid() { return this.backend; }
  say(line: string) { for (const cb of this.lines) cb(line); }
  exit(code: number | null) { this.exited = code; for (const cb of this.exits) cb(code); }
  async stop() { this.stopped = true; this.onStop(this); }
}

function world(t: { after(fn: () => void): void }, current: { sha: string; previous: string | null } | null, sc: Scenario = {}, sharedDir?: string) {
  const dir = sharedDir ?? mkdtempSync(path.join(tmpdir(), 'icathos-stub-'));
  if (!sharedDir) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = launcherHome(dir);
  if (current) writeCurrent(home.currentFile, { ...current, at: '2026-12-02T00:00:00.000Z' });
  const clock = { now: 1_000_000 };
  const started: FakeShell[] = [];
  let startedAt = clock.now;
  const t0 = clock.now;
  let office: Office | null = sc.otherInstance ? { owner: 'other', health: healthy, version: versionIs(NEW) }
    : sc.oldOfficeQuitsAfter !== undefined ? { owner: 'other', health: healthy, version: versionIs(OLD) } : null;
  const stopShell = (s: FakeShell) => {
    if (office && office.owner === s && !sc.unkillable) office = null;
  };
  const gate: GateDeps = {
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
      if (sc.oldOfficeQuitsAfter !== undefined && office?.owner === 'other' && clock.now - t0 >= sc.oldOfficeQuitsAfter) office = null;
      const shell = started[started.length - 1];
      if (shell && shell.sha === NEW && sc.appReadyAt !== undefined && clock.now - startedAt >= sc.appReadyAt) shell.say(APP_READY_LINE);
    },
    get: async (p) => {
      if (!office) return null;
      const ms = clock.now - startedAt;
      return p === '/api/health' ? office.health(ms) : office.version(ms);
    },
  };
  const deps: StubDeps = {
    home,
    start: (sha, ownBackend) => {
      const s = new FakeShell(sha, stopShell);
      s.ownBackend = ownBackend === true;
      started.push(s);
      if (sha === NEW) {
        startedAt = clock.now;
        const comesUp = !!(sc.health || sc.version);
        if (comesUp && office === null) office = { owner: s, health: sc.health ?? (() => null), version: sc.version ?? (() => null) };
        if (sc.reportsBackend ?? comesUp) s.backend = 4242;
        if (sc.exitsAtOnce) s.exit(1);
      } else if (office === null) {
        office = { owner: s, health: healthy, version: versionIs(sc.previousVersion ?? sha) };
      }
      return s;
    },
    gate,
    now: () => clock.now,
  };
  return { home, dir, deps, started, clock };
}

const records = (w: { home: { recordFile: string } }) => readRecords(w.home.recordFile).map((r) => [r.step, r.result, r.from, r.to, r.reason ?? null]);

// ── Kept, started ────────────────────────────────────────────────────────────────

test('a release that passes every gate is kept and recorded; the next start runs it without a gate', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  const out = await launch(w.deps);
  assert.equal(out.kind, 'kept');
  assert.ok(w.clock.now - 1_000_000 >= EXIT_WATCH_MS, 'watched for the full two minutes');
  assert.deepEqual(w.started.map((s) => s.sha), [NEW]);
  assert.deepEqual(readCurrent(w.home.currentFile), { sha: NEW, previous: OLD, at: '2026-12-02T00:00:00.000Z' }, 'current.json untouched');
  assert.deepEqual(records(w), [[GATE_STEP, 'ok', OLD, NEW, null]]);
  assert.equal(existsSync(bannerFile(w.home.home)), false);
  assert.equal(existsSync(path.join(w.home.home, LOCK_NAME)), false, 'the lock is released');
  assert.equal((await launch(w.deps)).kind, 'started', 'passed once: no gate again');
});

test('no previous release: started, not gated (there is nothing to roll back to)', async (t) => {
  const w = world(t, { sha: NEW, previous: null }, { exitsAtOnce: true });
  assert.equal((await launch(w.deps)).kind, 'started');
  assert.deepEqual(readRecords(w.home.recordFile), []);
});

test('no current.json, or one that is not valid: nothing is started, and it says why', async (t) => {
  const none = world(t, null);
  assert.deepEqual(await launch(none.deps), { kind: 'no-release', message: 'No release is installed yet.' });
  assert.deepEqual(none.started, []);
  const bad = world(t, null);
  mkdirSync(path.dirname(bad.home.currentFile), { recursive: true });
  writeFileSync(bad.home.currentFile, '{"sha":"main"}');
  assert.equal((await launch(bad.deps)).kind, 'no-release');
  assert.deepEqual(bad.started, []);
});

// ── U-3: rollbacks ───────────────────────────────────────────────────────────────

for (const [name, sc, reason] of [
  // U-3 (1): the backend (and so the shell) exits at once: nothing ever answers.
  ['a release whose backend exits at once', { exitsAtOnce: true }, 'exited'],
  // U-3 (2): the office answers health but never says its version.
  ['a release that never answers /api/version', { health: healthy, version: () => null, appReadyAt: 1_000 }, 'no-version'],
  // U-3 (3): the office is fine, but the renderer never sends app.ready.
  ['a release whose renderer never sends app.ready', { health: healthy, version: versionIs(NEW) }, 'no-app-ready'],
  ['a release where another version answers', { health: healthy, version: versionIs('c'.repeat(40)), appReadyAt: 1_000 }, 'wrong-version'],
  ['a release whose office never answers at all', { reportsBackend: true }, 'no-health'],
  ['a release whose version answer is null (not a git checkout)', { health: healthy, version: versionIs(null), appReadyAt: 1_000 }, 'no-version'],
] as const) {
  test(`U-3: ${name} rolls back by itself, and the previous release answers as itself`, async (t) => {
    const w = world(t, { sha: NEW, previous: OLD }, sc as Scenario);
    const out = await launch(w.deps);
    assert.equal(out.kind, 'rolled-back');
    if (out.kind !== 'rolled-back') return;
    assert.equal(out.reason, reason);
    if (reason !== 'exited' && reason !== 'wrong-version') assert.ok(w.clock.now - 1_000_000 >= GATE_MS, 'waited the 90 s gate first');
    assert.deepEqual(w.started.map((s) => s.sha), [NEW, OLD]);
    assert.equal(w.started[0].stopped, true, 'what this stub started was stopped');
    assert.equal(out.child, w.started[1]);
    assert.equal(out.previousOk, true);
    const cur = readCurrent(w.home.currentFile);
    assert.deepEqual([cur?.sha, cur?.previous], [OLD, null]);
    assert.deepEqual(records(w), [[GATE_STEP, 'rolled-back', OLD, NEW, reason], [ROLLBACK_START_STEP, 'ok', NEW, OLD, null]]);
    assert.deepEqual([...rolledBackShas(readRecords(w.home.recordFile))], [NEW], 'the failed release, never the previous');
    const banner = JSON.parse(readFileSync(bannerFile(w.home.home), 'utf8')) as { text: string };
    assert.equal(banner.text, out.banner);
    assert.match(banner.text, /^The update to bbbbbbb didn't start \(.+\)\. You're back on aaaaaaa\.$/);
    assert.equal(existsSync(path.join(w.home.home, LOCK_NAME)), false, 'the lock is released');
  });
}

// ── Reviewer D, major 1: two launches at once ────────────────────────────────────

test('two launches at once: the second starts nothing and judges nothing; the healthy release is kept, not banned', async (t) => {
  const first = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  // The second launch shares the launcher home; its shell would quit on the single-instance lock at once.
  const second = world(t, null, { exitsAtOnce: true }, first.dir);
  const a = launch(first.deps); // takes the lock and starts gating
  const b = await launch(second.deps);
  assert.deepEqual(b, { kind: 'busy' });
  assert.deepEqual(second.started, [], 'the second launch started no shell');
  assert.equal((await a).kind, 'kept');
  assert.equal(readCurrent(first.home.currentFile)?.sha, NEW, 'current.json was never reverted');
  assert.deepEqual(records(first), [[GATE_STEP, 'ok', OLD, NEW, null]], 'one verdict only');
  assert.deepEqual([...rolledBackShas(readRecords(first.home.recordFile))], [], 'the healthy release is not banned');
});

test('a stub that waited for the lock reads again under it: what the first decided is not judged twice', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  // Read outside the lock says "gate it"; by the time it holds the lock, the first stub has kept it.
  const deps: StubDeps = {
    ...w.deps,
    lock: () => {
      writeFileSync(w.home.recordFile, `${JSON.stringify({ at: 'x', who: 'launcher', from: OLD, to: NEW, step: GATE_STEP, result: 'ok' })}\n`);
      return takeLock(w.home.home);
    },
  };
  const out = await launch(deps);
  assert.equal(out.kind, 'started', 'started, not gated again');
  assert.deepEqual(records(w), [[GATE_STEP, 'ok', OLD, NEW, null]]);
  assert.equal(existsSync(path.join(w.home.home, LOCK_NAME)), false, 'the lock is released on that path too');
});

// ── Reviewer C (comment 7354068340): a lock never locks Icathos out, and a live holder's is never taken ──

const BOOT = 1_700_000_000_000;
const NOW = BOOT + 3_600_000;
/** A stand-in machine: this stub's pid, the clock, when the machine started, and which pids run. */
const machine = (pid: number, o: Partial<{ now: number; boot: number; runs: (p: number) => boolean }> = {}): LockEnv => ({
  pid, now: () => o.now ?? NOW, boot: () => o.boot ?? BOOT, runs: o.runs ?? (() => true),
});
const lockDir = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const lockText = (pid: number, at: number, boot = BOOT) => `${JSON.stringify({ pid, at, boot })}\n`;

test('the lock records its pid, when it was taken and when the machine started; a release removes only its own', (t) => {
  const dir = lockDir(t);
  const lock = takeLock(dir, machine(1234))!;
  assert.ok(lock);
  assert.deepEqual(parseLock(readFileSync(path.join(dir, LOCK_NAME), 'utf8')), { pid: 1234, at: NOW, boot: BOOT });
  lock.release();
  assert.equal(existsSync(path.join(dir, LOCK_NAME)), false);
  const mine = takeLock(dir, machine(1111))!;
  writeFileSync(path.join(dir, LOCK_NAME), lockText(2222, NOW)); // a later stub took it over
  mine.release();
  assert.equal(readFileSync(path.join(dir, LOCK_NAME), 'utf8'), lockText(2222, NOW), 'never removes a lock taken over');
});

test('stale after a reboot: a lock from before the machine started again is taken over, even though its pid now runs', (t) => {
  const dir = lockDir(t);
  // Taken a minute before a reboot; after it, the pid belongs to some unrelated live process.
  writeFileSync(path.join(dir, LOCK_NAME), lockText(4321, NOW - 60_000, BOOT - 86_400_000));
  const lock = takeLock(dir, machine(1234, { runs: () => true }));
  assert.ok(lock, 'taken over');
  assert.equal(parseLock(readFileSync(path.join(dir, LOCK_NAME), 'utf8'))?.pid, 1234);
  assert.equal(staleWhy({ pid: 4321, at: NOW - 60_000, boot: BOOT - 86_400_000 }, machine(1)), 'the machine has started again since it was taken');
});

test('stale by age, by a gone pid, or unreadable and old; a live holder (running, same boot, within the limit) is never taken', (t) => {
  const cases: [string, string, LockEnv, boolean][] = [
    ['a live holder', lockText(4321, NOW - 60_000), machine(1234), false],
    ['a live holder at the very limit', lockText(4321, NOW - LOCK_MAX_MS), machine(1234), false],
    ['a live holder whose boot reading jittered', lockText(4321, NOW - 60_000, BOOT + 30_000), machine(1234), false],
    ['older than any stub holds it, though its pid runs', lockText(4321, NOW - LOCK_MAX_MS - 1), machine(1234), true],
    ['its stub no longer runs', lockText(4321, NOW - 1_000), machine(1234, { runs: (p) => p !== 4321 }), true],
    ['taken in the future', lockText(4321, NOW + 3_600_000), machine(1234), true],
    ['the old format (pid and time), a crashed write or junk: unreadable and old', '4321 2026-12-01T00:00:00.000Z\n', machine(1234, { now: Date.now() + 60_000 }), true],
  ];
  for (const [why, text, env, taken] of cases) {
    const dir = lockDir(t);
    writeFileSync(path.join(dir, LOCK_NAME), text);
    const lock = takeLock(dir, env);
    assert.equal(lock !== null, taken, why);
    if (!taken) assert.equal(readFileSync(path.join(dir, LOCK_NAME), 'utf8'), text, `${why}: left exactly as it was`);
  }
  // Unreadable but just written: a holder may be writing it this moment, so it isn't taken.
  const dir = lockDir(t);
  writeFileSync(path.join(dir, LOCK_NAME), '');
  assert.equal(takeLock(dir, machine(1234, { now: Date.now() })), null);
  // The limit covers everything a stub does while it holds the lock.
  assert.ok(LOCK_MAX_MS >= PORT_FREE_MS + GATE_MS + PORT_FREE_MS + PREVIOUS_CHECK_MS + 60_000);
});

test('the race: two stubs judge the same stale lock; the one that finds a fresh lock already there backs off and puts it back', (t) => {
  const dir = lockDir(t);
  const file = path.join(dir, LOCK_NAME);
  writeFileSync(file, lockText(4321, NOW - 60_000));
  const fresh = lockText(5555, NOW);
  // Stub B judges the old lock stale (its pid is gone); right then, stub A takes it over and writes a fresh one.
  const b = takeLock(dir, machine(1234, {
    runs: (p) => {
      if (p === 4321) writeFileSync(file, fresh);
      return p !== 4321;
    },
  }));
  assert.equal(b, null, 'B backs off');
  assert.equal(readFileSync(file, 'utf8'), fresh, "A's fresh lock stands, put back as it was");
  assert.deepEqual(readdirSync(dir).filter((f) => f !== LOCK_NAME), [], 'nothing left aside');
  // And two stubs one after the other on a stale lock: the first takes it, the second finds a live holder.
  writeFileSync(file, lockText(4321, NOW - 60_000));
  const gone = (p: number) => p !== 4321;
  const first = takeLock(dir, machine(1111, { runs: gone }));
  const second = takeLock(dir, machine(2222, { runs: gone }));
  assert.ok(first);
  assert.equal(second, null);
  assert.equal(parseLock(readFileSync(file, 'utf8'))?.pid, 1111);
});

test('a launch after a reboot mid-gate starts again: the stale lock is taken over and the release is gated', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  writeFileSync(path.join(w.home.home, LOCK_NAME), lockText(4321, NOW - 60_000, BOOT - 86_400_000));
  const out = await launch({ ...w.deps, lock: () => takeLock(w.home.home, machine(process.pid)) });
  assert.equal(out.kind, 'kept');
  assert.equal(existsSync(path.join(w.home.home, LOCK_NAME)), false, 'released after');
});

// ── Reviewer C's finding 2 and minor 3 ───────────────────────────────────────────

test("a single-instance quit is told apart from a crash: our shell quit before any backend while this release answers, so it's handed off, and recorded", async (t) => {
  // Our shell exits before reporting a backend, and an office answers as this very release.
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), exitsAtOnce: true, reportsBackend: false });
  const out = await launch(w.deps);
  assert.deepEqual(out, { kind: 'handed-off', sha: NEW });
  assert.equal(w.started[0].stopped, false, 'nothing was stopped');
  assert.equal(readCurrent(w.home.currentFile)?.sha, NEW, 'current.json unchanged');
  assert.deepEqual(records(w), [[HANDED_OFF_STEP, 'refused', OLD, NEW, 'another instance of this release answered, so it was not judged']], 'recorded, never silent');
  assert.deepEqual([...rolledBackShas(readRecords(w.home.recordFile))], [], 'not banned');
  assert.equal(existsSync(bannerFile(w.home.home)), false);
  // The next launch still gates it: a hand-off is not a pass.
  const again = world(t, null, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 }, w.dir);
  assert.equal((await launch(again.deps)).kind, 'kept');
});

test('the dependency on the pid line is written down: the plan and the stub say not to install before the shell writes both lines', () => {
  const plan = readFileSync(path.join(import.meta.dirname, '..', '..', 'docs', 'stage4-plan.md'), 'utf8');
  assert.match(plan, /ICATHOS_APP_READY/);
  assert.match(plan, /ICATHOS_BACKEND_PID/);
  assert.match(plan, /a crash reads as a hand-off/i);
  assert.match(plan, /health-gate-handed-off/);
});

test('an office still on the port before a gated start (an app already open): nothing is started or judged', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { otherInstance: true, health: healthy, version: versionIs(NEW) });
  const before = w.clock.now;
  const out = await launch(w.deps);
  assert.deepEqual(out, { kind: 'port-busy', sha: NEW });
  assert.deepEqual(w.started, [], 'no shell started');
  assert.deepEqual(readRecords(w.home.recordFile), [], 'nothing judged or recorded');
  assert.equal(readCurrent(w.home.currentFile)?.sha, NEW);
  assert.ok(w.clock.now - before >= PORT_FREE_MS, 'it waited for the port first');
  assert.equal(existsSync(path.join(w.home.home, LOCK_NAME)), false, 'the lock is released');
});

test("Reviewer C's minor 3: the old release's office quitting slowly doesn't ban the new one; it is gated once the port frees", async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { oldOfficeQuitsAfter: 8_000, health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  const out = await launch(w.deps);
  assert.equal(out.kind, 'kept');
  assert.deepEqual(records(w), [[GATE_STEP, 'ok', OLD, NEW, null]]);
  assert.deepEqual([...rolledBackShas(readRecords(w.home.recordFile))], []);
});

// ── Reviewer D, major 2: a failed office that outlives its shell ─────────────────

test('a crash that leaves its office running: the reported backend is stopped by its pid, and the previous release starts only once the port is free', async (t) => {
  // The shell reports its backend, then crashes; the office keeps answering the failed release until stopped.
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), reportsBackend: true, exitsAtOnce: true });
  const out = await launch(w.deps);
  assert.equal(out.kind, 'rolled-back');
  if (out.kind !== 'rolled-back') return;
  assert.equal(out.reason, 'exited', 'it reported a backend, so the exit is a crash, not a single-instance quit');
  assert.equal(w.started[0].backendPid(), 4242);
  assert.equal(w.started[0].stopped, true, 'stopped even though the shell had already exited');
  assert.deepEqual(w.started.map((s) => s.sha), [NEW, OLD]);
  assert.equal(out.previousOk, true, 'the previous release answers as itself, not the failed office');
});

test('a failed office that never leaves the port: the previous release is NOT started on it, and the banner says so', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), reportsBackend: true, exitsAtOnce: true, unkillable: true });
  const start = w.clock.now;
  const out = await launch(w.deps);
  assert.equal(out.kind, 'rolled-back');
  if (out.kind !== 'rolled-back') return;
  assert.equal(out.child, null);
  assert.equal(out.previousOk, false);
  assert.ok(w.clock.now - start >= PORT_FREE_MS, 'it waited for the port first');
  assert.deepEqual(w.started.map((s) => s.sha), [NEW], 'the previous release was not started');
  assert.equal(readCurrent(w.home.currentFile)?.sha, OLD, 'current.json is back on the previous release for the next start');
  assert.deepEqual(records(w), [[GATE_STEP, 'rolled-back', OLD, NEW, 'exited'], [ROLLBACK_START_STEP, 'failed', NEW, OLD, 'the port was still in use']]);
  assert.match(out.banner, /still running, so aaaaaaa wasn't started: close Icathos, then open it again\.$/);
});

test("after a rollback, a previous release that doesn't answer as itself is recorded and named in the banner", async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), previousVersion: 'd'.repeat(40) });
  const out = await launch(w.deps);
  assert.equal(out.kind, 'rolled-back');
  if (out.kind !== 'rolled-back') return;
  assert.equal(out.previousOk, false);
  assert.deepEqual(records(w).at(-1), [ROLLBACK_START_STEP, 'failed', NEW, OLD, 'it did not answer as aaaaaaa']);
  assert.match(out.banner, /It hasn't answered as aaaaaaa yet/);
  assert.match((JSON.parse(readFileSync(bannerFile(w.home.home), 'utf8')) as { text: string }).text, /It hasn't answered as aaaaaaa yet/);
});

test('backendPidOf reads only the exact line with a positive pid', () => {
  assert.equal(backendPidOf('ICATHOS_BACKEND_PID 4242'), 4242);
  assert.equal(backendPidOf('  ICATHOS_BACKEND_PID 7\r'), 7);
  for (const l of ['ICATHOS_BACKEND_PID', 'ICATHOS_BACKEND_PID 0', 'ICATHOS_BACKEND_PID -5', 'ICATHOS_BACKEND_PID 12 extra', 'say ICATHOS_BACKEND_PID 12', 'ICATHOS_BACKEND_PID 99999999999']) {
    assert.equal(backendPidOf(l), null, l);
  }
});

// ── U-5, and what may be stopped ─────────────────────────────────────────────────

test('U-5: a release starts with the allowlist only, plus where its office runs; no secret-shaped variable passes', () => {
  const env = shellEnv({
    releasesDir: 'R', officeHome: 'H',
    env: {
      PATH: 'p', USERPROFILE: 'u', AGENT_OFFICE_PASSWORD: 'hunter2', AGENT_OFFICE_CLAIM_TOKEN: 'c', GH_TOKEN: 'ghp_x', GITHUB_TOKEN: 'g',
      CLOUDFLARE_API_TOKEN: 'cf', ANTHROPIC_API_KEY: 'sk', HQ_SECRET: 's', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require x',
    },
  }, path.join('R', NEW));
  assert.equal(env.PATH, 'p');
  assert.equal(env.USERPROFILE, 'u');
  for (const k of ['AGENT_OFFICE_PASSWORD', 'AGENT_OFFICE_CLAIM_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'CLOUDFLARE_API_TOKEN', 'ANTHROPIC_API_KEY', 'HQ_SECRET', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) {
    assert.equal(env[k], undefined, k);
  }
  assert.equal(env.PORT, String(OFFICE_PORT));
  assert.equal(env.ICATHOS_OFFICE_URL, `http://127.0.0.1:${OFFICE_PORT}`);
  assert.equal(env.AGENT_OFFICE_HOME, 'H');
  assert.equal(env.ICATHOS_BACKEND_ENTRY, path.join('R', NEW, 'bin', 'agent-office.js'));
});

test('U-5: the record and the banner of a rollback hold SHAs, the step, the result and a fixed reason: nothing else', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW) });
  await launch(w.deps);
  const raw = readFileSync(w.home.recordFile, 'utf8') + readFileSync(bannerFile(w.home.home), 'utf8');
  for (const re of [/ghp_|github_pat_|sk-|password|token/i, /[A-Za-z]:\\\\Users/]) assert.doesNotMatch(raw, re);
});

test('the stub never stops a process it did not start: only tracked pids, and no process discovery', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', '..', 'launcher', 'stub.ts'), 'utf8');
  assert.doesNotMatch(src, /Get-Process|tasklist|wmic|Get-CimInstance|\/IM\b|pkill|killall/i);
  // taskkill only ever gets a tracked pid (the shell's own, or the backend it reported), with /T for its children.
  assert.match(src, /\['\/pid', String\(pid\), '\/T', '\/F'\]/);
  const lock = readFileSync(path.join(import.meta.dirname, '..', '..', 'launcher', 'lock.ts'), 'utf8');
  assert.match(lock, /process\.kill\(pid, 0\)/, 'the lock only asks whether a pid runs (signal 0)');
  assert.doesNotMatch(lock.replace(/process\.kill\(pid, 0\)/, ''), /process\.kill|taskkill/);
});

// ── The one-click launcher, L3: attaching, the environment contract, the stdin channel ──

test('attaching applies to an ungated start only: a gated start, and the previous release after a rollback, start their own backend', async (t) => {
  const ungated = world(t, { sha: NEW, previous: null });
  assert.equal((await launch(ungated.deps)).kind, 'started');
  assert.deepEqual(ungated.started.map((s) => s.ownBackend), [false], "an ungated start follows the starter's attach setting");

  const kept = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  assert.equal((await launch(kept.deps)).kind, 'kept');
  assert.deepEqual(kept.started.map((s) => s.ownBackend), [true], 'the gated start runs its own backend');

  const rolled = world(t, { sha: NEW, previous: OLD }, { exitsAtOnce: true });
  assert.equal((await launch(rolled.deps)).kind, 'rolled-back');
  assert.deepEqual(rolled.started.map((s) => [s.sha, s.ownBackend]), [[NEW, true], [OLD, true]], 'so does the previous release it goes back to');
});

const HOME = path.join('D', 'office-home');
const NODE = path.join('C', 'nodejs', 'node.exe');
const LAUNCHER_HOME = path.join('L', 'Icathos');

test("the environment contract: the office's URL, port, home and data folder said explicitly, the host Node, the launcher home", () => {
  const env = shellEnv({ releasesDir: 'R', officeHome: HOME, port: 4610, node: NODE, launcherHome: LAUNCHER_HOME, env: { PATH: 'p' } }, path.join('R', NEW));
  assert.equal(env.ICATHOS_OFFICE_URL, 'http://127.0.0.1:4610');
  assert.equal(env.PORT, '4610');
  assert.equal(env.AGENT_OFFICE_HOME, HOME);
  assert.equal(env.ICATHOS_OFFICE_DATA_DIR, path.join(HOME, '.agent-office'), 'where the office writes its desktop proof, not a guess by the shell');
  assert.equal(env.AGENT_OFFICE_NO_OPEN, '1', 'no browser');
  assert.equal(env.ICATHOS_NODE, NODE);
  assert.equal(env.ICATHOS_LAUNCHER_HOME, LAUNCHER_HOME);
  assert.equal(env.ICATHOS_BACKEND_ENTRY, path.join('R', NEW, 'bin', 'agent-office.js'));
  assert.equal(env.AGENT_OFFICE_PROJECTS, undefined, 'no projects folder unless launcher.json names one');
  assert.equal(shellEnv({ releasesDir: 'R', officeHome: HOME, projectsDir: path.join('F', 'Projects'), env: {} }, 'd').AGENT_OFFICE_PROJECTS, path.join('F', 'Projects'));
  const bare = shellEnv({ releasesDir: 'R', officeHome: HOME, env: {} }, 'd');
  for (const k of ['ICATHOS_NODE', 'ICATHOS_LAUNCHER_HOME', 'AGENT_OFFICE_PROJECTS']) assert.equal(bare[k], undefined, `${k} only when given`);
});

test('attaching: the app opens on the running office and starts no backend, unless the start is asked for its own', () => {
  const o = { releasesDir: 'R', officeHome: HOME, attach: true, env: {} };
  const attached = shellEnv(o, path.join('R', NEW));
  assert.equal(attached.ICATHOS_BACKEND_ENTRY, undefined, 'no entry: the shell starts nothing (shell/backend.ts)');
  assert.equal(attached.ICATHOS_OFFICE_URL, `http://127.0.0.1:${OFFICE_PORT}`);
  assert.equal(attached.ICATHOS_OFFICE_DATA_DIR, path.join(HOME, '.agent-office'));
  assert.equal(shellEnv(o, path.join('R', NEW), true).ICATHOS_BACKEND_ENTRY, path.join('R', NEW, 'bin', 'agent-office.js'));
});

test("U-5: none of the parent's Icathos or office variables passes: the launcher's own values only", () => {
  const env = shellEnv({
    releasesDir: 'R', officeHome: HOME, attach: true,
    env: {
      PATH: 'p', ICATHOS_OFFICE_URL: 'http://evil.example', ICATHOS_OFFICE_DATA_DIR: 'X', ICATHOS_BACKEND_ENTRY: 'evil.js', ICATHOS_NODE: 'electron.exe',
      ICATHOS_LAUNCHER_HOME: 'X', AGENT_OFFICE_AUTOMERGE: 'enabled', AGENT_OFFICE_PROJECTS: 'X', AGENT_OFFICE_PASSWORD: 'hunter2', AGENT_OFFICE_TRUST_PROXY: '1',
    },
  }, path.join('R', NEW));
  assert.equal(env.ICATHOS_OFFICE_URL, `http://127.0.0.1:${OFFICE_PORT}`);
  assert.equal(env.ICATHOS_OFFICE_DATA_DIR, path.join(HOME, '.agent-office'));
  for (const k of ['ICATHOS_BACKEND_ENTRY', 'ICATHOS_NODE', 'ICATHOS_LAUNCHER_HOME', 'AGENT_OFFICE_AUTOMERGE', 'AGENT_OFFICE_PROJECTS', 'AGENT_OFFICE_PASSWORD', 'AGENT_OFFICE_TRUST_PROXY']) {
    assert.equal(env[k], undefined, k);
  }
});

test("the shell's side as merged (L2, icathos/shell/lifecycle.ts, fuzyb/agent-office#96) reads exactly what the stub writes", () => {
  // The pid line the shell writes is the one the stub reads, across the whole range either accepts.
  for (const pid of [1, 4242, 9_999_999_999]) assert.equal(backendPidOf(backendPidLine(pid) ?? ''), pid, String(pid));
  for (const pid of [undefined, 0, -1, 10_000_000_000]) assert.equal(backendPidLine(pid), null, String(pid));
  // Every line the stub may send is a command the shell accepts, as the stub writes it (one line, then "\n").
  const accepted: string[] = [];
  const input = createLifecycleInput((c) => accepted.push(c));
  for (const line of SHELL_LINES) input(Buffer.from(`${line}\n`));
  assert.deepEqual(accepted, [...SHELL_LINES]);
});

test('the stdin channel carries exactly two lines', () => {
  assert.deepEqual([...SHELL_LINES], ['ICATHOS_FOCUS', 'ICATHOS_QUIT_FOR_UPDATE']);
  assert.equal(shellLine(SHELL_FOCUS_LINE), SHELL_FOCUS_LINE);
  assert.equal(shellLine(SHELL_QUIT_FOR_UPDATE_LINE), SHELL_QUIT_FOR_UPDATE_LINE);
  for (const l of ['', 'ICATHOS_FOCUS ', ' ICATHOS_FOCUS', 'icathos_focus', 'ICATHOS_FOCUS\nICATHOS_QUIT_FOR_UPDATE', 'ICATHOS_APP_READY', 'ICATHOS_BACKEND_PID 1']) {
    assert.equal(shellLine(l), null, JSON.stringify(l));
  }
});

// The real starter, with this Node standing in for Electron (hard-linked to where a release's electron would be) and
// a stand-in "app" that echoes what reaches it. No Electron, no office: one child process, which quits by itself.
const FAKE_APP = `
const out = (l) => process.stdout.write(l + '\\n');
out('an office log line that mentions ICATHOS_BACKEND_PID 1 is not one');
out('ICATHOS_BACKEND_PID 4321');
out('ENV ' + JSON.stringify({ entry: process.env.ICATHOS_BACKEND_ENTRY ?? null, data: process.env.ICATHOS_OFFICE_DATA_DIR ?? null, url: process.env.ICATHOS_OFFICE_URL ?? null, pw: process.env.AGENT_OFFICE_PASSWORD ?? null }));
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    out('GOT ' + line);
    if (line === 'ICATHOS_QUIT_FOR_UPDATE') process.exit(0);
  }
});
`;

/** One stand-in release for the real-starter tests, made once and removed when the file's tests end. */
let sharedRelease: string | null | undefined;
after(() => {
  if (sharedRelease) rmSync(sharedRelease, { recursive: true, force: true, maxRetries: 3 });
});

function fakeRelease(t: { skip(m: string): void }): string | null {
  if (sharedRelease !== undefined) return sharedRelease;
  const releasesDir = mkdtempSync(path.join(tmpdir(), 'icathos-shell-'));
  sharedRelease = releasesDir;
  const dir = path.join(releasesDir, NEW);
  const dist = path.join(dir, 'icathos', 'node_modules', 'electron', 'dist');
  mkdirSync(dist, { recursive: true });
  const exe = path.join(dist, process.platform === 'win32' ? 'electron.exe' : 'electron');
  try {
    // A hard link where the file system allows it; else a copy (Windows refuses a link to a file under Program Files).
    try {
      linkSync(process.execPath, exe);
    } catch {
      copyFileSync(process.execPath, exe);
    }
  } catch (e) {
    rmSync(releasesDir, { recursive: true, force: true });
    sharedRelease = null;
    t.skip(`can't place this Node in a temp folder here (${(e as NodeJS.ErrnoException).code}), so the real starter isn't run`);
    return null;
  }
  writeFileSync(path.join(dir, 'icathos', 'package.json'), JSON.stringify({ main: 'app.cjs' }));
  writeFileSync(path.join(dir, 'icathos', 'app.cjs'), FAKE_APP);
  return releasesDir;
}

function collect(s: Started): { lines: string[]; until(re: RegExp): Promise<string>; exited: Promise<number | null> } {
  const lines: string[] = [];
  const waiters: (() => void)[] = [];
  s.onLine((l) => {
    lines.push(l);
    for (const w of waiters.splice(0)) w();
  });
  const exited = new Promise<number | null>((r) => s.onExit(r));
  const until = async (re: RegExp) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const hit = lines.find((l) => re.test(l));
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`no line matching ${re} in ${JSON.stringify(lines)}`);
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 200);
      });
    }
  };
  return { lines, until, exited };
}

test('the real starter: the first exact pid line is the backend; the two lines reach the shell on stdin; it quits for an update', async (t) => {
  const releasesDir = fakeRelease(t);
  if (!releasesDir) return;
  const shell = nodeShell({ releasesDir, officeHome: HOME, attach: true, env: { ...process.env, AGENT_OFFICE_PASSWORD: 'dummy-pass-1' } })(NEW);
  const c = collect(shell);
  const env = JSON.parse((await c.until(/^ENV /)).slice(4)) as Record<string, string | null>;
  assert.deepEqual(env, { entry: null, data: path.join(HOME, '.agent-office'), url: `http://127.0.0.1:${OFFICE_PORT}`, pw: null }, 'attached: no backend entry; no password');
  assert.equal(shell.backendPid(), 4321, 'only the exact line counts, not a log line mentioning it');
  assert.equal(shell.send(SHELL_FOCUS_LINE), true);
  await c.until(/^GOT ICATHOS_FOCUS$/);
  assert.equal(shell.send('ICATHOS_APP_READY' as ShellLine), false, 'nothing but the two lines is ever written');
  assert.equal(shell.send(SHELL_QUIT_FOR_UPDATE_LINE), true);
  assert.equal(await c.exited, 0);
  assert.ok(!c.lines.includes('GOT ICATHOS_APP_READY'));
  assert.equal(shell.send(SHELL_FOCUS_LINE), false, 'a shell that has exited is told nothing, and nothing throws');
});

test('the real starter, asked for its own backend while attaching: the release entry is set', async (t) => {
  const releasesDir = fakeRelease(t);
  if (!releasesDir) return;
  const shell = nodeShell({ releasesDir, officeHome: HOME, attach: true, env: process.env })(NEW, true);
  const c = collect(shell);
  const env = JSON.parse((await c.until(/^ENV /)).slice(4)) as Record<string, string | null>;
  assert.equal(env.entry, path.join(releasesDir, NEW, 'bin', 'agent-office.js'));
  shell.send(SHELL_QUIT_FOR_UPDATE_LINE);
  assert.equal(await c.exited, 0);
});

// ── The one click opening nothing (fuzyb/ai-operations-hq#26 7557133832) ────────

test("electronExe: the release's own icathos package's electron/dist program", () => {
  assert.equal(electronExe(path.join('R'), NEW, 'win32'), path.join('R', NEW, 'icathos', 'node_modules', 'electron', 'dist', 'electron.exe'));
  assert.equal(electronExe(path.join('R'), NEW, 'linux'), path.join('R', NEW, 'icathos', 'node_modules', 'electron', 'dist', 'electron'));
});

test('spawnFailureOf: fixed names only; never the path Node puts in the system call, nor the message', () => {
  const planted = 'C:\\Users\\planted-user\\AppData\\Local\\Icathos\\releases\\x\\electron.exe';
  const e = Object.assign(new Error(`spawn ${planted} ENOENT`), { code: 'ENOENT', syscall: `spawn ${planted}`, path: planted, errno: -4058 });
  assert.deepEqual(spawnFailureOf(e), { code: 'ENOENT', syscall: 'spawn' });
  assert.deepEqual(spawnFailureOf({ code: 'EACCES', syscall: 'spawn' }), { code: 'EACCES', syscall: 'spawn' });
  for (const bad of [null, 'x', {}, { code: planted, syscall: planted }, { code: 'enoent', syscall: 'Spawn' }, { code: 'A'.repeat(40), syscall: 'x'.repeat(40) }]) {
    const f = spawnFailureOf(bad);
    assert.ok(/^[A-Z][A-Z0-9_]*$/.test(f.code) && /^[a-z][a-z_]*$/.test(f.syscall), JSON.stringify(bad));
    assert.ok(!JSON.stringify(f).includes('planted'), JSON.stringify(bad));
  }
});

test("the real starter, a release with no Electron program (Sky's install): it says ENOENT at spawn, in names only, and exits null", async (t) => {
  const releasesDir = mkdtempSync(path.join(tmpdir(), 'icathos-noelectron-'));
  t.after(() => rmSync(releasesDir, { recursive: true, force: true }));
  // The release is there, its electron package linked, but electron/dist was never downloaded.
  mkdirSync(path.join(releasesDir, NEW, 'icathos', 'node_modules', 'electron'), { recursive: true });
  const shell = nodeShell({ releasesDir, officeHome: path.join('D', 'office-home'), env: process.env })(NEW);
  const failure = await new Promise<SpawnFailure | null>((resolve) => shell.onSpawn!(resolve));
  const exit = await new Promise<number | null>((resolve) => shell.onExit(resolve));
  assert.deepEqual(failure, { code: 'ENOENT', syscall: 'spawn' });
  assert.equal(exit, null, "the starter's exit for a program that never ran");
  assert.ok(!JSON.stringify(failure).includes(releasesDir));
  // Heard late: told at once, with the same answer.
  assert.deepEqual(await new Promise((resolve) => shell.onSpawn!(resolve)), failure);
});

test('the real starter, a release with its program: it says the program started (null), once', async (t) => {
  const releasesDir = fakeRelease(t);
  if (!releasesDir) return;
  const shell = nodeShell({ releasesDir, officeHome: path.join('D', 'office-home'), env: process.env })(NEW);
  const c = collect(shell);
  assert.equal(await new Promise((resolve) => shell.onSpawn!(resolve)), null);
  await c.until(/^ENV /);
  shell.send(SHELL_QUIT_FOR_UPDATE_LINE);
  assert.equal(await c.exited, 0);
});
