// Pause and Resume (Icathos, owner decision B, fuzyb/ai-operations-hq#26 7331868919): a hold on NEW turns.
// While paused, every delivery (a prompt, or a start with a prompt or the carry-on prompt) is refused with a
// reason and nothing is typed; a running turn is never interrupted; lifting the pause sends nothing; the pause
// survives a restart. No real CLI or terminal host is started: the manager is never start()ed, its workers are
// restored offline from a saved file, and the terminal and launch are stand-ins that only record.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/server/usage.js';
import { WorkerManager, type WorkerEvents } from '../src/server/workers.js';
import { DESK_BY_ID } from '../src/shared/layout.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const desk = [...DESK_BY_ID.values()].find((d) => !d.station && !d.room)!.id;
const shellDesk = [...DESK_BY_ID.values()].filter((d) => !d.station && !d.room)[1]!.id;

type Internal = {
  workers: Map<string, { info: WorkerInfo; pty?: { write(s: string): void }; interrupted?: boolean; pendingPrompt?: string }>;
  launch: (w: unknown, prompt?: string) => void;
  handleOf: (w: unknown) => { prompt(text: string): string | undefined };
};

function office(t: { after(fn: () => void): void }, saved: Partial<WorkerInfo>[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'ao-pause-'));
  const data = path.join(root, '.agent-office');
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, 'workers.json'), JSON.stringify(saved));
  const updates: WorkerInfo[] = [];
  const events: WorkerEvents = { update: (i: WorkerInfo) => void updates.push(i), remove() {}, data() {}, screen() {}, toast() {} };
  const manager = new WorkerManager(root, data, process.execPath, [], { url: 'http://127.0.0.1:1', token: '' }, events, new Ledger(data, { pauseHiring: false }, () => {}, () => {}));
  const inner = manager as unknown as Internal;
  // Stand-ins: what would be typed, and what would be launched. Nothing real starts.
  const typed: string[] = [];
  const launched: (string | undefined)[] = [];
  inner.launch = (_w, prompt) => void launched.push(prompt);
  const attach = (id: string) => { inner.workers.get(id)!.pty = { write: (s: string) => void typed.push(s) }; };
  const detach = () => { for (const w of inner.workers.values()) w.pty = undefined; };
  t.after(() => {
    detach();
    manager.shutdown(true);
    try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may hold it briefly */ }
  });
  return { manager, inner, typed, launched, attach, detach, updates, data, root };
}

const agent = (p: Partial<WorkerInfo> = {}): Partial<WorkerInfo> => ({ id: 'w1', kind: 'agent', provider: 'claude', deskId: desk, name: 'Builder', createdBy: 'x', createdAt: 1, ...p });

test('pause: a running worker is never interrupted, nothing is typed, and every new message is refused with a reason', async (t) => {
  const o = office(t, [agent()]);
  o.attach('w1');
  o.manager.get('w1')!.status = 'working'; // mid-turn
  assert.equal(o.manager.pause('w1', 'Sky'), undefined);
  assert.deepEqual(o.typed, [], 'pausing types nothing (no Escape, no interrupt)');
  assert.equal(o.manager.get('w1')!.status, 'working', 'the running turn goes on');
  assert.equal(o.manager.get('w1')!.paused?.by, 'Sky');
  assert.ok(o.updates.some((u) => u.paused), 'the floor hears it');
  assert.equal(o.manager.prompt('w1', 'do more', 'Ada'), 'Builder is paused');
  await new Promise((r) => setTimeout(r, 200)); // past the delayed Enter of a real delivery
  assert.deepEqual(o.typed, [], 'a refused prompt types nothing, not even Enter');
  assert.equal(o.manager.pause('w1', 'Sky'), 'Builder is already paused');
});

test('unpause sends nothing; the next prompt is delivered as before', async (t) => {
  const o = office(t, [agent()]);
  o.attach('w1');
  o.manager.pause('w1', 'Sky');
  assert.equal(o.manager.unpause('w1'), undefined);
  assert.equal(o.manager.get('w1')!.paused, undefined);
  assert.deepEqual(o.typed, [], 'lifting a pause sends nothing');
  assert.equal(o.manager.unpause('w1'), 'Builder is not paused');
  assert.equal(o.manager.prompt('w1', 'carry on', 'Ada'), undefined);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(o.typed, ['\x1b[200~carry on\x1b[201~', '\r']);
});

test('a paused worker that is not running may start, but never with a message or the carry-on prompt', (t) => {
  const o = office(t, [agent()]);
  const w = o.inner.workers.get('w1')!;
  w.info.sessionId = 'sess-1';
  w.interrupted = true; // cut off mid-turn by a restart
  o.manager.pause('w1', 'Sky');
  assert.equal(o.manager.resume('w1', 'a new task'), 'Builder is paused');
  assert.deepEqual(o.launched, [], 'refused before anything starts');
  assert.equal(o.manager.get('w1')!.status, 'offline', 'unchanged');
  assert.equal(o.manager.resume('w1'), undefined);
  assert.deepEqual(o.launched, [undefined], 'started with no prompt: no turn');
  assert.equal(w.interrupted, true, 'the carry-on waits for the pause to be lifted');
  // Unpaused: the next start carries on, as before.
  o.detach();
  o.manager.unpause('w1');
  assert.equal(o.manager.resume('w1'), undefined);
  assert.equal(o.launched.length, 2);
  assert.ok(o.launched[1] && o.launched[1].length > 0, 'the carry-on prompt');
  assert.equal(w.interrupted, false);
});

test("the worker-to-worker path and other callers get the same refusal: a prompt for a paused worker that isn't running is not turned into a start", (t) => {
  const o = office(t, [agent()]);
  o.manager.pause('w1', 'Sky');
  // /office/workers/tell starts a stopped worker only when prompt() says 'Worker is not running'.
  assert.equal(o.manager.prompt('w1', 'hello'), 'Builder is paused');
  // A pending prompt (a Muse resume) that meets a pause is kept for later, never dropped.
  const w = o.inner.workers.get('w1')!;
  assert.equal(o.inner.handleOf(w).prompt('pending text'), 'Builder is paused');
  assert.equal(w.pendingPrompt, 'pending text');
});

test('only agents can be paused; unknown workers say so', (t) => {
  const o = office(t, [agent(), { id: 'sh', kind: 'shell', deskId: shellDesk, name: 'Shell', createdBy: 'x', createdAt: 1 }]);
  assert.equal(o.manager.pause('sh', 'Sky'), 'Shell is a shell, not an agent');
  assert.equal(o.manager.pause('nobody', 'Sky'), 'No such worker');
  assert.equal(o.manager.unpause('nobody'), 'No such worker');
});

test('a pause survives a restart; a malformed saved pause is dropped; a shell never comes back paused', (t) => {
  const o = office(t, [agent()]);
  o.manager.pause('w1', 'Sky');
  const saved = JSON.parse(readFileSync(path.join(o.data, 'workers.json'), 'utf8')) as Record<string, unknown>[];
  assert.equal((saved[0].paused as { by: string }).by, 'Sky');
  const again = office(t, saved as Partial<WorkerInfo>[]);
  assert.equal(again.manager.get('w1')!.paused?.by, 'Sky');
  assert.equal(again.manager.prompt('w1', 'x'), 'Builder is paused');
  const bad = office(t, [
    agent({ paused: { by: 7, at: 'yesterday' } as never }),
    { id: 'sh', kind: 'shell', deskId: shellDesk, name: 'Shell', createdBy: 'x', createdAt: 1, paused: { by: 'Sky', at: 1 } },
  ]);
  assert.equal(bad.manager.get('w1')!.paused, undefined);
  assert.equal(bad.manager.get('sh')!.paused, undefined);
});

test('the manager only asks pause.ts: one check in the delivery and in a start with a prompt, and no mark of its own', () => {
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'workers', 'manager.ts'), 'utf8');
  assert.equal(/\.paused\b/.test(src), false, 'the manager never reads or writes the pause mark itself');
  // (The signature's start: prompt() also takes an Enter-time re-check since decision J.)
  const start = src.indexOf('  prompt(id: string, text: string, by?: string');
  assert.ok(start > 0, 'found prompt()');
  const prompt = src.slice(start, src.indexOf('  /** Pushes a worktree worker'));
  assert.match(prompt, /^ {4}if \(held\(w\.info\)\) return held\(w\.info\);$/m, 'the one check in prompt()');
  assert.ok(prompt.indexOf('held(w.info)') < prompt.indexOf('.write('), 'checked before anything is typed');
  const resume = src.slice(src.indexOf('  resume(id: string, prompt?: string)'), src.indexOf('  station(deskId'));
  assert.match(resume, /if \(prompt && held\(w\.info\)\) return held\(w\.info\);/, 'and in a start with a prompt');
});
