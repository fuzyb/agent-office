// L6: the restart request (restart.ts). Its format is strict; it is written atomically and removed only by its own id;
// and the launcher acts on it only when the record and the cache say it is exactly main's tip, just built and tested.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Current, UpdateRecord } from '../../launcher/release.js';
import {
  BUILT_STEP, judgeRestartRequest, parseRestartRequest, readRestartRequest, removeRestartRequest, REQUEST_MAX_AGE_MS, RESTART_REQUEST_FILE,
  restartRequestFile, writeRestartRequest, type RequestFacts, type RestartRequest,
} from '../../launcher/restart.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const ID = '0123456789abcdef0123456789abcdef';
const req = (o: Partial<RestartRequest> = {}): RestartRequest => ({ sha: NEW, at: new Date(NOW - 1000).toISOString(), by: 'Owner', id: ID, ...o });

const home = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-restart-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('the format: exactly sha, at, by and id, each in its shape', () => {
  assert.deepEqual(parseRestartRequest(JSON.stringify(req())), req());
  for (const bad of [
    '', '{', '[]', 'null', JSON.stringify({ ...req(), extra: 1 }), JSON.stringify({ sha: NEW, at: req().at, by: 'O' }),
    JSON.stringify(req({ sha: 'main' })), JSON.stringify(req({ sha: NEW.toUpperCase() })), JSON.stringify(req({ at: 'yesterday' })),
    JSON.stringify(req({ by: '' })), JSON.stringify(req({ by: 'x'.repeat(61) })), JSON.stringify(req({ by: 'a\nb' })), JSON.stringify(req({ id: 'short' })),
    `${JSON.stringify(req()).slice(0, -1)},"pad":"${'x'.repeat(3000)}"}`,
  ]) assert.equal(parseRestartRequest(bad), null, bad.slice(0, 60));
});

test('written atomically, read back, and removed only by its own id', (t) => {
  const dir = home(t);
  const w = writeRestartRequest(dir, { sha: NEW, by: 'Owner' }, () => NOW);
  assert.deepEqual(readRestartRequest(dir), w);
  assert.match(w.id, /^[0-9a-f]{32}$/);
  assert.equal(w.at, new Date(NOW).toISOString());
  assert.deepEqual(readdirSync(dir), [RESTART_REQUEST_FILE], 'no temp file left behind');
  removeRestartRequest(dir, ID);
  assert.ok(existsSync(restartRequestFile(dir)), 'another id leaves it');
  removeRestartRequest(dir, w.id);
  assert.equal(existsSync(restartRequestFile(dir)), false);
  assert.throws(() => writeRestartRequest(dir, { sha: 'main', by: 'Owner' }));
  const second = writeRestartRequest(dir, { sha: NEW, by: 'line\nbreak' }, () => NOW);
  assert.equal(second.by, 'linebreak', 'control characters never reach the file');
});

test('a request file that is not a small regular file is not read', (t) => {
  const dir = home(t);
  mkdirSync(restartRequestFile(dir));
  assert.equal(readRestartRequest(dir), null);
  const other = home(t);
  writeFileSync(restartRequestFile(other), 'x'.repeat(5000));
  assert.equal(readRestartRequest(other), null);
});

// ── The launcher's judgement ─────────────────────────────────────────────────────

const current: Current = { sha: OLD, previous: null, at: new Date(NOW - 86_400_000).toISOString() };
const built: UpdateRecord = { at: new Date(NOW - 60_000).toISOString(), who: 'icathos-update', from: OLD, to: NEW, step: BUILT_STEP, result: 'ok' };
const facts = (o: Partial<RequestFacts> = {}): RequestFacts => ({ now: NOW, current, records: [built], tip: NEW, rolledBack: new Set(), releaseExists: () => true, ...o });

test("judged ok: a fresh request for main's tip, staged, built and tested after the running release was switched to", () => {
  assert.deepEqual(judgeRestartRequest(req(), facts()), { ok: true });
});

const refusals: [string, RestartRequest, RequestFacts, RegExp][] = [
  ['dated in the future', req({ at: new Date(NOW + 5 * 60_000).toISOString() }), facts(), /future/],
  ['too old', req({ at: new Date(NOW - REQUEST_MAX_AGE_MS - 1).toISOString() }), facts(), /too old/],
  ['already running', req({ sha: OLD }), facts({ tip: OLD }), /already running/],
  ["main's tip unreadable", req(), facts({ tip: null }), /couldn't be read/],
  ["not main's tip", req(), facts({ tip: 'c'.repeat(40) }), /isn't main's latest commit/],
  ['rolled back before', req(), facts({ rolledBack: new Set([NEW]) }), /rolled back before/],
  ['not staged', req(), facts({ releaseExists: () => false }), /isn't staged/],
  ['no passed build', req(), facts({ records: [] }), /build and self-test haven't passed/],
  ['a failed build only', req(), facts({ records: [{ ...built, result: 'failed' }] }), /haven't passed/],
  ["another version's build", req(), facts({ records: [{ ...built, to: 'c'.repeat(40) }] }), /haven't passed/],
  ['a build from before the running release was switched to', req(), facts({ records: [{ ...built, at: new Date(NOW - 2 * 86_400_000).toISOString() }] }), /haven't passed/],
];
for (const [name, r, f, why] of refusals) {
  test(`judged no: ${name}`, () => {
    const v = judgeRestartRequest(r, f);
    assert.equal(v.ok, false);
    if (!v.ok) {
      assert.match(v.reason, why);
      assert.doesNotMatch(v.reason, /[A-Za-z]:\\|\/Users\//, 'no path in a reason');
    }
  });
}

test('the file names no path and holds no secret: only the four fields', (t) => {
  const dir = home(t);
  writeRestartRequest(dir, { sha: NEW, by: 'Owner' }, () => NOW);
  const text = readFileSync(restartRequestFile(dir), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['at', 'by', 'id', 'sha']);
  assert.doesNotMatch(text, /[A-Za-z]:\\\\|\/Users\/|proof|token|password/i);
});
