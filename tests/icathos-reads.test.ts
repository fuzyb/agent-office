// The Icathos reads kept out of the manager (workers/icathos-reads.ts): the last reply is read only from the
// worker's own transcript under ITS OWN Claude config folder (the office's, or the hiring account's), and the
// checklist from its own handoff, preferring the one that names its task. Temporary folders only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { claudeHomes, CHECKLIST_TTL_MS, IcathosReads } from '../src/server/workers/icathos-reads.js';
import { findHandoff, taskIdOf } from '../src/server/workers/handoff-checklist.js';
import type { Worker } from '../src/server/workers/types.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const SID = '0b7c2a8e-1111-4222-8333-944455556666';

function tmp(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-reads-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const said = (text: string) => JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n';
function transcript(home: string, text: string): string {
  const dir = path.join(home, 'projects', 'proj');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SID}.jsonl`);
  writeFileSync(file, said(text));
  return file;
}
function worker(p: { info?: Partial<WorkerInfo>; owner?: string; transcript?: string; state?: unknown } = {}): Worker {
  return {
    info: { id: 'w1', kind: 'agent', provider: 'claude', name: 'Builder', sessionId: SID, createdAt: 0, ...p.info } as WorkerInfo,
    owner: p.owner,
    tracker: { transcript: p.transcript },
    state: p.state,
  } as unknown as Worker;
}

test('claudeHomes: CLAUDE_CONFIG_DIR when set, else ~/.claude', () => {
  assert.deepEqual(claudeHomes({ CLAUDE_CONFIG_DIR: '/acct/claude' }), [path.resolve('/acct/claude')]);
  assert.ok(claudeHomes({}).includes(path.resolve(homedir(), '.claude')));
});

test("the last reply: only from the worker's own config folder; an account's worker from the account's", (t) => {
  const office = tmp(t);
  const account = tmp(t);
  const officeFile = transcript(office, 'from the office worker');
  const accountFile = transcript(account, 'from the account worker');
  const envs: (string | undefined)[] = [];
  const env = (owner: string | undefined) => { envs.push(owner); return { CLAUDE_CONFIG_DIR: owner === 'acct-1' ? account : office }; };
  let w = worker({ transcript: officeFile });
  const reads = new IcathosReads({ worker: () => w, cwd: () => office, env });
  assert.equal(reads.lastSaid('w1')?.text, 'from the office worker');
  // The office worker's hook names the account's transcript: not its own folder, never read.
  w = worker({ transcript: accountFile });
  assert.equal(reads.lastSaid('w1'), null);
  // The account's own worker reads from the account's folder, and not from the office's.
  w = worker({ owner: 'acct-1', transcript: accountFile });
  assert.equal(reads.lastSaid('w1')?.text, 'from the account worker');
  w = worker({ owner: 'acct-1', transcript: officeFile });
  assert.equal(reads.lastSaid('w1'), null);
  assert.ok(envs.includes('acct-1') && envs.includes(undefined));
});

test('Codex reads from its own CODEX_HOME; other providers, shells and unknown workers read nothing', (t) => {
  const home = tmp(t);
  mkdirSync(path.join(home, 'sessions'), { recursive: true });
  const file = path.join(home, 'sessions', `rollout-1-${SID}.jsonl`);
  writeFileSync(file, JSON.stringify({ timestamp: '2026-12-01T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Review posted.' }] } }) + '\n');
  let w: Worker | undefined = worker({ info: { provider: 'codex' }, state: { transcript: file, home } });
  const reads = new IcathosReads({ worker: () => w, cwd: () => home, env: () => ({}) });
  assert.equal(reads.lastSaid('w1')?.text, 'Review posted.');
  for (const other of [worker({ info: { provider: 'grok' as never }, transcript: file }), worker({ info: { kind: 'shell' } }), worker({ info: { sessionId: undefined } }), undefined]) {
    w = other;
    assert.equal(reads.lastSaid('w1'), null);
  }
});

test('caches: an unchanged transcript is not re-read; the checklist is looked up at most every 30 s', (t) => {
  const home = tmp(t);
  const file = transcript(home, 'first');
  const root = tmp(t);
  mkdirSync(path.join(root, 'work'), { recursive: true });
  writeFileSync(path.join(root, 'work', 'handoff.md'), '## Definition of done\n- [x] a\n- [ ] b\n');
  let now = 1_000_000;
  const reads = new IcathosReads({ worker: () => worker({ transcript: file }), cwd: () => root, env: () => ({ CLAUDE_CONFIG_DIR: home }) }, () => now);
  assert.equal(reads.lastSaid('w1')?.text, 'first');
  writeFileSync(file, said('second'), { flag: 'a' });
  assert.equal(reads.lastSaid('w1')?.text, 'second', 'changed: read again');
  assert.deepEqual(reads.checklist('w1'), { done: 1, total: 2 });
  writeFileSync(path.join(root, 'work', 'handoff.md'), '## Definition of done\n- [x] a\n- [x] b\n');
  assert.deepEqual(reads.checklist('w1'), { done: 1, total: 2 }, 'within the TTL: the cached count');
  now += CHECKLIST_TTL_MS;
  assert.deepEqual(reads.checklist('w1'), { done: 2, total: 2 });
});

test("the handoff: the one naming the worker's own task, never another task's; the newest only when the task isn't known", (t) => {
  const root = tmp(t);
  const put = (rel: string, text: string, mtime: number) => {
    const f = path.join(root, rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text);
    utimesSync(f, mtime / 1000, mtime / 1000);
    return f;
  };
  const mine = put('work/hq/obj/t9-board/handoff.md', '---\ntask-id: t9-board\n---\n## Definition of done\n- [x] a\n', 2_000_000);
  const byLine = put('icathos/docs/backend/stage3-handoff.md', '<!-- saved -->\ntask-id: icathos-s3-backend (Stage 3)\n## Definition of done\n- [ ] x\n', 3_000_000);
  const other = put('work/hq/obj/t10-other/handoff.md', '---\ntask-id: t10-other\n---\n## Definition of done\n- [ ] z\n', 4_000_000); // newest: merged in later
  assert.equal(findHandoff(root, 0, 't9-board'), mine, 'by its folder');
  assert.equal(findHandoff(root, 0, 'icathos-s3-backend'), byLine, 'by its task-id line');
  assert.equal(findHandoff(root, 0, 'not-there'), undefined, "its own isn't there: unknown, never another task's");
  assert.equal(findHandoff(root, 0, null), other, 'task unknown: the newest, a best effort');
  assert.equal(findHandoff(root, 0, '../escape'), other, 'a malformed id is ignored');
  assert.equal(taskIdOf('You are the Developer.\ntask-id: icathos-s3-backend (Icathos Stage 3, Talk and track)\n'), 'icathos-s3-backend');
  assert.equal(taskIdOf('no task here'), null);
  assert.equal(taskIdOf(undefined), null);
});

test("the checklist uses the task named in the worker's own prompt", (t) => {
  const root = tmp(t);
  const put = (rel: string, text: string, mtime: number) => {
    const f = path.join(root, rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text);
    utimesSync(f, mtime / 1000, mtime / 1000);
  };
  put('work/a/t1-mine/handoff.md', '## Definition of done\n- [x] a\n- [ ] b\n- [ ] c\n', 2_000_000);
  put('work/a/t2-theirs/handoff.md', '## Definition of done\n- [x] only\n', 3_000_000); // newer: another task's
  const w = worker({ info: { prompt: 'Assignment\ntask-id: t1-mine\n' } });
  const reads = new IcathosReads({ worker: () => w, cwd: () => root, env: () => ({}) });
  assert.deepEqual(reads.checklist('w1'), { done: 1, total: 3 });
});
