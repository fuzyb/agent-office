// The code stack (I9): the paper sums, what counts as text, counting a repository's main branch with
// read-only git, the daily snapshot in the floor's own data, and how the card and the tablets show it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { countsAsText, fmtToday, isBinaryContent, lineCount, paper } from '../src/shared/codestack.js';
import { countText, mainCommit } from '../src/server/codestack-git.js';
import { CodeStack, dayOf, rollSnapshot, snapshotFile } from '../src/server/codestack.js';
import type { CodeStackState } from '../src/shared/protocol.js';
import { summary, todayPages, totals } from '../src/client/features/codestack/ui.js';
import { MAX_TABLETS, TABLETS_PER_FOOT, tabletsFor } from '../src/client/features/codestack/world.js';

test('the paper: 50 lines a page, 0.004 in a sheet, 5 lb a ream, as Sky worked it out', () => {
  // Tonight's reference: all of it ~495k lines, ~9,900 pages, ~3.3 ft, ~99 lb; Galexii ~343k, ~6,860 pages, ~2.3 ft, ~69 lb.
  const all = paper(495_000);
  assert.equal(all.pages, 9_900);
  assert.equal(all.feet.toFixed(1), '3.3');
  assert.equal(Math.round(all.pounds), 99);
  const galexii = paper(343_000);
  assert.equal(galexii.pages, 6_860);
  assert.equal(galexii.feet.toFixed(1), '2.3');
  assert.equal(Math.round(galexii.pounds), 69);
  assert.equal(paper(1).pages, 1, 'a part page is a page');
  assert.equal(paper(0).pages, 0);
  assert.equal(summary(495_000), '3.3 ft · 99 lb · 9,900 pages');
  assert.equal(fmtToday(120), '+120 pages today');
  assert.equal(fmtToday(0), 'no change today');
});

test('text is counted; lock files and binaries are not', () => {
  for (const p of ['src/a.ts', 'README.md', 'docs/x/y.json', 'Makefile', '.gitignore', 'app/page.tsx', 'icon.css']) assert.ok(countsAsText(p), p);
  for (const p of ['package-lock.json', 'web/yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock', 'go.sum', 'a/b/Gemfile.lock']) assert.ok(!countsAsText(p), `${p} is a lock file`);
  for (const p of ['logo.PNG', 'x.jpg', 'm/island.glb', 'f/font.woff2', 's/sound.mp3', 'v/clip.mp4', 'main.hbc', 'a.zip', 'b.tar.gz', 'doc.pdf', 'icon.svg', 'dist/app.min.js', 'app.js.map']) assert.ok(!countsAsText(p), `${p} isn't text`);
  assert.ok(isBinaryContent(new Uint8Array([1, 2, 0, 3])));
  assert.ok(!isBinaryContent(new TextEncoder().encode('a\nb\n')));
  assert.equal(lineCount(new TextEncoder().encode('a\nb\n')), 2);
  assert.equal(lineCount(new TextEncoder().encode('a\nb')), 2, 'a last line without a newline counts');
  assert.equal(lineCount(new Uint8Array()), 0);
});

/** A throwaway repository with `files` committed on main. */
function repo(files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codestack-'));
  const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'core.autocrlf', 'false');
  // As the office does for every floor (excludeFromGit): its own data folder is never the project's.
  writeFileSync(path.join(dir, '.git', 'info', 'exclude'), '.agent-office/\n');
  commit(dir, files, 'first');
  return dir;
}

function commit(dir: string, files: Record<string, string | Uint8Array>, message: string) {
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), body);
  }
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir });
}

test("a repository's main is counted with read-only git: text only, lock files and binaries left out", async () => {
  const dir = repo({
    'src/a.ts': 'one\ntwo\nthree\n',
    'src/b.ts': 'no newline at the end',
    'README.md': '# hi\n\nthere\n',
    'package-lock.json': '{\n"a": 1\n}\n',
    'logo.png': new Uint8Array([137, 80, 78, 71, 10, 10, 10]),
    'data.bin': new Uint8Array([10, 10, 0, 10]),
    'sneaky.txt': new Uint8Array([104, 105, 0, 10, 10]),
    'empty.txt': '',
  });
  try {
    const main = await mainCommit(dir);
    assert.equal(main.ref, 'main');
    const cache = new Map<string, number | null>();
    const counted = await countText(dir, main.commit, cache);
    // a.ts 3 + b.ts 1 + README 3 + empty 0; the lock file, the PNG, the .bin and the text file with a NUL aren't.
    assert.deepEqual(counted, { lines: 7, files: 4 });
    // The working tree is left as it was: nothing's been written.
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the code stack counts each floor, keeps a snapshot in its own data, and counts again when main moves', async () => {
  const dir = repo({ 'a.ts': 'x\n'.repeat(100) });
  let now = new Date(2026, 11, 1, 9, 0).getTime();
  const sent: CodeStackState[] = [];
  const stack = new CodeStack(() => [{ id: 'f1', name: 'Floor one', dir }], (s) => sent.push(s), () => now);
  try {
    await stack.check();
    let f = stack.state().floors[0];
    assert.equal(f.lines, 100);
    assert.equal(f.todayStart, 100, 'the first count ever starts the day');
    assert.equal(sent.length, 1);
    const snap = JSON.parse(readFileSync(snapshotFile(dir), 'utf8'));
    assert.deepEqual([snap.day, snap.start, snap.last], [dayOf(now), 100, 100]);
    // Nothing moved: a look a minute later counts nothing and sends nothing.
    now += 61_000;
    await stack.check();
    assert.equal(sent.length, 1);
    // A pull request merges: main moves, and the next look counts it.
    commit(dir, { 'b.ts': 'y\n'.repeat(50) }, 'merged');
    now += 61_000;
    await stack.check();
    f = stack.state().floors[0];
    assert.equal(f.lines, 150);
    assert.equal(todayPages(f), 1, 'a page more than at the start of the day');
    assert.equal(sent.length, 2);
    // The next day starts from yesterday's last count.
    now += 24 * 3600_000;
    await stack.check();
    f = stack.state().floors[0];
    assert.equal(f.todayStart, 150);
    assert.equal(todayPages(f), 0);
    // A new office (a restart) picks the day back up from the snapshot.
    const again = new CodeStack(() => [{ id: 'f1', name: 'Floor one', dir }], () => {}, () => now);
    await again.check();
    assert.equal(again.state().floors[0].todayStart, 150);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a floor that isn't a git repository says why, and the others still count", async () => {
  const empty = mkdtempSync(path.join(os.tmpdir(), 'codestack-none-'));
  const dir = repo({ 'a.ts': 'x\n' });
  try {
    const stack = new CodeStack(() => [{ id: 'none', name: 'Nothing', dir: empty }, { id: 'ok', name: 'Fine', dir }], () => {});
    await stack.check();
    const [none, ok] = stack.state().floors;
    assert.ok(none.error);
    assert.equal(ok.lines, 1);
    assert.ok(!existsSync(snapshotFile(empty)), 'nothing written for a floor it could not count');
    assert.deepEqual(totals(stack.state()), { lines: 1, today: 0, counted: 1 });
  } finally {
    rmSync(empty, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the card steps down under the "needs you" banner while it is up, as the toasts do', () => {
  const css = (f: string) => readFileSync(path.join(import.meta.dirname, '../src/client/features', f), 'utf8');
  const offset = (src: string, target: string) => src.match(new RegExp(`#hud:has\\(\\.needs-you:not\\(\\.hidden\\)\\) ${target} \\{ translate: 0 (\\d+)px; \\}`))?.[1];
  const card = offset(css('codestack/ui.css'), '#codestack-card');
  assert.ok(card, 'the card has a rule for the banner');
  // The banner sits where the card does (top: 72px, centred); both go the same way under it.
  assert.equal(card, offset(css('needsyou/ui.css'), '#toasts'));
  assert.match(css('needsyou/ui.css'), /\.needs-you \{ position: absolute; top: 72px; left: 50%;/);
});

test('a snapshot rolls over to a new day from the last count of the day before', () => {
  const first = rollSnapshot(null, '2026-12-01', 1000);
  assert.deepEqual([first.start, first.last], [1000, 1000]);
  const later = rollSnapshot(first, '2026-12-01', 1200);
  assert.deepEqual([later.start, later.last], [1000, 1200]);
  const next = rollSnapshot(later, '2026-12-02', 1250);
  assert.deepEqual([next.day, next.start, next.last, next.history], ['2026-12-02', 1200, 1250, [{ day: '2026-12-01', lines: 1200 }]]);
});

test('the tablets: six to a foot of paper, at least one for anything counted, never taller than the cap', () => {
  assert.equal(tabletsFor(0), 0);
  assert.equal(tabletsFor(0.01), 1);
  assert.equal(tabletsFor(1), TABLETS_PER_FOOT);
  assert.equal(tabletsFor(2.3), 14);
  assert.equal(tabletsFor(1000), MAX_TABLETS);
});
