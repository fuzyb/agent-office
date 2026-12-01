// The backend boundary itself: what icathos/api and icathos/server may import, and how the
// first live seam (Agent Office's worker record) maps onto the read model.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerInfo } from '../../../src/shared/protocol/workers.js';
import { stateFromOffice, workerFromOffice } from '../../server/office-status.js';
import { createFixtureBackend } from '../../server/fixtures.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).filter((f) => f.endsWith('.ts')).map((f) => join(root, dir, f));
}

function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?from\s+'([^']+)'/gms)].map((m) => `${m[2] ? 'type ' : ''}${m[3]}`);
}

test('icathos/api imports nothing but itself, so browser, Electron and Node can all load it', () => {
  for (const f of sources('api')) {
    for (const spec of imports(f)) {
      assert.match(spec, /^(type )?\.\/[a-z-]+\.js$/, `${f} imports ${spec}`);
    }
  }
});

test('icathos/server loads no Node built-ins, no packages and no office runtime (type-only office imports)', () => {
  for (const f of sources('server')) {
    for (const spec of imports(f)) {
      const ok = /^(type )?\.\.?\/(api\/)?[a-z-]+\.js$/.test(spec) || /^type \.\.\/\.\.\/src\/shared\//.test(spec);
      assert.ok(ok, `${f} imports ${spec}`);
    }
  }
});

test('nothing in the backend reaches for processes, the network or model APIs', () => {
  for (const f of [...sources('api'), ...sources('server')]) {
    const text = readFileSync(f, 'utf8');
    for (const banned of ['child_process', 'node:net', 'node:http', 'fetch(', 'XMLHttpRequest', 'WebSocket(', 'process.env']) {
      assert.equal(text.includes(banned), false, `${f} mentions ${banned}`);
    }
  }
});

test('the example snapshot in api/README.md is exactly what the fixture backend serves', () => {
  const readme = readFileSync(join(root, 'api', 'README.md'), 'utf8');
  const block = readme.match(/```json\r?\n(\{\r?\n  "apiVersion"[\s\S]*?)\r?\n```/);
  assert.ok(block, 'README has the example snapshot');
  const example = JSON.parse(block[1]);
  const s = createFixtureBackend().snapshot();
  const keep = (ids: string[]) => (x: { id: string }) => ids.includes(x.id);
  assert.deepEqual(example, {
    ...s,
    workers: s.workers.filter(keep(example.workers.map((w: { id: string }) => w.id))),
    tasks: s.tasks.filter(keep(example.tasks.map((t: { id: string }) => t.id))),
  });
});

const NOW = '2026-12-01T17:30:00.000Z';

function info(p: Partial<WorkerInfo>): WorkerInfo {
  return {
    id: 'w1', kind: 'agent', provider: 'codex', deskId: 'd1', name: 'Builder', color: '#fff', status: 'working',
    acked: false, createdBy: 'owner', createdAt: Date.parse('2026-12-01T15:00:00Z'), cols: 80, rows: 24,
    viewers: [], viewerIds: [], ...p,
  } as WorkerInfo;
}

test('every Agent Office status maps to a true Icathos state; not-running workers are unknown, never busy', () => {
  const expected = {
    starting: 'starting', idle: 'idle', working: 'working', needs_input: 'needs-you', done: 'done', exited: 'unknown', offline: 'unknown',
  } as const;
  for (const [status, state] of Object.entries(expected)) {
    assert.equal(stateFromOffice(status as WorkerInfo['status'], {}, NOW).state, state, status);
  }
  assert.equal(stateFromOffice('needs_input', {}, NOW).blocker?.kind, 'needs-owner');
  assert.match(stateFromOffice('exited', { exitCode: 3 }, NOW).blocker?.text ?? '', /code 3/);
});

test('office worker → Icathos worker: shells and other providers are not shown; links come from the caller', () => {
  const link = { taskId: 't1', district: 'icathos', floorDefaultProvider: 'claude' };
  const w = workerFromOffice(info({ status: 'needs_input', waitingSince: Date.parse('2026-12-01T17:00:00Z') }), link, NOW)!;
  assert.equal(w.provider, 'codex');
  assert.equal(w.state, 'needs-you');
  assert.equal(w.stateSince, '2026-12-01T17:00:00.000Z');
  assert.equal(w.taskId, 't1');
  assert.equal(w.role, 'general-worker');
  assert.equal(w.lastMessage, null, 'not in the office record, so unknown');

  assert.equal(workerFromOffice(info({ provider: undefined }), link, NOW)?.provider, 'claude', 'no provider means the floor default');
  assert.equal(workerFromOffice(info({ kind: 'shell' }), link, NOW), null);
  assert.equal(workerFromOffice(info({ provider: 'grok' as WorkerInfo['provider'] }), link, NOW), null);
});
