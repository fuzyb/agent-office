// S4-U2: the launcher stub's health gate and automatic rollback (plan section 3.3, U-3), on a stand-in clock,
// stand-in shells and a stand-in office: no Electron, no office, no network, and every file in a temp folder.
// U-3 asks for three releases by name: one whose backend exits at once, one that never answers /api/version, and
// one whose renderer never sends app.ready. All three roll back by themselves.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EXIT_WATCH_MS, GATE_MS } from '../../launcher/decide.js';
import { APP_READY_LINE, type GateDeps, type OfficeAnswer } from '../../launcher/gate.js';
import { launcherHome, readCurrent, readRecords, rolledBackShas, writeCurrent } from '../../launcher/release.js';
import { bannerFile, GATE_STEP, launch, OFFICE_PORT, shellEnv, type Started, type StubDeps } from '../../launcher/stub.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

/**
 * A stand-in shell: what was started, whether it was stopped, and its exit and stdout on cue. Like the real one
 * (stub.ts nodeShell), an exit that happened before someone listens is still told to them when they do.
 */
class FakeShell implements Started {
  stopped = false;
  private lines: ((l: string) => void)[] = [];
  private exits: ((c: number | null) => void)[] = [];
  private exited: number | null | undefined;
  constructor(readonly sha: string) {}
  onLine(cb: (l: string) => void) { this.lines.push(cb); }
  onExit(cb: (c: number | null) => void) { if (this.exited !== undefined) cb(this.exited); else this.exits.push(cb); }
  say(line: string) { for (const cb of this.lines) cb(line); }
  exit(code: number | null) { this.exited = code; for (const cb of this.exits) cb(code); }
  async stop() { this.stopped = true; }
}

interface Scenario {
  /** What the office answers for each path, given how long it has run. */
  health?: (ms: number) => OfficeAnswer;
  version?: (ms: number) => OfficeAnswer;
  /** Called once the shell is started, with it and the clock. */
  onStart?: (s: FakeShell) => void;
  /** When (ms after start) the shell says app.ready; never when undefined. */
  appReadyAt?: number;
}

function world(t: { after(fn: () => void): void }, current: { sha: string; previous: string | null } | null, sc: Scenario = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-stub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = launcherHome(dir);
  if (current) writeCurrent(home.currentFile, { ...current, at: '2026-12-02T00:00:00.000Z' });
  let now = 1_000_000;
  const started: FakeShell[] = [];
  let startedAt = now;
  const gate: GateDeps = {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      const shell = started[started.length - 1];
      if (shell && sc.appReadyAt !== undefined && now - startedAt >= sc.appReadyAt) shell.say(APP_READY_LINE);
    },
    get: async (p) => {
      const ms = now - startedAt;
      const f = p === '/api/health' ? sc.health : sc.version;
      return f ? f(ms) : null;
    },
  };
  const deps: StubDeps = {
    home,
    start: (sha) => {
      const s = new FakeShell(sha);
      started.push(s);
      startedAt = now;
      sc.onStart?.(s);
      return s;
    },
    gate,
    now: () => now,
  };
  return { home, deps, started, clock: () => now };
}

const ok = (body: unknown): OfficeAnswer => ({ status: 200, body: JSON.stringify(body) });
const healthy = () => ok({ ok: true });
const versionIs = (sha: string | null) => () => ok({ sha });

test('a release that passes every gate is kept and recorded; the next start runs it without a gate', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW), appReadyAt: 5_000 });
  const out = await launch(w.deps);
  assert.equal(out.kind, 'kept');
  assert.ok(w.clock() - 1_000_000 >= EXIT_WATCH_MS, 'watched for the full two minutes');
  assert.deepEqual(w.started.map((s) => s.sha), [NEW]);
  assert.equal(w.started[0].stopped, false);
  assert.deepEqual(readCurrent(w.home.currentFile), { sha: NEW, previous: OLD, at: '2026-12-02T00:00:00.000Z' }, 'current.json untouched');
  const rec = readRecords(w.home.recordFile);
  assert.deepEqual(rec.map((r) => [r.step, r.result, r.from, r.to]), [[GATE_STEP, 'ok', OLD, NEW]]);
  assert.equal(existsSync(bannerFile(w.home.home)), false);
  // Started again later: it passed once, so no gate.
  const again = await launch(w.deps);
  assert.equal(again.kind, 'started');
});

for (const [name, sc, reason] of [
  // U-3 (1): the backend (and so the shell) exits at once.
  ['a release whose backend exits at once', { health: () => null, version: () => null, onStart: (s: FakeShell) => s.exit(1) }, 'exited'],
  // U-3 (2): the office answers health but never says its version.
  ['a release that never answers /api/version', { health: healthy, version: () => null, appReadyAt: 1_000 }, 'no-version'],
  // U-3 (3): the office is fine, but the renderer never sends app.ready.
  ['a release whose renderer never sends app.ready', { health: healthy, version: versionIs(NEW) }, 'no-app-ready'],
  // And: a different version answered (an old office still holding the port).
  ['a release where another version answers', { health: healthy, version: versionIs(OLD), appReadyAt: 1_000 }, 'wrong-version'],
  ['a release whose office never answers at all', { health: () => null, version: () => null }, 'no-health'],
  ['a release whose version answer is null (not a git checkout)', { health: healthy, version: versionIs(null), appReadyAt: 1_000 }, 'no-version'],
] as const) {
  test(`U-3: ${name} rolls back by itself`, async (t) => {
    const w = world(t, { sha: NEW, previous: OLD }, sc as Scenario);
    const out = await launch(w.deps);
    assert.equal(out.kind, 'rolled-back');
    if (out.kind !== 'rolled-back') return;
    assert.equal(out.reason, reason);
    if (reason !== 'exited' && reason !== 'wrong-version') assert.ok(w.clock() - 1_000_000 >= GATE_MS, 'waited the 90 s gate first');
    // Stopped the new one, back on the previous, which is started and not gated again.
    assert.deepEqual(w.started.map((s) => s.sha), [NEW, OLD]);
    assert.equal(w.started[0].stopped, true);
    assert.equal(w.started[1].stopped, false);
    assert.equal(out.child, w.started[1]);
    const cur = readCurrent(w.home.currentFile);
    assert.equal(cur?.sha, OLD);
    assert.equal(cur?.previous, null);
    // Recorded as an update from the previous to the failed one, so the failed one isn't offered again.
    const rec = readRecords(w.home.recordFile);
    assert.deepEqual(rec.map((r) => [r.step, r.result, r.from, r.to, r.reason]), [[GATE_STEP, 'rolled-back', OLD, NEW, reason]]);
    assert.deepEqual([...rolledBackShas(rec)], [NEW], 'the failed release, never the previous');
    // The banner the app opens on.
    const banner = JSON.parse(readFileSync(bannerFile(w.home.home), 'utf8')) as { text: string };
    assert.equal(banner.text, out.banner);
    assert.match(banner.text, /^The update to bbbbbbb didn't start \(.+\)\. You're back on aaaaaaa\.$/);
  });
}

test('no previous release: started, not gated (there is nothing to roll back to)', async (t) => {
  const w = world(t, { sha: NEW, previous: null }, { onStart: (s) => s.exit(1) });
  const out = await launch(w.deps);
  assert.equal(out.kind, 'started');
  assert.deepEqual(readRecords(w.home.recordFile), []);
});

test('no current.json, or one that is not valid: nothing is started, and it says why', async (t) => {
  const none = world(t, null);
  assert.deepEqual(await launch(none.deps), { kind: 'no-release', message: 'No release is installed yet.' });
  assert.deepEqual(none.started, []);
  const bad = world(t, null);
  mkdirSync(path.dirname(bad.home.currentFile), { recursive: true });
  writeFileSync(bad.home.currentFile, '{"sha":"main"}');
  const out = await launch(bad.deps);
  assert.equal(out.kind, 'no-release');
  assert.deepEqual(bad.started, []);
});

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
  assert.ok(!Object.values(env).some((v) => /hunter2|ghp_|sk$/.test(v)), 'no secret value anywhere');
});

test('U-5: the record and the banner of a rollback hold SHAs, the step, the result and a fixed reason: nothing else', async (t) => {
  const w = world(t, { sha: NEW, previous: OLD }, { health: healthy, version: versionIs(NEW) });
  await launch(w.deps);
  const raw = readFileSync(w.home.recordFile, 'utf8') + readFileSync(bannerFile(w.home.home), 'utf8');
  for (const re of [/ghp_|github_pat_|sk-|password|token/i, /[A-Za-z]:\\\\Users/]) assert.doesNotMatch(raw, re);
});
