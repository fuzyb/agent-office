import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough, Readable } from 'node:stream';
import { backendPidOf } from '../../launcher/stub.js';
import { redact as launcherRedact } from '../../launcher/process.js';
import { backendPidLine, consumeBanner, createLifecycleInput, createOfficeLog, openLifecycleInput, redact } from '../../shell/lifecycle.js';

function temp(run: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-lifecycle-'));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('PID announcement round-trips through the real launcher parser', () => {
  for (const pid of [1, 12030, 9_999_999_999]) assert.equal(backendPidOf(backendPidLine(pid)!), pid);
  for (const pid of [undefined, NaN, Infinity, 0, -1, 1.5, 10_000_000_000]) assert.equal(backendPidLine(pid), null);
});

test('private input accepts exactly the two commands, fragmented LF and CRLF', () => {
  const got: string[] = [];
  const feed = createLifecycleInput((c) => got.push(c));
  for (const b of Buffer.from('ICATHOS_FOCUS\nICATHOS_QUIT_FOR_UPDATE\r\n')) feed(Buffer.from([b]));
  assert.deepEqual(got, ['ICATHOS_FOCUS', 'ICATHOS_QUIT_FOR_UPDATE']);
});

test('private input refuses oversized, decorated, non-ASCII and unterminated frames and recovers', () => {
  const got: string[] = [];
  const feed = createLifecycleInput((c) => got.push(c));
  for (const line of [' ICATHOS_FOCUS', 'ICATHOS_FOCUS ', 'ICATHOS_FOCUS\0', 'prefixICATHOS_FOCUS',
    'ICATHOS_FOCUSsuffix', 'ICATHOS_QUIT_FOR_UPDATE x', 'ICATHOS_FOCUS\r\r', 'ＩCATHOS_FOCUS', '',
    'a'.repeat(100_000) + 'ICATHOS_FOCUS']) feed(Buffer.from(`${line}\n`));
  assert.deepEqual(got, []);
  feed(Buffer.from('ICATHOS_FOCUS\nICATHOS_QUIT_FOR_UPDATE'));
  assert.deepEqual(got, ['ICATHOS_FOCUS']);
});

/** process.stdin as Electron's main process on Windows has it: a placeholder with no fd that ends at once. */
function electronWindowsStdin(): Readable {
  return new Readable({ read() { this.push(null); } });
}

test("the channel is read from fd 0 where process.stdin is Electron's placeholder (quit-for-update reaches the shell)", async () => {
  const placeholder = electronWindowsStdin();
  const fd0 = new PassThrough();
  const input = openLifecycleInput(placeholder, () => fd0);
  assert.equal(input, fd0, 'not the placeholder, which never carries a line');
  const got: string[] = [];
  input!.on('data', createLifecycleInput((c) => got.push(c)));
  fd0.write('ICATHOS_FOCUS\nICATHOS_QUIT_FOR_UPDATE\n');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, ['ICATHOS_FOCUS', 'ICATHOS_QUIT_FOR_UPDATE']);
});

test('no channel from a terminal, an ended stdin, or an fd 0 that cannot be opened as a pipe', () => {
  const tty = Object.assign(new PassThrough(), { isTTY: true, fd: 0 });
  assert.equal(openLifecycleInput(tty, () => new PassThrough()), null);
  const ended = Object.assign(new PassThrough(), { fd: 0 });
  ended.destroy();
  assert.equal(openLifecycleInput(ended, () => new PassThrough()), null);
  assert.equal(openLifecycleInput(electronWindowsStdin(), () => { throw new Error('ERR_INVALID_FD_TYPE'); }), null);
  const real = Object.assign(new PassThrough(), { fd: 0 }); // Node, and Electron off Windows: process.stdin is fd 0
  assert.equal(openLifecycleInput(real, () => assert.fail('fd 0 opened twice')), real);
});

test("quit-for-update closes a shell over the launcher's real stdin pipe, even with Electron's placeholder stdin", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-lifecycle-'));
  try {
    // The shell's wiring with process.stdin replaced as on Electron/Windows, spawned the way the launcher spawns it.
    const shell = path.join(dir, 'shell.mts');
    writeFileSync(shell, [
      `import { Readable } from 'node:stream';`,
      `import { createLifecycleInput, openLifecycleInput } from ${JSON.stringify(new URL('../../shell/lifecycle.ts', import.meta.url).href)};`,
      `const input = openLifecycleInput(new Readable({ read() { this.push(null); } }));`,
      `if (!input) process.exit(3);`,
      `const hold = setInterval(() => {}, 1000);`, // stands in for Electron's message loop; app.quit() ends the process like exit()
      `input.on('data', createLifecycleInput((c) => { process.stdout.write(c + '\\n'); if (c === 'ICATHOS_QUIT_FOR_UPDATE') process.exit(0); }));`,
      `input.on('error', () => {});`,
      `process.stdout.write('READY\\n');`,
    ].join('\n'));
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), shell], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      out += d;
      if (d.includes('READY')) child.stdin.write('ICATHOS_FOCUS\nICATHOS_QUIT_FOR_UPDATE\n');
    });
    const timer = setTimeout(() => child.kill(), 20_000);
    const code = await exited;
    clearTimeout(timer);
    assert.equal(code, 0, `the shell didn't close (out: ${JSON.stringify(out)})`);
    assert.deepEqual(out.split(/\r?\n/).filter(Boolean), ['READY', 'ICATHOS_FOCUS', 'ICATHOS_QUIT_FOR_UPDATE']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the shell reads the launcher's lines through openLifecycleInput, never process.stdin directly", () => {
  const main = readFileSync(new URL('../../shell/main.ts', import.meta.url), 'utf8');
  assert.match(main, /openLifecycleInput\(process\.stdin\)/);
  assert.doesNotMatch(main, /process\.stdin\.on\(/);
});

test('banner validates a bounded regular file and consumes it once, including a subsequent banner', () => temp((dir) => {
  const file = path.join(dir, 'banner.json');
  const b = { text: 'The previous release was restored.', at: '2026-12-08T12:00:00.000Z' };
  writeFileSync(file, JSON.stringify(b));
  let shown = 0;
  assert.deepEqual(consumeBanner(dir, (banner) => {
    assert.deepEqual(banner, b);
    assert.ok(statSync(file).isFile()); // display precedes rename
    shown++;
  }), b);
  assert.equal(shown, 1);
  assert.equal(consumeBanner(dir), null);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'banner.consumed.json'), 'utf8')), b);
  writeFileSync(file, JSON.stringify(b));
  assert.deepEqual(consumeBanner(dir), b);
}));

test('banner refuses directories, malformed fields, extra keys and oversized files', () => temp((dir) => {
  const file = path.join(dir, 'banner.json');
  mkdirSync(file);
  assert.equal(consumeBanner(dir), null);
  rmSync(file, { recursive: true });
  for (const text of ['{', '[]', '{}', JSON.stringify({ text: 'x', at: 'bad' }),
    JSON.stringify({ text: '', at: '2026-12-08' }), JSON.stringify({ text: 'x', at: '2026-12-08', extra: 1 }),
    JSON.stringify({ text: 'x'.repeat(2048), at: '2026-12-08' })]) {
    writeFileSync(file, text);
    assert.equal(consumeBanner(dir), null);
  }
}));

test('banner never follows a symlink', (t) => temp((dir) => {
  const target = path.join(dir, 'target.json');
  writeFileSync(target, JSON.stringify({ text: 'x', at: '2026-12-08' }));
  try { symlinkSync(target, path.join(dir, 'banner.json')); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Windows requires symlink privilege'); return; }
    throw e;
  }
  assert.equal(consumeBanner(dir), null);
  assert.ok(statSync(target).isFile());
}));

test('shell redaction matches launcher rules for synthetic secrets', () => {
  for (const s of ['password=dummy-value', 'Bearer abcdefg12345678', 'https://dummy:dummy@host/path',
    'ghp_' + 'x'.repeat(30), 'github_pat_' + 'a'.repeat(30), 'sk-ant-' + 'a'.repeat(32),
    'xoxb-' + 'a'.repeat(20), 'AKIA' + 'A'.repeat(16), 'a'.repeat(50), 'f'.repeat(40),
    '-----BEGIN PRIVATE KEY-----\ndummy\n-----END PRIVATE KEY-----']) assert.equal(redact(s), launcherRedact(s));
});

test('office output is framed across chunks, redacted and rotated with two bounded files', () => temp((dir) => {
  const log = createOfficeLog(dir, 160);
  const out = log.stream();
  const err = log.stream();
  out.write(Buffer.from('password=dummy-'));
  out.write(Buffer.from('value\n-----BEGIN PRIVATE KEY-----\nshort-secret-material\n'));
  out.write(Buffer.from('-----END PRIVATE KEY-----\nICATHOS_BACKEND_PID 123\n'));
  err.write(Buffer.from('safe diagnostic\n'));
  out.end(); err.end();
  const file = path.join(dir, 'logs/office.log');
  const first = readFileSync(file, 'utf8');
  assert.match(first, /password=\[redacted\]/);
  assert.match(first, /ICATHOS_BACKEND_PID 123/); // file data only, never the lifecycle writer
  assert.doesNotMatch(first, /dummy-value|short-secret-material/);
  for (let i = 0; i < 100; i++) out.write(Buffer.from(`line ${i}: safe output\n`));
  assert.ok(statSync(file).size <= 160);
  assert.ok(statSync(`${file}.1`).size <= 160);
}));

test('oversized backend frames and their potential private-key continuation are suppressed', () => temp((dir) => {
  const log = createOfficeLog(dir);
  const out = log.stream();
  out.write(Buffer.from('a'.repeat(100_000) + '\nshort-secret-continuation\n'));
  const err = log.stream();
  err.write(Buffer.from('safe\n')); err.end();
  assert.equal(readFileSync(path.join(dir, 'logs/office.log'), 'utf8'), 'safe\n');
}));

test('main wiring: lost lock returns before startup, private backend output, only lifecycle stdout', () => {
  const main = readFileSync(new URL('../../shell/main.ts', import.meta.url), 'utf8');
  assert.match(main, /if \(!app.requestSingleInstanceLock\(\)\) \{\s*app.quit\(\);\s*return;\s*\}/);
  assert.ok(main.indexOf('return;') < main.indexOf('app.whenReady()'));
  assert.match(main, /stdio: launcherHome \? \['ignore', 'pipe', 'pipe'\] : \['ignore', 'inherit', 'inherit'\]/);
  assert.ok(main.indexOf('backendPidLine(backend.pid)') < main.indexOf('  const appWindow = createWindow()'));
  assert.equal((main.match(/process.stdout.write/g) ?? []).length, 2);
  assert.doesNotMatch(main, /console\.log|console\.info|console\.debug/);
  assert.match(main, /createAppReady\(\(line\) => void process.stdout.write/);
  assert.match(main, /launcherHome \? openLifecycleInput\(process\.stdin\) : null/);
  assert.match(main, /backend\?\.kill\(\)/);
});
