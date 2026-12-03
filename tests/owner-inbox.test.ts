import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OwnerInbox, classify, commentLink, inboxApi, inboxParts, initialInboxState, readInboxState, saveInboxConfig, saveInboxState, type InboxComment, type InboxConfig, registerOwnerInbox, startOwnerInbox, stopOwnerInbox } from '../src/server/owner-inbox.js';
import { inboxCommand } from '../src/server/owner-inbox-cli.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

const note = (id: number, body = '@chief build this', login = 'Sky'): InboxComment => ({ id, body, user: { login },
  html_url: commentLink(id), issue_url: 'https://api.github.com/repos/fuzyb/ai-operations-hq/issues/26',
  created_at: `2026-12-02T10:00:${String(id % 60).padStart(2, '0')}Z`, updated_at: '2026-12-02T10:01:00Z' });
const chief = (id = 'chief'): WorkerInfo => ({ id, kind: 'agent', role: 'chief-of-staff', provider: 'codex', status: 'idle', name: id } as WorkerInfo);
function rig(t: TestContext, enabled = true) {
  const home = mkdtempSync(path.join(tmpdir(), 'owner-inbox-'));
  // A fixture only: never reads any running office's files.
  const dir = path.join(home, '.agent-office');
  const { mkdirSync } = requireFs;
  mkdirSync(dir);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cfg: InboxConfig = { version: 1, enabled, generation: 'test', floor: 'icathos', after: 1, since: note(1).created_at };
  saveInboxState(dir, initialInboxState(cfg)); saveInboxConfig(dir, cfg);
  writeFileSync(path.join(dir, 'floors.json'), JSON.stringify([{ id: cfg.floor, repo: 'fuzyb/agent-office' }]));
  let now = 1000, limited = false;
  let workers = [chief()]; let repo = 'fuzyb/agent-office'; let listed: InboxComment[] = [];
  const comments = new Map<number, InboxComment>();
  const guards: (() => boolean)[] = [];
  const calls: string[][] = [], sent: { id: string; text: string }[] = [], alerts: string[] = [];
  let failure = false, crash = false, refusal = false;
  const gh = async (args: string[]) => {
    calls.push(args);
    if (failure) throw new Error('raw secret comment must not leak');
    if (args[1] === 'user') return 'Sky\n';
    const item = args[1].match(/\/issues\/comments\/(\d+)$/);
    if (item) { const c = comments.get(Number(item[1])); if (!c) throw new Error('HTTP 404'); return JSON.stringify(c); }
    const page = Number(new URL('https://api.github.com/' + args[1]).searchParams.get('page'));
    return JSON.stringify(listed.slice((page - 1) * 100, page * 100));
  };
  const deps = { dataDir: dir, gh, now: () => now, env: {} as NodeJS.ProcessEnv,
    floor: (id: string) => id === cfg.floor ? { repo, workers } : undefined, limited: () => limited,
    prompt: (_floor: string, id: string, text: string, stillMay: () => boolean) => {
      guards.push(stillMay);
      assert.ok(stillMay());
      assert.deepEqual(readInboxState(dir, cfg).flight, { id: Number(text.match(/issuecomment-(\d+)/)![1]), part: Number(text.match(/Owner note (\d+)/)![1]) - 1, worker: id });
      if (crash) throw new Error('ambiguous-send');
      if (refusal) return 'refused';
      sent.push({ id, text }); return undefined;
    }, alert: (_floor: string, text: string) => alerts.push(text) };
  let reader = new OwnerInbox(deps);
  t.after(() => reader.stop());
  return { home, dir, cfg, calls, sent, alerts, comments, deps, guards,
    state: () => readInboxState(dir, cfg), reader: () => reader,
    add: (c: InboxComment) => { listed.push(c); comments.set(c.id, c); },
    poll: async () => { now += 2_000_000; await reader.poll(); },
    advance: (ms: number) => { now += ms; }, check: () => reader.poll(),
    restart: () => { reader.stop(); reader = new OwnerInbox(deps); },
    workers: (v: WorkerInfo[]) => { workers = v; }, limited: (v: boolean) => { limited = v; }, repo: (v: string) => { repo = v; },
    failure: (v: boolean) => { failure = v; }, crash: (v: boolean) => { crash = v; }, refusal: (v: boolean) => { refusal = v; },
  };
}
import * as requireFs from 'node:fs';

test('off by default and kill switch wins without any GitHub reads', async t => {
  const r = rig(t); rmSync(path.join(r.dir, 'owner-inbox.json'));
  await r.poll(); assert.deepEqual(r.calls, []);
  saveInboxConfig(r.dir, r.cfg); r.deps.env.AGENT_OFFICE_OWNER_INBOX = 'off';
  r.add(note(2)); await r.poll(); assert.deepEqual(r.calls, []); assert.deepEqual(r.sent, []);
});

test('owner note arrives once, baseline excluded, login read once, no replay after restart or edits', async t => {
  const r = rig(t); r.add(note(1)); r.add(note(2)); await r.poll();
  assert.equal(r.sent.length, 1); assert.deepEqual(r.state().delivered, [2]);
  r.comments.set(2, note(2, '@chief edited')); await r.poll(); r.restart(); await r.poll();
  assert.equal(r.sent.length, 1); assert.equal(r.state().cursor, 2);
  assert.equal(r.calls.filter(c => c[1] === 'user').length, 2);
});

test('marker and addressing parity, relay footer accepted, quotes removed BEFORE markers', () => {
  for (const marker of ['Generated with [Claude Code]', 'Generated by [Codex]', 'Co-Authored-By: Claude', 'Co-Authored-By: Codex', 'Claude-Session:', 'Delivered from AI Operations HQ', '[Owner message from GitHub]', 'Independent review (']) {
    assert.equal(classify(note(2, '@chief hello\n' + marker), 'sky').reason, 'agent-marker');
  }
  for (const text of ['@chiefs x', '@chief-of-staff-bot x', 'hello @chief x', '**@chief** x', '> @chief x']) assert.ok(classify(note(2, text), 'sky').reason);
  for (const text of ['@chief okay', '`@chief` okay', '@CHIEF okay', '> quoted\n@chief okay', '@chief okay\n> Generated with [Codex]', '@chief okay\n_Generated by [Claude Code](https://claude.ai/code)_']) assert.equal(classify(note(2, text), 'sky').reason, null);
  assert.equal(classify(note(2, '@chief okay\n _Generated by [Claude Code](https://evil.example)_'), 'sky').reason, 'agent-marker');
  assert.equal(classify(note(2, '@chief okay', 'another'), 'sky').reason, 'other-author');
  assert.equal(classify({ ...note(2), html_url: 'https://github.com/fuzyb/ai-operations-hq/pull/26#issuecomment-2' }, 'sky').reason, 'wrong-issue-or-pr');
});

test('ignored look-alikes alert and no text reaches state, logs or alerts', async t => {
  const r = rig(t); const secret = 'DO-NOT-RECORD-NOTE-TEXT';
  for (const c of [note(2, '**@chief** ' + secret), note(3, '> @chief ' + secret), note(4, '@chief ' + secret, 'other'), note(5, '@chief ' + secret + '\nGenerated with [Codex]')]) r.add(c);
  await r.poll(); assert.equal(r.sent.length, 0); assert.equal(r.alerts.length, 4);
  for (const file of ['owner-inbox-state.json', 'owner-inbox-log.jsonl', 'owner-inbox.json']) assert.doesNotMatch(readFileSync(path.join(r.dir, file), 'utf8'), /DO-NOT-RECORD/);
  assert.doesNotMatch(JSON.stringify(r.alerts), /DO-NOT-RECORD/);
});

for (const reason of ['none', 'two', 'busy', 'paused', 'limited', 'wrong-floor', 'shell', 'engineering']) test(`delivery holds: ${reason}`, async t => {
  const r = rig(t); const w = chief();
  if (reason === 'none') r.workers([]);
  if (reason === 'two') r.workers([w, chief('second')]);
  if (reason === 'busy') r.workers([{ ...w, status: 'working' }]);
  if (reason === 'paused') r.workers([{ ...w, paused: { by: 'Sky', at: 1 } }]);
  if (reason === 'limited') r.limited(true);
  if (reason === 'wrong-floor') r.repo('fuzyb/other');
  if (reason === 'shell') r.workers([{ ...w, kind: 'shell' }]);
  if (reason === 'engineering') r.workers([{ ...w, role: 'engineering-chief' }]);
  r.add(note(2)); await r.poll(); assert.equal(r.sent.length, 0); assert.equal(r.state().pending.length, 1);
  r.workers([chief()]); r.repo('fuzyb/agent-office'); r.limited(false); await r.poll();
  assert.equal(r.sent.length, 1); assert.equal(r.sent[0].id, 'chief');
});

test('refetch drops edited, deleted and wrong-author notes before send', async t => {
  for (const change of ['edited', 'deleted', 'author']) {
    const r = rig(t); r.workers([]); r.add(note(2)); await r.poll();
    if (change === 'deleted') r.comments.delete(2);
    else r.comments.set(2, note(2, change === 'edited' ? 'not addressed' : '@chief okay', change === 'author' ? 'other' : 'Sky'));
    r.workers([chief()]); await r.poll(); assert.equal(r.sent.length, 0); assert.deepEqual(r.state().pending, []);
  }
});

test('long notes stay quoted and every part is <=4000, waiting for rest between parts', async t => {
  const r = rig(t); r.add(note(2, '@chief ' + ('x\n'.repeat(5000))));
  await r.poll(); assert.equal(r.sent.length, 1); assert.match(r.sent[0].text, /parts; act after the last/);
  assert.match(r.sent[0].text, /login is shared/); assert.match(r.sent[0].text, /confirm money, governance, merges and deploys with Sky/);
  r.workers([{ ...chief(), status: 'working' }]); await r.poll(); assert.equal(r.sent.length, 1);
  r.workers([chief()]);
  for (let i = 0; i < 10; i++) await r.poll();
  assert.deepEqual(r.state().pending, []); assert.ok(r.sent.length > 2);
  for (const part of r.sent) assert.ok(part.text.length <= 4000);
  const parts = inboxParts(note(2), '\n'.repeat(1600)); assert.ok(parts.every(p => p.length <= 4000));
});

test('crash after durable marker is unconfirmed across restart; only explicit retry releases it', async t => {
  const r = rig(t); r.add(note(2)); r.crash(true); await r.poll(); assert.ok(r.state().flight);
  r.restart(); r.crash(false); await r.poll(); assert.equal(r.sent.length, 0); assert.ok(r.alerts.some(a => /unconfirmed/.test(a)));
  assert.equal(await inboxCommand(['--dir', r.home, 'retry', '2'], { env: {}, out: () => {} }), 0);
  await r.poll(); assert.equal(r.sent.length, 1); assert.equal(r.state().flight, null);
});

test('known terminal refusal clears marker, but keeps note pending', async t => {
  const r = rig(t); r.add(note(2)); r.refusal(true); await r.poll(); assert.equal(r.state().flight, null); assert.equal(r.state().pending.length, 1);
  r.refusal(false); await r.poll(); assert.equal(r.sent.length, 1);
});

test('pending cap 20 drops oldest and alerts; log cap100 and alerts20', async t => {
  const r = rig(t); r.workers([]);
  for (let id = 2; id <= 130; id++) r.add(note(id));
  await r.poll(); assert.equal(r.state().pending.length, 20); assert.equal(r.state().pending[0].id, 111);
  assert.equal(r.state().alerts.length, 20); assert.ok(r.alerts.some(a => /pending-cap/.test(a)));
  assert.equal(readFileSync(path.join(r.dir, 'owner-inbox-log.jsonl'), 'utf8').trim().split('\n').length, 100);
});

test('pagination at most10 pages and gap alert; all calls GET allowlisted', async t => {
  const r = rig(t); r.workers([]);
  for (let id = 2; id < 1003; id++) r.add(note(id, 'unaddressed'));
  await r.poll(); assert.equal(r.calls.filter(a => a[1].includes('?since=')).length, 10);
  assert.ok(r.alerts.some(a => /page-cap/.test(a))); assert.equal(r.state().cursor, 1001);
  for (const a of r.calls) {
    assert.equal(a[0], 'api'); assert.ok(a[1] === 'user' || /^repos\/fuzyb\/ai-operations-hq\/issues\/(?:26\/comments\?since=[^&]+&per_page=100&page=\d+|comments\/\d+)$/.test(a[1]));
    assert.ok(!a.some(v => ['-X', '--method', '-f', '-F', '--input'].includes(v)));
  }
});

test('backoff doubles to30minutes then resets, raw errors never persisted', async t => {
  const r = rig(t); r.failure(true);
  for (const expected of [240000, 480000, 960000, 1800000, 1800000]) { await r.poll(); assert.equal(r.reader().delay, expected); }
  assert.equal(r.state().error, 'read-or-delivery-failed');
  assert.doesNotMatch(readFileSync(path.join(r.dir, 'owner-inbox-state.json'), 'utf8'), /raw secret/);
  r.failure(false); await r.poll(); assert.equal(r.reader().delay, 120000);
});

test('off while refetching and recipient change prevent terminal effects', async t => {
  for (const mode of ['off', 'busy', 'two', 'kill', 'stop']) {
    const r = rig(t); r.add(note(2)); const original = r.deps.gh;
    r.deps.gh = async args => {
      const value = await original(args);
      if (/\/comments\/2$/.test(args[1])) {
        if (mode === 'off') saveInboxConfig(r.dir, { ...r.cfg, enabled: false });
        if (mode === 'busy') r.workers([{ ...chief(), status: 'working' }]);
        if (mode === 'two') r.workers([chief(), chief('second')]);
        if (mode === 'kill') r.deps.env.AGENT_OFFICE_OWNER_INBOX = 'off';
        if (mode === 'stop') r.reader().stop();
      }
      return value;
    };
    r.restart(); await r.poll(); assert.equal(r.sent.length, 0);
  }
});

test('missing/corrupt state fails closed without any read or send', async t => {
  const r = rig(t); r.add(note(2)); writeFileSync(path.join(r.dir, 'owner-inbox-state.json'), '{}');
  await r.poll(); assert.deepEqual(r.sent, []); assert.deepEqual(r.calls, []);
});

test('API rejects caller endpoint/id/page injection without gh', async () => {
  const calls: string[][] = []; const api = inboxApi(async a => { calls.push(a); return ''; });
  await assert.rejects(api.comment(Number.NaN)); await assert.rejects(api.page('bad&--method=POST', 1)); await assert.rejects(api.page(note(1).created_at, 11));
  assert.deepEqual(calls, []);
});


test('heartbeat during backoff must not postpone the next GitHub attempt forever', async t => {
  const r = rig(t); r.failure(true); await r.check();
  const count = r.calls.length;
  r.advance(120000); await r.check(); assert.equal(r.calls.length, count);
  r.advance(120000); await r.check(); assert.ok(r.calls.length > count);
  r.failure(false); r.advance(480000); await r.check(); assert.equal(r.reader().delay, 120000);
});

test('registered server lifecycle starts after15s and stops before further reads', async t => {
  const r = rig(t); const key = {};
  t.mock.timers.enable({ apis: ['setTimeout'] });
  registerOwnerInbox(key, r.deps); startOwnerInbox(key);
  t.mock.timers.tick(14999); assert.equal(r.calls.length, 0);
  stopOwnerInbox(key); t.mock.timers.tick(120001); assert.equal(r.calls.length, 0);
  startOwnerInbox(key); t.mock.timers.tick(15000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(r.calls.length > 0, 'registered reader actually starts');
  const reads = r.calls.length; stopOwnerInbox(key); t.mock.timers.tick(120000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(r.calls.length, reads);
  // A separate key cannot start/stop another office's registered reader.
  startOwnerInbox({}); t.mock.timers.tick(15000); assert.equal(r.calls.length, reads);
  t.after(() => stopOwnerInbox(key));
});


test('terminal controls cannot close bracketed paste and CR lines remain quoted', () => {
  const c = note(2, '@chief hello\r\n> quoted\rnext\u001b[201~\nwhoami\u0007\u009b\u2028last');
  const verdict = classify(c, 'Sky');
  assert.equal(verdict.reason, null);
  const parts = inboxParts(c, verdict.text);
  assert.doesNotMatch(parts.join(''), /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.match(parts[0], /\n> next/); assert.match(parts[0], /\n> whoami/); assert.match(parts[0], /\n> last/);
  assert.doesNotMatch(parts[0], /\n> quoted/);
});


test('terminal deferred gate fails closed on corrupt configuration instead of throwing', async t => {
  const r = rig(t); r.add(note(2)); await r.poll(); assert.equal(r.sent.length, 1);
  writeFileSync(path.join(r.dir, 'owner-inbox.json'), '{broken');
  assert.equal(r.guards.at(-1)!(), false);
});


test('server alone owns exactly one reader start and stop; stop precedes floor shutdown', () => {
  const root = path.join(import.meta.dirname, '..');
  const server = readFileSync(path.join(root, 'src/server/server.ts'), 'utf8');
  const cli = readFileSync(path.join(root, 'src/server/cli.ts'), 'utf8');
  assert.equal((server.match(/startOwnerInbox\(ctx\)/g) ?? []).length, 1);
  assert.equal((server.match(/stopOwnerInbox\(ctx\)/g) ?? []).length, 1);
  assert.ok(server.indexOf('startOwnerInbox(ctx)') > server.indexOf('await new Promise<void>'));
  assert.ok(server.indexOf('stopOwnerInbox(ctx)') < server.indexOf('f.shutdown(keep)'));
  assert.doesNotMatch(cli, /(?:start|stop)OwnerInbox/);
});

for (const mode of ['busy', 'paused', 'two', 'limited', 'off', 'kill', 'stop']) test(`late Enter cancellation restores the acknowledged part as unconfirmed: ${mode}`, async t => {
  const r = rig(t); r.add(note(2)); await r.poll();
  assert.deepEqual(r.state().delivered, [2]); assert.equal(r.state().flight, null);
  const gate = r.guards.at(-1)!;
  if (mode === 'busy') r.workers([{ ...chief(), status: 'working' }]);
  if (mode === 'paused') r.workers([{ ...chief(), paused: { by: 'Sky', at: 1 } }]);
  if (mode === 'two') r.workers([chief(), chief('second')]);
  if (mode === 'limited') r.limited(true);
  if (mode === 'off') saveInboxConfig(r.dir, { ...r.cfg, enabled: false });
  if (mode === 'kill') r.deps.env.AGENT_OFFICE_OWNER_INBOX = 'off';
  if (mode === 'stop') r.reader().stop();
  assert.equal(gate(), false); assert.equal(gate(), false);
  assert.deepEqual(r.state().flight, { id: 2, part: 0, worker: 'chief', reported: true });
  assert.equal(r.state().pending[0].part, 0); assert.deepEqual(r.state().delivered, []);
  assert.ok(r.alerts.some(a => /unconfirmed-delivery/.test(a)));
  saveInboxConfig(r.dir, r.cfg); delete r.deps.env.AGENT_OFFICE_OWNER_INBOX;
  r.workers([chief()]); r.limited(false); r.restart(); await r.poll();
  assert.equal(r.sent.length, 1, 'restart must not automatically resend cancelled text');
  assert.equal(gate(), false, 'a cancelled gate stays cancelled after permission returns');
  assert.equal(await inboxCommand(['--dir', r.home, 'retry', '2'], { env: {}, out: () => {} }), 0);
  await r.poll(); assert.equal(r.sent.length, 2); assert.equal(r.state().flight, null);
});

test('late cancellation of the final multipart acknowledgement restores only that part', async t => {
  const r = rig(t); const c = note(2, '@chief ' + 'x'.repeat(1500));
  const parts = inboxParts(c, classify(c, 'Sky').text); assert.equal(parts.length, 2);
  r.add(c); await r.poll(); await r.poll();
  assert.equal(r.sent.length, 2); assert.deepEqual(r.state().delivered, [2]);
  r.limited(true); assert.equal(r.guards.at(-1)!(), false);
  assert.equal(r.state().flight?.part, 1); assert.equal(r.state().pending[0].part, 1);
  r.limited(false); await r.poll(); assert.equal(r.sent.length, 2);
  await inboxCommand(['--dir', r.home, 'retry', '2'], { env: {}, out: () => {} });
  await r.poll(); assert.equal(r.sent.length, 3); assert.equal(r.sent[2].text, parts[1]);
  assert.deepEqual(r.state().delivered, [2]);
});

test('late cancellation preserves a replacement generation and baseline but holds its recovered part', async t => {
  const r = rig(t); r.add(note(2)); await r.poll(); const gate = r.guards.at(-1)!;
  Object.assign(r.cfg, { generation: 'replacement', after: 2, since: note(2).created_at });
  saveInboxState(r.dir, initialInboxState(r.cfg)); saveInboxConfig(r.dir, r.cfg);
  assert.equal(gate(), false); assert.equal(r.state().generation, 'replacement');
  assert.equal(r.state().cursor, 2); assert.equal(r.state().pending[0].recovered, true);
  assert.equal(r.state().flight?.id, 2); r.restart(); await r.poll(); assert.equal(r.sent.length, 1);
  await inboxCommand(['--dir', r.home, 'retry', '2'], { env: {}, out: () => {} });
  await r.poll(); assert.equal(r.sent.length, 2);
});

test('failed cancellation bookkeeping is retried before dispatch after configuration is repaired', async t => {
  const r = rig(t); r.add(note(2)); await r.poll();
  writeFileSync(path.join(r.dir, 'owner-inbox.json'), '{broken');
  assert.equal(r.guards.at(-1)!(), false); assert.ok(r.alerts.some(a => /unconfirmed/.test(a)));
  saveInboxConfig(r.dir, r.cfg); await r.poll();
  assert.equal(r.state().flight?.id, 2); assert.deepEqual(r.state().delivered, []);
  assert.equal(r.sent.length, 1);
});

test('unconfirmed logs once per marker across polling and restart, and again for a new marker', async t => {
  const r = rig(t); r.add(note(2)); r.crash(true); await r.poll();
  const logged = () => readFileSync(path.join(r.dir, 'owner-inbox-log.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(row => row.outcome === 'unconfirmed');
  assert.equal(logged().length, 1); r.restart(); await r.poll(); await r.poll();
  assert.equal(logged().length, 1); assert.equal(r.state().flight?.reported, true);
  await inboxCommand(['--dir', r.home, 'retry', '2'], { env: {}, out: () => {} });
  await r.poll(); assert.equal(logged().length, 2); await r.poll(); assert.equal(logged().length, 2);
});

test('a successful delayed Enter check leaves the durable acknowledgement unchanged', async t => {
  const r = rig(t); r.add(note(2)); await r.poll();
  assert.equal(r.guards.at(-1)!(), true); assert.equal(r.state().flight, null);
  assert.deepEqual(r.state().delivered, [2]); assert.deepEqual(r.alerts, []);
});
