// The Task board: every card is a task from the feed; unknowns are said plainly; the agreed labels;
// never live during a gap; the board's temporary shim is gone, so it reads the contract's own types and
// the backend's own fixture; and from outside icathos/board/ it imports only those, Vite and Node.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { ReadonlySnapshot } from '../../api/events.js';
import { createFixtureBackend } from '../../server/fixtures.js';
import { CHECKS, COLUMNS, DISTRICT_BAR_LABEL, MOVE_UNAVAILABLE, NOT_IN_FEED } from '../../board/labels.js';
import { createSyncGuard } from '../../board/sync.js';
import { ALL, boardTabs, boardView } from '../../board/view.js';

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}

type Task = ReadonlySnapshot['tasks'][number];
// The backend's own fixture snapshot, the one the preview shows (already detached and deep-frozen).
const S: ReadonlySnapshot = createFixtureBackend().snapshot();
const snap = (p: Partial<ReadonlySnapshot>): ReadonlySnapshot => deepFreeze({ ...structuredClone(S), ...structuredClone(p) }) as ReadonlySnapshot;
const task = (id: string): Task => S.tasks.find((t) => t.id === id) as Task;

test('the five columns, in the mockup\'s order', () => {
  assert.deepEqual(COLUMNS.map((c) => c.name), ['To do', 'In progress', 'In review', 'Ready to merge', 'Done']);
});

test('district tabs from the tasks: Icathos (5), Galexii (1), then All; never "paused"', () => {
  assert.deepEqual(boardTabs(S).map((t) => [t.id, t.name, t.count]), [['icathos', 'Icathos', 5], ['galexii', 'Galexii', 1], [ALL, 'All', 6]]);
  assert.doesNotMatch(JSON.stringify(boardTabs(S)), /paus/i);
});

test('the Icathos board from the fixture: every task in its column, with owner, steps, PR and checks', () => {
  const v = boardView(S, null);
  assert.equal(v.selected, 'icathos');
  assert.deepEqual(v.progress, { value: '0 / 5', label: 'tasks done / total', pct: 0 });
  assert.deepEqual(v.columns.map((c) => [c.name, c.cards.map((k) => k.id)]), [
    ['To do', []],
    ['In progress', ['fx-t1', 'fx-t2', 'fx-t3']],
    ['In review', ['fx-t4', 'fx-t5']],
    ['Ready to merge', []],
    ['Done', []],
  ]);
  const builder = v.columns[1].cards.find((c) => c.id === 'fx-t2')!;
  assert.deepEqual(builder, {
    id: 'fx-t2',
    title: 'World scene: citadel tiles and ruins',
    owner: { id: 'fx-builder', name: 'Builder 2', provider: 'claude' },
    ownerText: 'Builder 2',
    steps: '3 of 5 steps done · Lighting',
    pct: 60,
    pr: 'No PR yet',
    checks: { text: 'Checks running', tone: 'running' },
    blocker: null,
  });
  const review = v.columns[2].cards.find((c) => c.id === 'fx-t4')!;
  assert.deepEqual([review.pr, review.checks.text, review.owner?.provider], ['PR #1 · example/fixture', 'Checks passed', 'codex']);
  const pkg = v.columns[1].cards.find((c) => c.id === 'fx-t3')!;
  assert.equal(pkg.blocker, 'Needs your OK on a package');
});

test('the Galexii tab and the All tab', () => {
  const g = boardView(S, 'galexii');
  assert.deepEqual(g.columns[0].cards.map((c) => [c.id, c.ownerText, c.steps, c.pct, c.pr, c.checks.text]), [['fx-t6', 'No owner', 'No progress reported', null, 'No PR yet', 'Checks unknown']]);
  assert.deepEqual(g.progress, { value: '0 / 1', label: 'tasks done / total', pct: 0 });
  const all = boardView(S, ALL);
  assert.equal(all.scopeName, 'All districts');
  assert.equal(all.columns.reduce((n, c) => n + c.cards.length, 0), 6);
  assert.equal(boardView(S, 'nowhere').selected, 'icathos', 'an unknown tab falls back to the first');
});

test('unknowns are said plainly, never as 0% or "passed"', () => {
  const t = task('fx-t2');
  const odd = snap({
    tasks: [
      { ...t, id: 'x-dangling', ownerWorkerId: 'gone' },
      { ...t, id: 'x-zero', progress: { done: 0, planned: 0, label: null } },
      { ...t, id: 'x-fail', checks: 'failing' },
      { ...t, id: 'x-none', checks: 'none' },
    ],
  });
  const cards = boardView(odd, null).columns[1].cards;
  const byId = (id: string) => cards.find((c) => c.id === id)!;
  assert.deepEqual([byId('x-dangling').ownerText, byId('x-dangling').owner], ['Owner not in the snapshot', null]);
  assert.deepEqual([byId('x-zero').steps, byId('x-zero').pct], ['No progress reported', null]);
  assert.deepEqual(byId('x-fail').checks, { text: 'Checks failed', tone: 'bad' });
  assert.deepEqual(byId('x-none').checks, { text: 'No checks', tone: 'quiet' });
  assert.equal(CHECKS.unknown.text, 'Checks unknown');
});

test('task completion: "tasks done / total", never milestone; no tasks is "no tasks yet"', () => {
  const t = task('fx-t5');
  const v = boardView(snap({ tasks: [...S.tasks.filter((x) => x.id !== 'fx-t5'), { ...t, column: 'done' }] }), 'icathos');
  assert.deepEqual(v.progress, { value: '1 / 5', label: DISTRICT_BAR_LABEL, pct: 20 });
  assert.deepEqual(boardView(snap({ tasks: [] }), null).progress, { value: 'no tasks yet', label: 'tasks done / total', pct: null });
  assert.doesNotMatch(JSON.stringify(v), /milestone/i);
  assert.match(MOVE_UNAVAILABLE, new RegExp(NOT_IN_FEED));
});

test('the board never writes to a snapshot', () => {
  assert.ok(Object.isFrozen(S) && Object.isFrozen(S.tasks[0]), 'the fixture snapshot is deep-frozen, so a write would throw');
  const before = JSON.stringify(S);
  assert.doesNotThrow(() => {
    for (const tab of ['icathos', 'galexii', ALL]) boardView(S, tab);
  });
  assert.equal(JSON.stringify(S), before);
});

test('never live during a gap: exactly "live", a snapshot, and no going backwards within an epoch', () => {
  const g = createSyncGuard();
  const at = (epoch: string, seq: number): ReadonlySnapshot => ({ ...S, epoch, seq });
  assert.equal(g.shown(null, 'live'), 'connecting');
  assert.equal(g.shown(at('e1', 3), 'resyncing'), 'resyncing');
  assert.equal(g.shown(at('e1', 3), 'gap'), 'resyncing');
  assert.equal(g.shown(at('e1', 5), 'live'), 'live');
  assert.equal(g.shown(at('e1', 4), 'live'), 'resyncing', 'a late reply');
  assert.equal(g.shown(at('e1', 6), 'live'), 'live');
  assert.equal(g.shown(at('e2', 1), 'live'), 'live', 'a new epoch restarts the sequence');
});

// ── No shim: the contract's own types, and the board's boundary ──────────────

const board = path.resolve(import.meta.dirname, '../../board');
const icathos = path.resolve(board, '..');
const api = path.join(icathos, 'api');
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const rel = (f: string) => path.relative(icathos, f).split(path.sep).join('/');

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) return e === 'node_modules' || e === 'dist' ? [] : sources(p);
    return /\.(ts|html|css)$/.test(e) ? [p] : [];
  });
}

const IMPORT = /\b(?:import|export)\s+(type\s+)?(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|<script[^>]*\ssrc=["']([^"']+)["']/g;

test('the temporary shim and the copied fixture are gone', () => {
  assert.ok(!existsSync(path.join(board, 'contract.ts')), 'board/contract.ts is deleted');
  assert.ok(!existsSync(path.join(board, 'fixture.ts')), 'board/fixture.ts is deleted');
  assert.deepEqual(sources(board).filter((f) => /contract\.js|fixture\.js/.test(read(f))).map(rel), []);
});

test('no board type redeclares a name the API exports', () => {
  const apiNames = new Set(sources(api).flatMap((f) => [...read(f).matchAll(/^export (?:type|interface|class) (\w+)/gm)].map((m) => m[1])));
  assert.ok(apiNames.has('Snapshot') && apiNames.has('Task') && apiNames.has('SyncStatus'), 'found the API names');
  const code = (f: string) => read(f).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const clashes = sources(board).filter((f) => f.endsWith('.ts')).flatMap((f) => [...code(f).matchAll(/^\s*(?:export\s+)?(?:type|interface) (\w+)\b/gm)].filter((m) => apiNames.has(m[1])).map((m) => `${rel(f)}: ${m[1]}`));
  assert.deepEqual(clashes, []);
});

test('outside icathos/board/ the board imports only the API (types only), Vite and Node; the preview also the backend fixture; no innerHTML', () => {
  const files = sources(board);
  assert.ok(files.length >= 10);
  const bad: string[] = [];
  for (const f of files) {
    const src = read(f);
    const preview = rel(f).startsWith('board/preview/');
    for (const m of src.matchAll(IMPORT)) {
      const typeOnly = Boolean(m[1]);
      const s = m[2] ?? m[3] ?? m[4];
      if (!s.startsWith('.')) {
        if (!/^(vite|node:.*)$/.test(s)) bad.push(`${rel(f)} -> ${s}`);
        continue;
      }
      const target = path.resolve(path.dirname(f), s);
      if (target.startsWith(board + path.sep)) continue;
      if (target.startsWith(api + path.sep) && typeOnly) continue;
      if (preview && rel(target) === 'server/fixtures.js') continue;
      bad.push(`${rel(f)} -> ${s}${target.startsWith(api + path.sep) ? ' (values from the API)' : ''}`);
    }
    if (f.endsWith('.ts') && /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/.test(src)) bad.push(`${rel(f)} uses innerHTML`);
  }
  assert.deepEqual(bad, []);
});

test('the boundary check itself catches a value import from the API and a panels import', () => {
  const seen = [...`import { applyEvent } from '../api/events.js';\nimport type { Task } from '../api/model.js';\nimport { h } from '../panels/dom.js';`.matchAll(IMPORT)].map((m) => [Boolean(m[1]), m[2]]);
  assert.deepEqual(seen, [[false, '../api/events.js'], [true, '../api/model.js'], [false, '../panels/dom.js']]);
});
