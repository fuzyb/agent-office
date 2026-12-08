// The default build and self-test steps stay in step with the package scripts they stand for, and are shell-free.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { defaultSteps } from '../../launcher/release.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const scripts = (rel: string) => (JSON.parse(readFileSync(path.join(repo, rel), 'utf8')) as { scripts: Record<string, string> }).scripts;

/** Expand `npm run x` references and split on `&&`: the commands a script really runs. */
function commands(all: Record<string, string>, name: string): string[] {
  return all[name]!.split('&&').flatMap((part) => {
    const cmd = part.trim();
    const ref = /^npm run (\S+)$/.exec(cmd);
    return ref ? commands(all, ref[1]!) : [cmd];
  });
}

/** A step as the command line it stands for: `node .../vite.js build` → `vite build`, `node --import tsx …` → `node …`. */
function asScript(args: readonly string[]): string {
  const [first, ...rest] = args;
  if (first?.endsWith('vite/bin/vite.js')) return ['vite', ...rest].join(' ');
  if (first?.endsWith('typescript/bin/tsc')) return ['tsc', ...rest].join(' ');
  return ['node', ...args].join(' ');
}

test('the steps are the root build and the icathos build, typecheck and test, in that order', () => {
  const root = scripts('package.json');
  const ic = scripts('icathos/package.json');
  const expected = [
    ...commands(root, 'build').map((c) => ['.', c]),
    ...commands(ic, 'build').map((c) => ['icathos', c]),
    ...commands(ic, 'typecheck').map((c) => ['icathos', c]),
    ...commands(ic, 'test').map((c) => ['icathos', c]),
  ];
  const steps = defaultSteps('C:\\node\\node.exe');
  assert.deepEqual(
    steps.map((s) => [s.cwd, asScript(s.args)]),
    expected,
  );
});

test("a release builds the one-click launcher's own code too (icathos/dist/launcher), right after the shell", () => {
  const names = defaultSteps('node').map((s) => s.name);
  const at = names.indexOf('icathos:build:launcher');
  assert.ok(at > 0, 'the launcher is built');
  assert.equal(names[at - 1], 'icathos:build:shell');
  assert.deepEqual(defaultSteps('node')[at]!.args.slice(1), ['-p', 'launcher/tsconfig.json']);
});

test('every step runs the given Node with a fixed argument array: no shell, no npm, no install', () => {
  const nodeExe = 'C:\\Program Files\\nodejs\\node.exe';
  for (const s of defaultSteps(nodeExe)) {
    assert.equal(s.command, nodeExe, s.name);
    for (const a of s.args) assert.ok(!/[&|;<>`$]|\bnpm\b|\binstall\b|\bci\b/.test(a), `${s.name}: ${a}`);
  }
});
