// Icathos Stage 3 read data, office side (owner decisions E and F, fuzyb/ai-operations-hq#26 7331868919):
// a worker's last reply from ITS OWN transcript only, cleaned of secrets and credential paths; and the
// definition-of-done checklist in its own handoff. Temporary folders only: no real transcript, CLI or network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanSaid, MAX_CHARS, ownTranscript, readLastSaid, TAIL_BYTES } from '../src/server/workers/last-message.js';
import { findHandoff, parseChecklist, readChecklist } from '../src/server/workers/handoff-checklist.js';

const SID = '0b7c2a8e-1111-4222-8333-944455556666';

function tmp(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const claudeLine = (text: string, timestamp: string, extra: Record<string, unknown> = {}) =>
  ({ type: 'assistant', timestamp, message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra });

// ── E: the worker's own transcript only ────────────────────────────────────────

test("ownTranscript (Claude): only <the worker's own config folder>/projects/<project>/<its session>.jsonl", (t) => {
  const home = tmp(t); // the worker's own CLAUDE_CONFIG_DIR
  const dir = path.join(home, 'projects', 'proj-a');
  mkdirSync(dir, { recursive: true });
  const own = path.join(dir, `${SID}.jsonl`);
  writeFileSync(own, '');
  writeFileSync(path.join(dir, 'other.jsonl'), '');
  writeFileSync(path.join(home, `${SID}.jsonl`), '');
  mkdirSync(path.join(dir, 'deeper'), { recursive: true });
  writeFileSync(path.join(dir, 'deeper', `${SID}.jsonl`), '');
  assert.ok(ownTranscript({ provider: 'claude', file: own, sessionId: SID, home }));
  assert.equal(ownTranscript({ provider: 'claude', file: own, sessionId: SID }), undefined, 'no config folder known: nothing read');
  assert.equal(ownTranscript({ provider: 'claude', file: path.join(dir, 'other.jsonl'), sessionId: SID, home }), undefined, 'another session');
  assert.equal(ownTranscript({ provider: 'claude', file: path.join(home, `${SID}.jsonl`), sessionId: SID, home }), undefined, 'not in projects/<project>/');
  assert.equal(ownTranscript({ provider: 'claude', file: path.join(dir, 'deeper', `${SID}.jsonl`), sessionId: SID, home }), undefined, 'one level too deep');
  assert.equal(ownTranscript({ provider: 'claude', file: `projects/proj-a/${SID}.jsonl`, sessionId: SID, home }), undefined, 'relative');
  assert.equal(ownTranscript({ provider: 'claude', file: own, sessionId: '../x', home }), undefined, 'bad session id');
  assert.equal(ownTranscript({ provider: 'claude', file: path.join(dir, 'missing.jsonl'), sessionId: 'missing', home }), undefined);
  // Reviewer C's case: a transcript under ANOTHER config folder (another account's, or anywhere else that has a
  // projects/ folder) is never read, whatever the hook payload names.
  const otherHome = tmp(t);
  const elsewhere = path.join(otherHome, 'projects', 'proj-a');
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(path.join(elsewhere, `${SID}.jsonl`), jsonl([claudeLine('someone else', '2026-12-01T10:00:00.000Z')]));
  assert.equal(ownTranscript({ provider: 'claude', file: path.join(elsewhere, `${SID}.jsonl`), sessionId: SID, home }), undefined);
  assert.equal(readLastSaid({ provider: 'claude', file: path.join(elsewhere, `${SID}.jsonl`), sessionId: SID, home }), null);
});

test('ownTranscript: a link named like the session but pointing elsewhere is refused', (t) => {
  const root = tmp(t);
  const dir = path.join(root, 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  const elsewhere = path.join(root, 'auth.json');
  writeFileSync(elsewhere, '{"token":"x"}');
  const link = path.join(dir, `${SID}.jsonl`);
  try { symlinkSync(elsewhere, link, 'file'); } catch { t.skip('no symlink permission on this machine'); return; }
  assert.equal(ownTranscript({ provider: 'claude', file: link, sessionId: SID, home: root }), undefined);
  assert.equal(readLastSaid({ provider: 'claude', file: link, sessionId: SID, home: root }), null);
});

test('ownTranscript: a Codex rollout only under its own CODEX_HOME sessions folders, named for its session', (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'sessions', '2026', '12', '01');
  mkdirSync(dir, { recursive: true });
  const own = path.join(dir, `rollout-2026-12-01T10-00-00-${SID}.jsonl`);
  writeFileSync(own, '');
  writeFileSync(path.join(home, `rollout-x-${SID}.jsonl`), '');
  assert.ok(ownTranscript({ provider: 'codex', file: own, sessionId: SID, home }));
  assert.equal(ownTranscript({ provider: 'codex', file: own, sessionId: SID }), undefined, 'no home');
  assert.equal(ownTranscript({ provider: 'codex', file: path.join(home, `rollout-x-${SID}.jsonl`), sessionId: SID, home }), undefined, 'not in sessions/');
  assert.equal(ownTranscript({ provider: 'codex', file: own, sessionId: 'another-session', home }), undefined);
  const other = tmp(t);
  assert.equal(ownTranscript({ provider: 'codex', file: own, sessionId: SID, home: other }), undefined, 'another home');
});

test('readLastSaid (Claude): the last assistant text, with its time; tool calls, users and side chains say nothing', (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SID}.jsonl`);
  writeFileSync(file, jsonl([
    claudeLine('First answer', '2026-12-01T10:00:00.000Z'),
    { type: 'user', timestamp: '2026-12-01T10:01:00.000Z', message: { role: 'user', content: 'a question' } },
    claudeLine('Done: the board shows live columns.', '2026-12-01T10:02:00.000Z'),
    { type: 'assistant', timestamp: '2026-12-01T10:03:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
    claudeLine('a subagent talking', '2026-12-01T10:04:00.000Z', { isSidechain: true }),
    'not json at all',
  ]).replace('"not json at all"', 'not json at all'));
  assert.deepEqual(readLastSaid({ provider: 'claude', file, sessionId: SID, home }), { text: 'Done: the board shows live columns.', at: Date.parse('2026-12-01T10:02:00.000Z') });
  writeFileSync(file, jsonl([{ type: 'user', message: { role: 'user', content: 'hi' } }]));
  assert.equal(readLastSaid({ provider: 'claude', file, sessionId: SID, home }), null, 'no reply yet: unknown');
});

test('readLastSaid refuses a hard link (a second name for a file): fails closed while the link exists', (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  const elsewhere = path.join(home, 'someone-elses.jsonl');
  writeFileSync(elsewhere, jsonl([claudeLine('not yours', '2026-12-01T10:00:00.000Z')]));
  const linked = path.join(dir, `${SID}.jsonl`);
  try { linkSync(elsewhere, linked); } catch { t.skip('cannot make a hard link here'); return; }
  assert.equal(readLastSaid({ provider: 'claude', file: linked, sessionId: SID, home }), null);
  rmSync(elsewhere);
  assert.equal(readLastSaid({ provider: 'claude', file: linked, sessionId: SID, home })?.text, 'not yours', 'one name again: an ordinary file');
});

test('readLastSaid (Codex): response items and agent messages', (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'sessions');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-1-${SID}.jsonl`);
  writeFileSync(file, jsonl([
    { timestamp: '2026-12-01T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Review posted.' }] } },
    { timestamp: '2026-12-01T09:01:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'thanks' }] } },
  ]));
  assert.deepEqual(readLastSaid({ provider: 'codex', file, sessionId: SID, home }), { text: 'Review posted.', at: Date.parse('2026-12-01T09:00:00.000Z') });
  writeFileSync(file, jsonl([{ timestamp: '2026-12-01T09:05:00.000Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Fixed both findings.' } }]), { flag: 'a' });
  assert.equal(readLastSaid({ provider: 'codex', file, sessionId: SID, home })?.text, 'Fixed both findings.');
});

test('readLastSaid reads only the tail of a long transcript', (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SID}.jsonl`);
  const filler = jsonl([{ type: 'user', message: { role: 'user', content: 'x'.repeat(1000) } }]).repeat(Math.ceil((TAIL_BYTES * 2) / 1000));
  writeFileSync(file, jsonl([claudeLine('far too old to be read', '2026-12-01T08:00:00.000Z')]) + filler);
  assert.equal(readLastSaid({ provider: 'claude', file, sessionId: SID, home }), null, 'beyond the tail: unknown, not read');
  writeFileSync(file, jsonl([claudeLine('recent', '2026-12-01T11:00:00.000Z')]), { flag: 'a' });
  assert.equal(readLastSaid({ provider: 'claude', file, sessionId: SID, home })?.text, 'recent');
});

test('cleanSaid withholds secrets and credential paths, keeps one line, and is bounded', () => {
  const cases: [string, RegExp][] = [
    ['key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123', /key \[redacted\]$/],
    ['token ghp_abcdefghijklmnopqrstuvwxyz0123456789', /\[redacted\]/],
    ['github_pat_11ABCDEFG0123456789_abcdefghijklmnop', /^\[redacted\]$/],
    ['aws AKIAABCDEFGHIJKLMNOP done', /^aws \[redacted\] done$/],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl', /^jwt \[redacted\]$/],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY----- after', /^\[redacted\] after$/],
    ['password=hunter2 and api_key: "abc def"', /^password=\[redacted\] and api_key: \[redacted\]$/],
    ['Authorization: Bearer abcdefghijklmnop', /\[redacted\]/],
    ['read C:\\Users\\me\\.claude\\.credentials.json first', /^read \[path withheld\] first$/],
    ['see ~/.codex/auth.json', /^see \[path withheld\]$/],
    ['copied .env and /home/me/.ssh/id_ed25519', /^copied \[path withheld\] and \[path withheld\]$/],
  ];
  for (const [raw, want] of cases) {
    const got = cleanSaid(raw);
    assert.match(got, want, `${raw} → ${got}`);
    assert.equal(/hunter2|sk-ant|ghp_|AKIA|BEGIN|auth\.json|credentials\.json|id_ed25519/.test(got), false, got);
  }
  assert.equal(cleanSaid('line one\n\n\tline two\u0007'), 'line one line two');
  const long = cleanSaid('word '.repeat(400));
  assert.equal(long.length, MAX_CHARS);
  assert.ok(long.endsWith('…'));
  assert.equal(cleanSaid('All tests pass; PR is open.'), 'All tests pass; PR is open.', 'ordinary text is untouched');
});

// ── F: the definition-of-done checklist in the worker's own handoff ────────────

const HANDOFF = `# Handoff: board columns

## Ask

- [x] not part of the definition of done

## Definition of done

- [x] Columns from live states
- [X] Cards show the owner unit
- [ ] Click a card to highlight its unit
  - [ ] a nested sub-item counts too
### Notes inside the section
* [ ] \`result.md\` written
- not a checkbox
- [ ]

## Output

- [x] also not counted
`;

test('parseChecklist counts ticked items out of all, only in the "Definition of done" section', () => {
  assert.deepEqual(parseChecklist(HANDOFF), { done: 2, total: 5 });
  assert.deepEqual(parseChecklist('## **Definition of Done**\n- [x] a\n- [x] b\n'), { done: 2, total: 2 });
  assert.equal(parseChecklist('# Handoff\n\n## Ask\n- [ ] something\n'), null, 'no section: unknown');
  assert.equal(parseChecklist('## Definition of done\nEverything works.\n'), null, 'no checkboxes: unknown, never 0 of 0');
});

test('findHandoff: the newest handoff written since the worker was hired; old ones, links and skipped folders are ignored', (t) => {
  const root = tmp(t);
  const hired = Date.parse('2026-12-01T10:00:00.000Z');
  const put = (rel: string, mtime: number, text = HANDOFF) => {
    const f = path.join(root, rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text);
    utimesSync(f, mtime / 1000, mtime / 1000);
    return f;
  };
  put('work/hq/old/t1/handoff.md', hired - 3_600_000); // on main before it was hired
  assert.equal(findHandoff(root, hired), undefined, 'nothing written since hiring: unknown');
  const mine = put('work/hq/obj/t9-board/handoff.md', hired + 60_000);
  put('node_modules/pkg/handoff.md', hired + 120_000);
  put('private/hq/handoff.md', hired + 120_000);
  put('.git/handoff.md', hired + 120_000);
  assert.equal(findHandoff(root, hired), mine);
  const later = put('icathos/docs/backend/stage3-handoff.md', hired + 90_000);
  assert.equal(findHandoff(root, hired), later, 'a <name>-handoff.md counts too; the newest wins');
  put('docs/handoff.md.bak', hired + 200_000);
  put('docs/not-a-handoffs.md', hired + 200_000);
  assert.equal(findHandoff(root, hired), later);
  const deep = put('a/b/c/d/e/f/g/h/handoff.md', hired + 300_000);
  assert.notEqual(findHandoff(root, hired), deep, 'deeper than MAX_DEPTH is not walked');
});

test('findHandoff never follows a linked folder out of the worker\'s folder', (t) => {
  const root = tmp(t);
  const outside = tmp(t);
  writeFileSync(path.join(outside, 'handoff.md'), HANDOFF);
  // A directory junction needs no special permission on Windows; a symlink elsewhere.
  try { symlinkSync(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { t.skip('cannot make a folder link here'); return; }
  assert.equal(findHandoff(root, 0), undefined);
  assert.equal(readChecklist(root, 0), null);
});

test('readChecklist: the counts from the found handoff, or null', (t) => {
  const root = tmp(t);
  const hired = Date.now() - 60_000;
  assert.equal(readChecklist(root, hired), null);
  mkdirSync(path.join(root, 'work'), { recursive: true });
  writeFileSync(path.join(root, 'work', 'handoff.md'), HANDOFF);
  assert.deepEqual(readChecklist(root, hired), { done: 2, total: 5 });
  assert.equal(readChecklist(path.join(root, 'missing'), hired), null);
});
