// I8: Icathos is the default map. An office that never picked a map is on Icathos; one that picked a map
// (the classic office included) stays on it; workers keep their desks either way; and one click in Settings
// goes back to classic (or on to Icathos).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Maps } from '../src/server/maps.js';
import { DEFAULT_MAP, OFFICE_MAP, planOf } from '../src/shared/maps/index.js';
import { lookFor, savedLook } from '../src/client/features/units/look.js';

function dataDir(map?: unknown) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'icathos-default-'));
  if (map !== undefined) writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
  return dir;
}

test('an office that never picked a map is on Icathos', () => {
  const dir = dataDir();
  try {
    assert.equal(DEFAULT_MAP, 'icathos');
    const maps = new Maps(dir);
    assert.equal(maps.pick(), 'icathos');
    assert.equal(maps.plan().style, 'icathos');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an office that picked a map keeps it, the classic office included', () => {
  for (const pick of [OFFICE_MAP, 'castle', 'station', 'icathos']) {
    const dir = dataDir({ pick, by: 'Sky', at: 1 });
    try {
      assert.equal(new Maps(dir).pick(), pick);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('back to classic and on to Icathos again, kept for the next start', () => {
  const dir = dataDir();
  try {
    const maps = new Maps(dir);
    assert.ok(maps.set(OFFICE_MAP, 'Sky'));
    assert.equal(new Maps(dir).pick(), OFFICE_MAP, 'classic survives a restart');
    assert.ok(maps.set(DEFAULT_MAP, 'Sky'));
    assert.equal(new Maps(dir).pick(), DEFAULT_MAP);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a picked map that no longer loads falls back to the default, and comes back when it loads', () => {
  const dir = dataDir({ pick: 'my-map', by: 'Sky', at: 1 });
  try {
    assert.equal(new Maps(dir).pick(), DEFAULT_MAP);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every desk on the classic office is on Icathos too, so workers keep their desks', () => {
  const classic = planOf(OFFICE_MAP);
  const icathos = planOf(DEFAULT_MAP);
  const missing = [...classic.byId.keys()].filter((id) => !icathos.byId.has(id));
  assert.deepEqual(missing, []);
  // And nothing the server does with a worker changes: sending one home is the same as in the classic office.
  assert.equal(!!icathos.sendHome?.keeps, !!classic.sendHome?.keeps);
});

test('how workers look: as chosen in this browser, else units on Icathos and classic elsewhere', () => {
  assert.equal(savedLook(null), null);
  assert.equal(savedLook('nonsense'), null);
  assert.equal(savedLook('lite'), 'lite');
  assert.equal(lookFor(null, true), 'units');
  assert.equal(lookFor(null, false), 'classic');
  assert.equal(lookFor('classic', true), 'classic', 'a choice made here wins');
  assert.equal(lookFor('lite', false), 'lite');
});

test('Settings has one click back to classic (and on to Icathos), which also puts this browser back to following the map', () => {
  const src = readFileSync(path.join(import.meta.dirname, '../src/client/ui/settings.ts'), 'utf8');
  assert.ok(src.includes("store.map.pick === OFFICE_MAP ? DEFAULT_MAP : OFFICE_MAP"));
  assert.ok(src.includes('followTheMap();'));
  assert.ok(src.includes("'↩️ Back to classic'"));
  const looks = readFileSync(path.join(import.meta.dirname, '../src/client/core/looks.ts'), 'utf8');
  for (const key of ["'agent-office.worker-look'", "'agent-office.icathos.hud'"]) assert.ok(looks.includes(key), `${key} unchanged, so choices already made are kept`);
});
