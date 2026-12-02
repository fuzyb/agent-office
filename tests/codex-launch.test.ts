// Codex limits on Windows (Stage 4, S4-L2): an npm `codex.cmd` shim is started the way npm's shim does, as the
// office's own Node with the package's codex.js, with NO shell and fixed arguments; the resolved file is
// validated first. No real Codex runs here: the launches are recorded by a stand-in, and the one real process is
// Node running a fake app-server script from a temporary folder.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { codexLaunch, type CodexLaunchDeps } from '../src/server/codex-launch.js';
import { appServerLauncher, CodexLimitsReader } from '../src/server/codex-limits.js';

function tmp(t: { after(fn: () => void): void }): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-launch-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const put = (file: string, text = '') => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
/** Windows rules on this machine's real files (the paths are this machine's). */
const win = (over: Partial<CodexLaunchDeps> = {}): CodexLaunchDeps => ({
  platform: 'win32', arch: 'x64', node: process.execPath,
  realpath: (p) => realpathSync(p),
  isFile: (p) => { try { return statSync(p).isFile(); } catch { return false; } },
  ...over,
});
const JS = ['node_modules', '@openai', 'codex', 'bin', 'codex.js'];
const VENDOR = (pkg: string, triple: string) => ['node_modules', '@openai', ...pkg.split('/'), 'vendor', triple, 'codex', 'codex.exe'];

test('an npm shim on Windows: the office Node with the package codex.js, by its real path', (t) => {
  const npm = tmp(t);
  const shim = put(path.join(npm, 'codex.cmd'), '@echo off');
  const js = put(path.join(npm, ...JS), '// codex');
  assert.deepEqual(codexLaunch(shim, win()), { command: process.execPath, args: [js] });
  assert.deepEqual(codexLaunch(path.join(npm, 'codex.bat'), win()), { command: process.execPath, args: [js] }, 'a .bat shim too');
});

test("without codex.js, the package's native codex.exe (x64 and arm64, nested or not)", (t) => {
  const npm = tmp(t);
  const shim = put(path.join(npm, 'codex.cmd'));
  assert.equal(codexLaunch(shim, win()), null, 'nothing to start: unknown, never a shell');
  const exe = put(path.join(npm, ...VENDOR('codex', 'x86_64-pc-windows-msvc')));
  assert.deepEqual(codexLaunch(shim, win()), { command: exe, args: [] });
  const arm = put(path.join(npm, ...VENDOR('codex-win32-arm64', 'aarch64-pc-windows-msvc')));
  assert.deepEqual(codexLaunch(shim, win({ arch: 'arm64' })), { command: arm, args: [] });
  const npm2 = tmp(t);
  const shim2 = put(path.join(npm2, 'codex.cmd'));
  const nested = put(path.join(npm2, ...VENDOR('codex/node_modules/@openai/codex-win32-x64', 'x86_64-pc-windows-msvc')));
  assert.deepEqual(codexLaunch(shim2, win()), { command: nested, args: [] });
});

test('validated before anything runs: a link out of the npm folder, a folder, a relative path, a bad Node, other files are refused', (t) => {
  const npm = tmp(t);
  const shim = put(path.join(npm, 'codex.cmd'));
  // The @openai/codex package is a link (junction) to a folder outside node_modules/@openai: refused.
  const elsewhere = tmp(t);
  put(path.join(elsewhere, 'bin', 'codex.js'), '// not the npm package');
  mkdirSync(path.join(npm, 'node_modules', '@openai'), { recursive: true });
  try { symlinkSync(elsewhere, path.join(npm, 'node_modules', '@openai', 'codex'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { t.skip('cannot make a folder link here'); return; }
  assert.equal(codexLaunch(shim, win()), null, 'its real path leaves node_modules/@openai');
  // codex.js that is a folder.
  const npm2 = tmp(t);
  const shim2 = put(path.join(npm2, 'codex.cmd'));
  mkdirSync(path.join(npm2, ...JS), { recursive: true });
  assert.equal(codexLaunch(shim2, win()), null, 'not a regular file');
  put(path.join(npm2, ...VENDOR('codex', 'x86_64-pc-windows-msvc')));
  assert.equal(codexLaunch(shim2, win({ node: 'node' }))?.args.length, 0, 'a relative Node is never used for codex.js (falls to the exe)');
  assert.equal(codexLaunch(shim2, win({ node: path.join(npm2, 'no-node.exe') }))?.args.length, 0, 'nor a Node that is not a file');
  // A valid codex.js, but a Node that isn't an absolute, existing file: codex.js is never run with it.
  const npm3 = tmp(t);
  const shim3 = put(path.join(npm3, 'codex.cmd'));
  put(path.join(npm3, ...JS), '// codex');
  assert.equal(codexLaunch(shim3, win({ node: 'node' })), null, 'a relative Node: nothing (no exe here either)');
  assert.equal(codexLaunch(shim3, win({ node: path.join(npm3, 'missing-node.exe') })), null, 'a Node that is not a file: nothing');
  const exe3 = put(path.join(npm3, ...VENDOR('codex', 'x86_64-pc-windows-msvc')));
  assert.deepEqual(codexLaunch(shim3, win({ node: 'node' })), { command: exe3, args: [] }, 'falls to the native exe');
  assert.equal(codexLaunch(null, win()), null);
  assert.equal(codexLaunch('codex.cmd', win()), null, 'relative');
  assert.equal(codexLaunch(path.join(npm2, 'codex.ps1'), win()), null, 'Windows: only an .exe or an npm shim');
});

test('elsewhere: the resolved binary as it is; a .cmd is never started', () => {
  const posix = win({ platform: 'linux' });
  assert.deepEqual(codexLaunch('/usr/local/bin/codex', posix), { command: '/usr/local/bin/codex', args: [] });
  assert.equal(codexLaunch('/usr/local/bin/codex.cmd', posix), null);
  assert.equal(codexLaunch('bin/codex', posix), null, 'relative');
  const exe = path.resolve('C:/tools/codex.exe');
  assert.deepEqual(codexLaunch(exe, win({ isFile: () => true })), { command: exe, args: [] }, 'Windows codex.exe as it is');
});

test('the launch: exactly [codex.js, app-server] on the office Node, shell false, the temp folder, the given environment', () => {
  const calls: { command: string; args: string[]; opts: Record<string, unknown> }[] = [];
  const fakeStart = ((command: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ command, args, opts });
    const child = Object.assign(new EventEmitter(), {
      stdout: Object.assign(new EventEmitter(), { setEncoding() {} }),
      stdin: Object.assign(new EventEmitter(), { write() { return true; }, end() {} }),
      exitCode: null, signalCode: null, kill() { return true; },
    });
    return child;
  }) as never;
  const env = { PATH: 'x' };
  const launcher = appServerLauncher('C:\\npm\\codex.cmd', env, () => ({ command: 'C:\\node\\node.exe', args: ['C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'] }), fakeStart)!;
  launcher();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'C:\\node\\node.exe');
  assert.deepEqual(calls[0].args, ['C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js', 'app-server']);
  assert.equal(calls[0].opts.shell, false);
  assert.equal(calls[0].opts.cwd, tmpdir());
  assert.equal(calls[0].opts.env, env);
  launcher();
  assert.deepEqual(calls[1].args, calls[0].args, 'the same fixed arguments every time');
  assert.equal(appServerLauncher('C:\\npm\\codex.cmd', env, () => null, fakeStart), null, 'nothing safe to start: no launcher, unknown limits');
  assert.equal(calls.length, 2);
});

/**
 * A fake `codex app-server` as plain JavaScript (no transpiler helpers): answers initialize and
 * account/rateLimits/read; exits 3 unless started with the argument app-server. NL avoids escapes in this file.
 */
const FAKE_APP_SERVER = [
  'const NL = String.fromCharCode(10);',
  "if (!process.argv.includes('app-server')) process.exit(3);",
  'const out = (o) => process.stdout.write(JSON.stringify(o) + NL);',
  "let buf = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (c) => {",
  '  buf += c;',
  '  let i;',
  '  while ((i = buf.indexOf(NL)) >= 0) {',
  '    const line = buf.slice(0, i).trim();',
  '    buf = buf.slice(i + 1);',
  '    if (!line) continue;',
  '    const m = JSON.parse(line);',
  "    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'fake' } });",
  "    if (m.method === 'account/rateLimits/read') out({ id: m.id, result: { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300 }, secondary: { usedPercent: 40, windowDurationMins: 10080 } } } });",
  '  }',
  '});',
].join('\n');

test('end to end, no shell, no real Codex: an npm-style folder with a fake codex.js gives real limits', async (t) => {
  const npm = tmp(t);
  const shim = put(path.join(npm, 'codex.cmd'), '@echo off');
  put(path.join(npm, ...JS), FAKE_APP_SERVER);
  const launcher = appServerLauncher(shim, { ...process.env } as Record<string, string>, (c) => codexLaunch(c, win()));
  assert.ok(launcher);
  const seen: unknown[] = [];
  const reader = new CodexLimitsReader({ launcher, wanted: () => true, onChange: (l) => seen.push(l), autoStart: false, now: () => 1000, timeoutMs: 15_000 });
  await reader.read();
  reader.close();
  assert.deepEqual(reader.state.windows.map((w) => [w.label, w.pct]), [['5h session', 12], ['Week', 40]]);
  assert.equal(seen.length, 1);
});

test('codex-launch.ts only looks at file metadata: it reads no file, starts nothing, and reads no environment or sign-in', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'codex-launch.ts'), 'utf8');
  for (const banned of ['readFile', 'readSync', 'openSync', 'child_process', 'spawn(', 'exec(', 'process.env', 'auth.json', 'CODEX_HOME', 'homedir']) {
    assert.equal(src.includes(banned), false, `codex-launch.ts mentions ${banned}`);
  }
});
