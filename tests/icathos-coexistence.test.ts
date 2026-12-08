// S4-S1: the co-existence checks between Icathos's office and Mission Control (icathos/docs/stage4-plan.md
// section 5.3; the runbook icathos/docs/switch-over.md section 4). Each test pins what this office does
// today, so a change that breaks co-existence fails here. Nothing here reads, copies or runs anything of
// Mission Control's: no state is copied, and nothing under hq-2-* or tools/mission-control is touched.
// Everything runs in throwaway folders, with a stand-in GitHub and no network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/server/config.js';
import type { PullExtra, ShaChecks } from '../src/server/gh-checks.js';
import { gateOpen, GATE_ENV } from '../src/server/merge/gate.js';
import { QaService, type Autopilot, type QaFloor, type QaGitHub } from '../src/server/qa/service.js';
import { TaskQueue, type QueueEvents, type QueueWorkers } from '../src/server/queue.js';
import { BRANCH_PREFIX, WORKTREES_DIR, Worktrees } from '../src/server/worktrees.js';
import type { GhCheck, GhPull, WorkerInfo } from '../src/shared/protocol.js';

const root = mkdtempSync(path.join(tmpdir(), 'ao-coexist-'));
test.after(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows can keep a folder a moment longer.
  }
});
let seq = 0;
const tmp = (name: string) => {
  const dir = path.join(root, `${name}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** Mission Control's branch names (plan section 5.1): never made or touched by this office. */
const MISSION_CONTROL_BRANCHES = [/^hq-agent\//, /^galexii-/];
/** Mission Control's ports today: a random loopback port, and 4620/4622 for its other launchers. It refuses 4600. */
const ICATHOS_PORT = 4610;

// ── 1. Office home and port ──────────────────────────────────────────────────────

/** loadConfig with its own --home, turning process.exit into a throw (as tests/config.test.ts does). */
function load(home: string, ...argv: string[]) {
  const exit = process.exit;
  const error = console.error;
  const errors: string[] = [];
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}: ${errors.join('\n')}`);
  }) as typeof process.exit;
  console.error = (...args: unknown[]) => void errors.push(args.join(' '));
  try {
    return loadConfig(['--home', home, '--password', 'x', '--no-open', ...argv]);
  } finally {
    process.exit = exit;
    console.error = error;
  }
}

test('home and port: Icathos runs on its own home and port 4610; the defaults are not Mission Control\'s', () => {
  const home = tmp('icathos-home');
  const cfg = load(home, '--port', String(ICATHOS_PORT));
  assert.equal(cfg.port, ICATHOS_PORT, 'the office listens where Icathos asks (Decision 23)');
  assert.notEqual(cfg.port, 4600, 'not the classic office\'s port, which Mission Control\'s bridge probes');
  assert.equal(cfg.host, '127.0.0.1', 'loopback unless asked');
  // Everything the office keeps is under its own home: accounts, merge records, worktrees.
  assert.equal(path.resolve(cfg.dataDir), path.resolve(home, '.agent-office'));
  assert.ok(existsSync(cfg.dataDir));
  // Two offices with two homes never share a data folder.
  const other = tmp('another-home');
  assert.notEqual(path.resolve(load(other, '--port', '4611').dataDir), path.resolve(cfg.dataDir));
  // Starting it wrote only inside its own home.
  const outside = readdirSync(root).filter((d) => !d.startsWith('icathos-home') && !d.startsWith('another-home'));
  for (const d of outside) assert.ok(!existsSync(path.join(root, d, '.agent-office')), `${d} got a data folder`);
});

test('home and port: the default port is 4600, so Icathos must be started with --port 4610 (the runbook\'s G-1)', () => {
  const saved = process.env.PORT;
  delete process.env.PORT;
  try {
    assert.equal(load(tmp('default-home')).port, 4600);
  } finally {
    if (saved !== undefined) process.env.PORT = saved;
  }
});

// ── 2. Branch prefix and worktree root ───────────────────────────────────────────

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

test('branches: every worker branch is office/<slug>, never hq-agent/ or galexii-; worktrees stay under .agent-office/worktrees', () => {
  assert.equal(BRANCH_PREFIX, 'office/');
  for (const re of MISSION_CONTROL_BRANCHES) assert.doesNotMatch(BRANCH_PREFIX, re);
  assert.equal(WORKTREES_DIR, path.join('.agent-office', 'worktrees'));

  const repo = tmp('project');
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  // A Mission Control-style branch already in the repository: the office never touches it.
  git(repo, 'branch', 'hq-agent/20261202-abcdef12');
  const before = git(repo, 'rev-parse', 'hq-agent/20261202-abcdef12');

  const wt = new Worktrees(repo).create('builder-1a2b3c');
  assert.equal(typeof wt, 'object', String(wt));
  if (typeof wt === 'string') return;
  assert.equal(wt.branch, 'office/builder-1a2b3c');
  for (const re of MISSION_CONTROL_BRANCHES) assert.doesNotMatch(wt.branch, re);
  assert.ok(wt.path.startsWith(WORKTREES_DIR), wt.path);
  assert.ok(statSync(path.join(repo, wt.path)).isDirectory());
  const branches = git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n');
  assert.deepEqual(branches.filter((b) => b.startsWith('office/')), ['office/builder-1a2b3c']);
  assert.equal(git(repo, 'rev-parse', 'hq-agent/20261202-abcdef12'), before, 'the hq-agent branch is untouched');
  // The office's own clean-up only ever looks at office/* branches.
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'worktrees.ts'), 'utf8');
  assert.match(src, /refs\/heads\/\$\{BRANCH_PREFIX\}/);
  assert.doesNotMatch(src, /hq-agent|galexii-/);
});

// ── 3. The QA scan's scope ───────────────────────────────────────────────────────

const SHA = 'a'.repeat(40);
const pass = (name = 'CI / test'): GhCheck => ({ name, state: 'pass', url: `https://ci.example/${encodeURIComponent(name)}` });
const pull = (n: number, head: string): GhPull => ({
  number: n, title: `PR ${n}`, state: 'OPEN', isDraft: false, url: `https://github.com/o/r/pull/${n}`, author: 'the-shared-bot', labels: [],
  reviewDecision: '', headRefName: head, headRefOid: SHA, baseRefName: 'main', createdAt: '', updatedAt: '', additions: 1, deletions: 0,
  checks: 'pass', body: '', closes: [],
});

/** A stand-in GitHub: open pull requests with their extras, all checks passing. */
class FakeGh implements QaGitHub {
  pulls = { items: [] as GhPull[] };
  extra = new Map<number, PullExtra>();
  async pullHead(n: number) {
    return this.pulls.items.find((p) => p.number === n)?.headRefOid ?? '';
  }
  extras(n: number) {
    return this.extra.get(n);
  }
  async requiredChecks() {
    return ['test'];
  }
  async shaChecks(sha: string): Promise<ShaChecks> {
    return { sha, checks: [pass('test')], exact: true, at: Date.now() };
  }
  open(p: GhPull) {
    this.pulls.items = [...this.pulls.items.filter((x) => x.number !== p.number), p];
    this.extra.set(p.number, { sha: p.headRefOid!, mergeable: 'MERGEABLE', mergeState: 'CLEAN', files: ['src/a.ts'], fork: false, checks: [pass()] });
  }
}

function qaRig(t: { after(fn: () => void): void }) {
  const dir = tmp('floor');
  const reviewer: WorkerInfo = {
    id: 'w00000000001', kind: 'agent', provider: 'codex', role: 'reviewer', name: 'Reviewer', color: '#fff', status: 'idle', acked: true,
    createdBy: 't', createdAt: 1000, deskId: 'desk-1', cols: 80, rows: 24, viewers: [], viewerIds: [],
  } as WorkerInfo;
  const workers = [reviewer];
  const prompts: { id: string; text: string }[] = [];
  let spawned = 0;
  const gh = new FakeGh();
  const qworkers: QueueWorkers = { defaultProvider: 'claude', list: () => workers, deskOccupied: (d) => workers.some((w) => w.deskId === d), spawn: () => (spawned++, 'the test does not hire'), kill: async () => ({}) };
  const events: QueueEvents = { update() {}, toast() {}, claimIssue: async () => undefined, refreshGitHub() {}, hiringPaused: () => undefined, emptied() {} };
  const queue = new TaskQueue(dir, qworkers, false, events);
  t.after(() => queue.shutdown());
  const floor = {
    id: 'f1', dir, def: { name: 'Floor' },
    workers: { list: () => workers, get: (id: string) => workers.find((w) => w.id === id), ownerOf: () => undefined, prompt: (id: string, text: string) => (prompts.push({ id, text }), undefined) },
    queue, github: gh,
  } as unknown as QaFloor;
  const qa = new QaService(dir, floor, () => ({ floors: () => [floor], planLimits: () => ({ windows: [], at: 0 }) }), gh, { emit: () => {}, toast: () => {} });
  return { qa, gh, prompts, spawned: () => spawned, reviewer };
}

test("QA scope: the board assesses EVERY open PR on the floor's repository, Mission Control's hq-agent/ and galexii- heads included", async (t) => {
  const r = qaRig(t);
  r.gh.open(pull(1, 'office/builder-1a2b3c'));
  r.gh.open(pull(2, 'hq-agent/20261202-abcdef12'));
  r.gh.open(pull(3, 'galexii-20261127-0e2b11d7'));
  await r.qa.onPulls(r.gh.pulls.items);
  // No head filter exists: the plan's "Icathos's QA skips hq-agent/* and galexii-* heads" is NOT what the code does.
  assert.deepEqual(r.qa.state().prs.map((p) => [p.number, p.state]), [[1, 'needs-review'], [2, 'needs-review'], [3, 'needs-review']]);
});

test('QA scope: with automatic merging off (the Stage 4 rule), nothing is reviewed unattended: no assignment, no prompt, no hire', async (t) => {
  const saved = process.env[GATE_ENV];
  delete process.env[GATE_ENV];
  try {
    assert.equal(gateOpen(), false, `${GATE_ENV} is closed unless the operator sets it to "enabled"`);
    assert.equal(gateOpen({ [GATE_ENV]: 'yes' }), false);
    assert.equal(gateOpen({ [GATE_ENV]: 'enabled' }), true);
  } finally {
    if (saved !== undefined) process.env[GATE_ENV] = saved;
  }
  for (const autopilot of [undefined, { on: () => false, allows: () => true as const, note: () => {} } satisfies Autopilot]) {
    const r = qaRig(t);
    r.qa.autopilot = autopilot;
    r.gh.open(pull(2, 'hq-agent/20261202-abcdef12'));
    r.gh.open(pull(3, 'galexii-20261127-0e2b11d7'));
    await r.qa.onPulls(r.gh.pulls.items);
    assert.equal(r.qa.state().policy.autoReview, false);
    assert.deepEqual(r.prompts, [], 'no worker was given a review of Mission Control\'s PRs');
    assert.equal(r.spawned(), 0, 'nobody was hired');
  }
});

test('QA scope, the risk this pins: if automatic merging were turned on, Mission Control\'s PRs WOULD be given to an idle reviewer', async (t) => {
  // This is why the runbook keeps AGENT_OFFICE_AUTOMERGE closed through Stage 4 (its G-3), and why a person
  // should not assign reviews of hq-agent/ or galexii- PRs from Icathos's board.
  const r = qaRig(t);
  const notes: string[] = [];
  r.qa.autopilot = { on: () => true, allows: () => true, note: (kind, n) => void notes.push(`${kind}:${n}`) };
  r.gh.open(pull(2, 'hq-agent/20261202-abcdef12'));
  await r.qa.onPulls(r.gh.pulls.items);
  assert.deepEqual(notes, ['assigned:2']);
  assert.equal(r.prompts.length, 1);
  assert.equal(r.prompts[0].id, r.reviewer.id);
  assert.equal(r.spawned(), 0, 'still nobody hired');
});

// ── 4. Owner-inbox exclusivity ───────────────────────────────────────────────────

/** Code without its comments (block comments, and line comments starting a line or following code after a space). */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** Every .ts file under src/, as code without comments (a comment may cite a decision; code may not act on it). */
function sources(dir = path.join(import.meta.dirname, '..', 'src')): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (e.name.endsWith('.ts')) out.push({ file: path.relative(path.join(import.meta.dirname, '..'), p), text: code(readFileSync(p, 'utf8')) });
  }
  return out;
}

// Sky's Decision 21 exception is these two modules, not an owner-inbox filename pattern.
const INBOX_MODULES = new Set(['src/server/owner-inbox.ts', 'src/server/owner-inbox-cli.ts']);
// Wiring files stay covered: only their exact approved dependency import is allowed.
const INBOX_IMPORTS: Readonly<Record<string, string>> = {
  'src/server/cli.ts': "const { inboxCommand } = await import('./owner-inbox-cli.js');",
  'src/server/office/core.ts': "import { registerOwnerInbox } from '../owner-inbox.js';",
  'src/server/server.ts': "import { startOwnerInbox, stopOwnerInbox } from './owner-inbox.js';",
};
// Sky approved only these literal entries inside merge.ts's GOVERNANCE array.
const INBOX_GOVERNANCE = new Set([
  String.raw`/^src\/server\/owner-inbox[^/]*$/i,`,
  String.raw`/^tests\/owner-inbox[^/]*$/i,`,
  String.raw`/^docs\/owner-inbox\.md$/i,`,
]);
function assertInboxBoundary(file: string, text: string) {
  const normalized = file.split(path.sep).join('/');
  if (INBOX_MODULES.has(normalized)) return;
  let checked = text.split(/\r?\n/).filter(line => line.trim() !== INBOX_IMPORTS[normalized]).join('\n');
  if (normalized === 'src/shared/merge.ts') {
    checked = checked.replace(/(^const GOVERNANCE: RegExp\[\] = \[\n)([\s\S]*?)(^\];)/m, (_match, start, body, end) =>
      start + body.split('\n').filter((line: string) => !INBOX_GOVERNANCE.has(line.trim())).join('\n') + end);
  }
  assert.doesNotMatch(checked, /@chief/i, `${file} mentions @chief`);
  assert.doesNotMatch(checked, /owner[- ]inbox/i, `${file} mentions an owner inbox`);
  assert.doesNotMatch(checked, /ai-operations-hq/i, `${file} names the governance repository`);
}

test('owner inbox: only the two approved reader modules may read @chief notes', () => {
  const all = sources();
  assert.ok(all.length > 100, 'scanned the office source');
  for (const { file, text } of all) assertInboxBoundary(file, text);
  // Outside the two approved reader modules, the issue-comments call below is the office POSTING a
  // comment someone wrote in its UI. The approved reader lists comments through its fixed inboxApi.
  const commentCalls = all.flatMap(({ file, text }) => [...text.matchAll(/issues\/\$\{[^}]+\}\/comments/g)].map(() => file));
  assert.deepEqual(commentCalls, [path.join('src', 'server', 'github.ts')]);
  const github = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'github.ts'), 'utf8');
  const call = github.match(/.*issues\/\$\{n\}\/comments.*/)?.[0] ?? '';
  assert.match(call, /'--method', 'POST'/);
});

// ── 5. No state copied ───────────────────────────────────────────────────────────

test("no state copied: the office's source never names Mission Control's folders or files", () => {
  for (const { file, text } of sources()) {
    for (const re of [/hq-2-(rts|work|tauri)/i, /mission-control/i, /merges\.local\.jsonl/, /agent\.local\.runs/, /runtime\.local\.jobs/, /hq-agent-worktrees/]) {
      assert.doesNotMatch(text, re, `${file} mentions ${re}`);
    }
  }
});


test('owner inbox guard still catches non-inbox files and extra wiring-file content', () => {
  for (const file of ['src/server/other.ts', 'src/server/owner-inbox-extra.ts', 'src/server/cli.ts']) {
    for (const text of ["const address = '@chief';", "const name = 'owner-inbox';", "const repo = 'fuzyb/ai-operations-hq';"]) {
      assert.throws(() => assertInboxBoundary(file, text), /mentions|names/);
    }
  }
  const file = 'src/server/cli.ts';
  assert.doesNotThrow(() => assertInboxBoundary(file, INBOX_IMPORTS[file]));
  assert.throws(() => assertInboxBoundary(file, INBOX_IMPORTS[file] + "\nconst address = '@chief';"), /mentions @chief/);
  assert.throws(() => assertInboxBoundary('src/server/other.ts', INBOX_IMPORTS[file]), /mentions an owner inbox/);
});

test('owner inbox governance exception permits only the three exact array entries in merge.ts', () => {
  const entries = [...INBOX_GOVERNANCE].map(line => '  ' + line).join('\n');
  const approved = 'const GOVERNANCE: RegExp[] = [\n' + entries + '\n];';
  assert.doesNotThrow(() => assertInboxBoundary('src/shared/merge.ts', approved));
  assert.throws(() => assertInboxBoundary('src/shared/other.ts', approved), /mentions an owner inbox/);
  for (const extra of ["const name = 'owner-inbox';", "const address = '@chief';", "const repo = 'fuzyb/ai-operations-hq';", ...INBOX_GOVERNANCE]) {
    assert.throws(() => assertInboxBoundary('src/shared/merge.ts', approved + '\n' + extra), /mentions|names/);
  }
  assert.throws(() => assertInboxBoundary('src/shared/merge.ts', approved.replace('owner-inbox[^/]', 'owner-inbox-extra[^/]')), /mentions an owner inbox/);
  assert.throws(() => assertInboxBoundary('src/shared/merge.ts', approved.replace('$/i,', "$/i, const name = 'owner-inbox';")), /mentions an owner inbox/);
});
