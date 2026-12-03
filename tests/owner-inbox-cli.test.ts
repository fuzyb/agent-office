import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inboxCommand } from '../src/server/owner-inbox-cli.js';
import { commentLink, readInboxConfig, readInboxState, saveInboxState } from '../src/server/owner-inbox.js';
function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), 'inbox-cli-')); const dir = path.join(home, '.agent-office'); mkdirSync(dir);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'floors.json'), JSON.stringify([{ id: 'icathos', repo: 'fuzyb/agent-office' }]));
  const calls: string[][] = [], output: string[] = [];
  const baseline = { id: 1, body: 'baseline', html_url: commentLink(1), issue_url: 'https://api.github.com/repos/fuzyb/ai-operations-hq/issues/26',
    created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', user: { login: 'Sky' } };
  const opts = { env: {} as NodeJS.ProcessEnv, out: (text: string) => output.push(text), gh: async (args: string[]) => { calls.push(args); return JSON.stringify(baseline); } };
  const run = (args: string[]) => inboxCommand(['--dir', home, ...args], opts);
  return { home, dir, calls, output, opts, baseline, run };
}
const ON = ['on', '--after', '1', '--floor', 'icathos'];

test('on requires baseline and floor, writes private config/state; status/off same home', async t => {
  const r = fixture(t);
  for (const args of [['on'], ['on', '--floor', 'icathos'], ['on', '--after', '1'], ['on', '--after', '--floor', 'icathos'], [...ON, '--after', '2'], ['on', '--after', '../1', '--floor', 'icathos']]) assert.equal(await r.run(args), 2);
  assert.equal(r.calls.length, 0); assert.equal(await r.run(ON), 0);
  assert.deepEqual(r.calls, [['api', 'repos/fuzyb/ai-operations-hq/issues/comments/1']]);
  const c = readInboxConfig(r.dir)!; assert.equal(c.after, 1); assert.equal(c.floor, 'icathos');
  assert.equal(readInboxState(r.dir, c).cursor, 1);
  if (process.platform !== 'win32') for (const file of ['owner-inbox.json', 'owner-inbox-state.json']) assert.equal(statSync(path.join(r.dir, file)).mode & 0o777, 0o600);
  assert.equal(await r.run(['status']), 0); assert.equal(JSON.parse(r.output.at(-1)!).enabled, true);
  assert.equal(await r.run(['off']), 0); assert.equal(readInboxConfig(r.dir)!.enabled, false);
});

test('baseline must exist on exactly the watched issue; invalid floor refuses before gh', async t => {
  for (const mode of ['missing', 'pr', 'other-issue', 'other-id', 'floor']) {
    const r = fixture(t);
    if (mode === 'missing') r.opts.gh = async () => { throw new Error('HTTP404 secret body'); };
    if (mode === 'pr') r.baseline.html_url = 'https://github.com/fuzyb/ai-operations-hq/pull/26#issuecomment-1';
    if (mode === 'other-issue') r.baseline.issue_url = 'https://api.github.com/repos/fuzyb/ai-operations-hq/issues/27';
    if (mode === 'other-id') r.baseline.id = 2;
    if (mode === 'floor') writeFileSync(path.join(r.dir, 'floors.json'), JSON.stringify([{ id: 'icathos', repo: 'fuzyb/other' }]));
    assert.equal(await r.run(ON), 1); assert.equal(readInboxConfig(r.dir), null);
    assert.doesNotMatch(r.output.join('\n'), /secret body/); if (mode === 'floor') assert.equal(r.calls.length, 0);
  }
});

test('off default status and environment kill switch; refuses switches from worker terminals', async t => {
  const r = fixture(t); await r.run(['status']); assert.equal(JSON.parse(r.output.at(-1)!).enabled, false);
  for (const marker of ['AGENT_OFFICE_WORKER_ID', 'AGENT_OFFICE_HOOK_URL', 'AGENT_OFFICE_HOOK_TOKEN']) {
    r.opts.env = { [marker]: 'present' }; assert.equal(await r.run(ON), 1); assert.equal(await r.run(['off']), 1); assert.equal(await r.run(['retry', '1']), 1);
  }
  r.opts.env = { AGENT_OFFICE_OWNER_INBOX: 'off' }; assert.equal(await r.run(ON), 1); assert.equal(r.calls.length, 0);
  r.opts.env = {}; assert.equal(await r.run(ON), 0);
  r.opts.env = { AGENT_OFFICE_OWNER_INBOX: 'off' }; await r.run(['status']); assert.equal(JSON.parse(r.output.at(-1)!).killSwitch, true);
});

test('active inbox cannot reset baseline; off/on preserves cursor; pending and unconfirmed require resolution', async t => {
  const r = fixture(t); await r.run(ON); assert.equal(await r.run(ON), 1);
  const c = readInboxConfig(r.dir)!; const s = readInboxState(r.dir, c); s.cursor = 5; s.delivered = [5]; saveInboxState(r.dir, s);
  await r.run(['off']); assert.equal(await r.run(ON), 0); assert.equal(readInboxState(r.dir, c).cursor, 5);
  await r.run(['off']); s.pending = [{ id: 6, part: 0 }]; s.flight = { id: 6, part: 0, worker: 'chief' }; saveInboxState(r.dir, s);
  assert.equal(await r.run(ON), 0); assert.equal(readInboxState(r.dir, c).flight?.id, 6); assert.equal(await r.run(['retry', '99']), 1); assert.equal(await r.run(['retry', '6']), 0);
  assert.equal(readInboxState(r.dir, c).flight, null);
});

test('exclusive lock and corrupt state fail closed; no raw file content in errors', async t => {
  const r = fixture(t); await r.run(ON); writeFileSync(path.join(r.dir, 'owner-inbox-lock.json'), '');
  assert.equal(await r.run(['off']), 1); rmSync(path.join(r.dir, 'owner-inbox-lock.json'));
  writeFileSync(path.join(r.dir, 'owner-inbox-state.json'), 'SECRET');
  assert.equal(await r.run(['status']), 1); assert.doesNotMatch(r.output.join('\n'), /SECRET/);
  assert.ok(readFileSync(path.join(r.dir, 'owner-inbox.json'), 'utf8').length);
});
