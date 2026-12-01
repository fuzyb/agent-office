// The Task board: every card is a task from the feed; unknowns are said plainly; the agreed labels;
// never live during a gap; the board's temporary shim is minimal, read-only, marked and logic-free;
// and the board imports nothing outside icathos/board/ but Vite and Node.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { BoardSnapshot, Task } from '../../board/contract.js';
import { BOARD_FIXTURE } from '../../board/fixture.js';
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

const S: BoardSnapshot = deepFreeze(structuredClone(BOARD_FIXTURE));
const snap = (p: Partial<BoardSnapshot>): BoardSnapshot => deepFreeze({ ...structuredClone(BOARD_FIXTURE), ...p });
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
  const before = JSON.stringify(BOARD_FIXTURE);
  assert.doesNotThrow(() => {
    for (const tab of ['icathos', 'galexii', ALL]) boardView(S, tab);
  });
  assert.equal(JSON.stringify(S), before);
});

test('never live during a gap: exactly "live", a snapshot, and no going backwards within an epoch', () => {
  const g = createSyncGuard();
  const at = (epoch: string, seq: number): BoardSnapshot => ({ ...S, epoch, seq });
  assert.equal(g.shown(null, 'live'), 'connecting');
  assert.equal(g.shown(at('e1', 3), 'resyncing'), 'resyncing');
  assert.equal(g.shown(at('e1', 3), 'gap'), 'resyncing');
  assert.equal(g.shown(at('e1', 5), 'live'), 'live');
  assert.equal(g.shown(at('e1', 4), 'live'), 'resyncing', 'a late reply');
  assert.equal(g.shown(at('e1', 6), 'live'), 'live');
  assert.equal(g.shown(at('e2', 1), 'live'), 'live', 'a new epoch restarts the sequence');
});

// ── The board's temporary shim and its boundary ──────────────────────────────

const board = path.resolve(import.meta.dirname, '../../board');
const icathos = path.resolve(board, '..');
const shim = readFileSync(path.join(board, 'contract.ts'), 'utf8').replace(/\r\n/g, '\n');
const code = shim.replace(/\/\/.*$/gm, '');

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) return e === 'node_modules' || e === 'dist' ? [] : sources(p);
    return /\.(ts|html|css)$/.test(e) ? [p] : [];
  });
}

test('the board shim is a marked, read-only, logic-free mirror of #21 at 69b7fa2', () => {
  assert.equal(shim.split('\n')[0], '// TEMPORARY read-only mirror of icathos/api (#21) at 69b7fa2; deleted when #21 merges.');
  assert.match(shim, /69b7fa297977616f89eee5c889dcc723858b7728/);
  assert.doesNotMatch(code, /\bfunction\b|=>|\bclass\b|\b(const|let|var)\s/);
  const members = code.split('\n').filter((l) => /^\s+\w+\??:/.test(l) || /^\s+readonly\s/.test(l));
  assert.ok(members.length > 15);
  assert.deepEqual(members.filter((l) => !/^\s+readonly\s/.test(l)), []);
  for (const m of code.matchAll(/\{([^{}]*)\}/g)) {
    for (const f of m[1].split(';').map((s) => s.trim()).filter((s) => /^\w+\??:/.test(s))) assert.fail(`inline field not readonly: ${f}`);
  }
});

test('the board shim is minimal: every field it declares is read by the board', () => {
  const fields = [...new Set([...code.matchAll(/^\s+readonly (\w+)\??:/gm), ...code.matchAll(/readonly (\w+):/g)].map((m) => m[1]))];
  const others = readdirSync(board).filter((f) => f.endsWith('.ts') && f !== 'contract.ts' && f !== 'fixture.ts').map((f) => readFileSync(path.join(board, f), 'utf8')).join('\n');
  assert.deepEqual(fields.filter((f) => !new RegExp(`\\.${f}\\b|\\b${f}:`).test(others)), []);
});

test('the board imports nothing outside icathos/board/ (not even the panels) but Vite and Node; no innerHTML', () => {
  const files = sources(board);
  assert.ok(files.length >= 10);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|<script[^>]*\ssrc=["']([^"']+)["']/g)) {
      const s = m[1] ?? m[2] ?? m[3];
      if (s.startsWith('.')) {
        if (!path.resolve(path.dirname(f), s).startsWith(board + path.sep)) bad.push(`${path.relative(icathos, f)} -> ${s}`);
      } else if (!/^(vite|node:.*)$/.test(s)) bad.push(`${path.relative(icathos, f)} -> ${s}`);
    }
    if (f.endsWith('.ts') && /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/.test(src)) bad.push(`${path.relative(icathos, f)} uses innerHTML`);
  }
  assert.deepEqual(bad, []);
});
