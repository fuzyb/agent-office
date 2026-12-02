// The recording script's hour sweep argument (record.ts → hours-arg.ts). It once matched only a literal "d"
// (its backslashes were lost), so "6-30" was ignored and the "whole day" recording showed a plain day.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseHours } from './hours-arg.js';

test('a sweep "from-to" in hours is read, whole or fractional', () => {
  assert.deepEqual(parseHours('6-30'), [6, 30]);
  assert.deepEqual(parseHours('12-36'), [12, 36]);
  assert.deepEqual(parseHours('5.5-29.5'), [5.5, 29.5]);
  assert.deepEqual(parseHours('0-24'), [0, 24]);
});

test('no argument means no sweep; anything malformed is refused, never silently a plain day', () => {
  assert.equal(parseHours(undefined), undefined);
  assert.equal(parseHours(''), undefined);
  for (const bad of ['d-d', 'dd-dd', '6', '6-', '-30', '6–30', '6:00-30:00', 'a-b', '6-30x', ' 6-30', '30-6', '6-6', '0-49']) {
    assert.throws(() => parseHours(bad), /hours must/, bad);
  }
});

test('record.ts reads its sweep through parseHours, with no pattern of its own left behind', () => {
  const src = readFileSync(resolve(import.meta.dirname, 'record.ts'), 'utf8');
  assert.match(src, /parseHours\(process\.argv\[6\]\)/);
  assert.doesNotMatch(src, /\.exec\(process\.argv/);
});
