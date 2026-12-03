import test from 'node:test';
import assert from 'node:assert/strict';
import { publicStatus, publicStatuses } from '../../sites/public-status.js';
import { GALEXII } from '../../sites/recipes/galexii.js';
import { FIXTURE_GALEXII } from '../../sites/fixture.js';

const copy = () => JSON.parse(JSON.stringify(FIXTURE_GALEXII));
export const LEAKS = ['0123abcd'.repeat(4), 'postgresql://user:secret@db.internal.example:5432/db', 'db.internal.example', 'ghp_' + 'A'.repeat(36), 'github_pat_' + 'B'.repeat(30), 'Bearer ' + 'C'.repeat(30), 'F:\\Private\\site', 'F:/Private/site', '/home/owner/private', '/Users/owner/private'];
function strings(v: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof v === 'string') return [path];
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([key, value]) => strings(value, [...path, Array.isArray(v) ? Number(key) : key]));
}
function replace(v: unknown, path: (string | number)[], text: string): void {
  let target = v as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) target = target[key] as typeof target;
  target[path.at(-1)!] = text;
}
test('public projection preserves facts with public labels, never raw free text, settings or records', () => {
  const raw = copy(); raw.repoPath = 'F:/private'; raw.password = 'private'; raw.rollback = { secret: 'private' };
  const out = publicStatus(raw, GALEXII)!;
  assert.equal(out.id, 'galexii'); assert.equal(out.origin.kind, 'live');
  assert.equal(out.health.length, GALEXII.checks.length);
  assert.equal('repoPath' in out, false); assert.equal('password' in out, false); assert.equal('rollback' in out, false);
  assert.ok(out.parts.every((p) => p.version.kind === 'unknown'));
  for (const p of out.parts) if (p.waiting.kind === 'known') assert.ok(p.waiting.commits.every((c) => c.title === 'Commit ' + c.sha));
});
test('every input AND projected text field rejects account ids, database addresses, tokens and local paths', () => {
  const seeds = [copy(), publicStatus(copy(), GALEXII)!];
  let checked = 0;
  for (const seed of seeds) for (const path of strings(seed)) for (const leak of LEAKS) {
    const raw = JSON.parse(JSON.stringify(seed)); replace(raw, path, leak);
    const output = JSON.stringify(publicStatus(raw, GALEXII));
    assert.equal(output.includes(leak), false, path.join('.') + ': ' + leak);
    checked++;
  }
  assert.ok(checked > 1000, 'all text leaves were exercised');
});
test('public response rejects unknown/duplicate sites and malformed timestamps; metadata recipes are checked', () => {
  assert.equal(publicStatuses({}), null);
  assert.equal(publicStatuses([{ ...copy(), id: 'unknown' }]), null);
  assert.equal(publicStatuses([copy(), copy()]), null);
  assert.equal(publicStatus({ ...copy(), readAt: 'not a date' }, GALEXII), null);
  assert.equal(publicStatus(copy(), { ...GALEXII, name: LEAKS[0] }), null);
  assert.deepEqual(publicStatuses([]), []);
  assert.equal(publicStatuses([copy()]), null, 'fixture readings never become live client data');
  assert.ok(publicStatuses([publicStatus(copy(), GALEXII)]));
});
