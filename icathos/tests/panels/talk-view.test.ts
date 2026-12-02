// Stage 3 talk, read side: the team channel and the owner's threads from the track stream
// (fuzyb/agent-office#40), and the temporary mirror of its types (minimal, read-only, marked, logic-free).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deepFreeze } from '../../panels/freeze.js';
import { FIXTURE_SNAPSHOT } from '../../panels/fixture-snapshot.js';
import { channelView, threadOf, threadView, type LineView } from '../../panels/talk-view.js';
import { TRACK_FIXTURE } from '../../panels/track-fixture.js';
import type { TrackMessage, TrackSnapshot } from '../../panels/track-shim.js';

const TZ = 'America/New_York';
const T: TrackSnapshot = deepFreeze(structuredClone(TRACK_FIXTURE));
const S = FIXTURE_SNAPSHOT;
const withTrack = (p: Partial<TrackSnapshot>): TrackSnapshot => deepFreeze({ ...structuredClone(T), ...structuredClone(p) });
const said = (l: LineView) => `${l.time} ${l.from.name}${l.from.provider ? `(${l.from.provider})` : ''} → ${l.to.name}: ${l.text}${l.attachments ? ` · ${l.attachments}` : ''}`;

test('the team channel: worker-to-worker messages, who to whom, when, oldest first', () => {
  const v = channelView(T, S, TZ);
  assert.equal(v.kind, 'lines');
  if (v.kind !== 'lines') return;
  assert.deepEqual(v.lines.map(said), [
    '11:50 AM Builder 2(claude) → Designer: Is the unit art final, or should I wait?',
    '11:52 AM Designer(claude) → Builder 2: Final for this stage; it is in review now. · 1 attachment',
    '12:10 PM Reviewer H(codex) → Builder 2: Two findings on the scene PR: a missing null check, and a test name.',
  ]);
  assert.equal(v.lines[0].when, 'Dec 1, 2026, 11:50 AM');
});

test('no track stream, or its team feed off, is "not in the feed yet", never "no messages"', () => {
  assert.deepEqual(channelView(null, S, TZ), { kind: 'not-in-feed', text: 'Worker-to-worker messages are not in the feed yet.' });
  assert.deepEqual(channelView(withTrack({ feeds: { chat: true, team: false } }), S, TZ).kind, 'not-in-feed');
  assert.deepEqual(channelView(withTrack({ messages: T.messages.filter((m) => m.channel === 'chat') }), S, TZ), { kind: 'empty', text: 'No worker-to-worker messages yet.' });
});

test("the owner's thread with the Chief: both directions, oldest first; team messages are not in it", () => {
  const v = threadView(T, { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ);
  assert.equal(v.kind, 'lines');
  if (v.kind !== 'lines') return;
  assert.deepEqual(v.lines.map((l) => `${l.time} ${l.from.name}: ${l.text}`), [
    '11:40 AM You: Morning. What shipped overnight?',
    '11:42 AM Claude Chief: Two PRs merged overnight: units walking, and the board columns. The package approval waits on you.',
  ]);
});

test('a thread with no messages says so with the name; no chat feed is "not in the feed yet"', () => {
  assert.deepEqual(threadView(T, { kind: 'worker', workerId: 'fx-builder' }, 'Builder 2', S, TZ), { kind: 'empty', text: 'No messages with Builder 2 yet.' });
  assert.deepEqual(threadView(T, { kind: 'district', districtId: 'icathos' }, 'Icathos district', S, TZ), { kind: 'empty', text: 'No messages with Icathos district yet.' });
  assert.deepEqual(threadView(null, { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ), { kind: 'not-in-feed', text: 'Your conversations are not in the feed yet.' });
  assert.deepEqual(threadView(withTrack({ feeds: { chat: false, team: true } }), { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ).kind, 'not-in-feed');
  assert.deepEqual(threadView(T, null, null, S, TZ), { kind: 'empty', text: 'Choose who to talk to.' });
});

test("a district thread, an unidentified sender keeps its own label, and a unit not in the snapshot has no colour", () => {
  const msgs: TrackMessage[] = [
    { id: 'x1', at: '2026-12-01T17:00:00.000Z', channel: 'chat', from: { kind: 'owner' }, to: { kind: 'district', districtId: 'icathos' }, text: 'Stand-up at 2.', media: [] },
    { id: 'x2', at: '2026-12-01T17:01:00.000Z', channel: 'chat', from: { kind: 'district', districtId: 'icathos' }, to: { kind: 'owner' }, text: 'Noted.', media: [] },
    { id: 'x3', at: '2026-12-01T17:02:00.000Z', channel: 'team', from: { kind: 'unknown', label: 'a hook with no worker id' }, to: { kind: 'worker', workerId: 'gone', name: 'Old Builder' }, text: 'ping', media: ['a', 'b'] },
    { id: 'x4', at: 'not a time', channel: 'chat', from: { kind: 'owner' }, to: { kind: 'district', districtId: 'galexii' }, text: 'Other district', media: [] },
  ];
  const t = withTrack({ messages: msgs });
  assert.deepEqual(threadOf(t, { kind: 'district', districtId: 'icathos' }).map((m) => m.id), ['x1', 'x2']);
  const c = channelView(t, S, TZ);
  assert.ok(c.kind === 'lines');
  if (c.kind !== 'lines') return;
  assert.deepEqual(c.lines.map(said), ['12:02 PM a hook with no worker id → Old Builder: ping · 2 attachments']);
  const g = threadView(t, { kind: 'district', districtId: 'galexii' }, 'Galexii district', S, TZ);
  assert.ok(g.kind === 'lines' && g.lines[0].time === 'time unknown' && g.lines[0].to.name === 'Galexii district');
});

test('the views never write to the track snapshot', () => {
  const before = JSON.stringify(T);
  channelView(T, S, TZ);
  threadView(T, { kind: 'worker', workerId: 'fx-chief' }, 'Claude Chief', S, TZ);
  assert.equal(JSON.stringify(T), before);
});

// ── The temporary mirror of fuzyb/agent-office#40 ────────────────────────────

const panels = path.resolve(import.meta.dirname, '../../panels');
const shim = readFileSync(path.join(panels, 'track-shim.ts'), 'utf8').replace(/\r\n/g, '\n');
const code = shim.replace(/\/\/.*$/gm, '');

test('the track mirror is marked TEMPORARY, names fuzyb/agent-office#40 and its head, and holds no logic or values', () => {
  assert.equal(shim.split('\n')[0], '// TEMPORARY read-only mirror of icathos/api/track.ts (fuzyb/agent-office#40) at c9478ef; deleted when it merges.');
  assert.match(shim, /c9478ef1f9832ca2bd247cd4e038d997cbd60cb4/);
  assert.doesNotMatch(code, /\bfunction\b|=>|\bclass\b|\b(const|let|var|enum)\s/);
  const fields = [...code.matchAll(/\b(readonly\s+)?(\w+)\??:\s/g)];
  assert.ok(fields.length >= 15, 'found the fields');
  assert.deepEqual(fields.filter((m) => !m[1]).map((m) => m[2]), [], 'every field is readonly');
});

test('the track mirror is minimal: every field it declares is read by the panels', () => {
  const declared = [...new Set([...code.matchAll(/readonly (\w+)\??:/g)].map((m) => m[1]))];
  const others = readdirSync(panels)
    .filter((f) => f.endsWith('.ts') && !['track-shim.ts', 'track-fixture.ts'].includes(f))
    .map((f) => readFileSync(path.join(panels, f), 'utf8'))
    .join('\n');
  // `kind` is read as the union's discriminant (p.kind / t.origin.kind).
  assert.deepEqual(declared.filter((f) => !new RegExp(`\\.${f}\\b|\\b${f}:`).test(others)), []);
});

test('only the preview and the tests read the temporary fixture', () => {
  const users = readdirSync(panels, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && f !== 'track-fixture.ts')
    .filter((f) => /track-fixture\.js/.test(readFileSync(path.join(panels, f), 'utf8')));
  assert.deepEqual(users.map((f) => f.replace(/\\/g, '/')), ['preview/main.ts']);
});
