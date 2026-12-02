// The release manager's process rules: a clean environment, redaction, and no shell.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ENV_ALLOW, cleanEnv, firstLine, redact, run } from '../../launcher/process.js';
import { errorLine, gitArgs } from '../../launcher/release.js';

test('cleanEnv keeps only the allowlist (any letter case) and turns git prompts off', () => {
  const env = cleanEnv({
    Path: 'C:\\Windows',
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
    AGENT_OFFICE_PASSWORD: 'x',
    AGENT_OFFICE_HOME: 'x',
    GH_TOKEN: 'x',
    GITHUB_TOKEN: 'x',
    CLOUDFLARE_API_TOKEN: 'x',
    ICATHOS_OFFICE_URL: 'x',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--require evil.js',
    GIT_DIR: 'elsewhere',
    GIT_CONFIG_PARAMETERS: "'core.sshCommand=evil'",
    SSH_AUTH_SOCK: 'x',
    UNDEFINED_ONE: undefined,
  });
  assert.deepEqual(env, {
    Path: 'C:\\Windows',
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  });
  assert.ok(!ENV_ALLOW.some((k) => /TOKEN|PASSWORD|SECRET|KEY|AGENT_OFFICE|GH_|GITHUB|CLOUDFLARE|NODE_OPTIONS|^GIT_/i.test(k)));
});

test('redact replaces token-shaped text and keeps commit SHAs', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const cases: [string, string][] = [
    [`ghp_${'a1'.repeat(18)}`, '[redacted]'],
    [`gho_${'a1'.repeat(18)} and ghs_${'b2'.repeat(18)}`, '[redacted] and [redacted]'],
    [`github_pat_${'A_1'.repeat(10)}`, '[redacted]'],
    [`sk-ant-${'x9'.repeat(12)}`, '[redacted]'],
    [`xoxb-${'1234-'.repeat(3)}abc`, '[redacted]'],
    [`${'AKIA'}ABCDEFGHIJKLMNOP`, '[redacted]'],
    ['Authorization: Bearer abc.def-123_456', 'Authorization: Bearer [redacted]'],
    ['basic setup works', 'basic setup works'],
    ['https://user:pa55@github.com/fuzyb/agent-office.git', 'https://[redacted]@github.com/fuzyb/agent-office.git'],
    ['https://x-access-token:abc@github.com/a', 'https://[redacted]@github.com/a'],
    ['PASSWORD=hunter2 next', 'PASSWORD=[redacted] next'],
    ['"api_key": "abc123"', '"api_key": "[redacted]"'],
    ['AGENT_OFFICE_CLAIM: value1', 'AGENT_OFFICE_CLAIM: [redacted]'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----', '[redacted]'],
    [`a long one ${'Zz9_'.repeat(11)}`, 'a long one [redacted]'],
    [`HEAD is now at ${sha}`, `HEAD is now at ${sha}`],
    [`not a sha ${sha.toUpperCase()}`, 'not a sha [redacted]'],
    ['error TS2304: Cannot find name "foo".', 'error TS2304: Cannot find name "foo".'],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test('firstLine and errorLine keep one bounded, redacted line', () => {
  assert.equal(firstLine('\n\n  first  \nsecond'), 'first');
  assert.equal(firstLine(''), null);
  assert.equal(firstLine('word '.repeat(100))?.length, 200);
  assert.equal(firstLine('x'.repeat(500)), '[redacted]', 'one long unbroken run is token-shaped');
  const res = { code: 1, error: null, stdout: 'vite v8 building...\n✖ Build failed in 2s\n', stderr: 'warning: something\n' };
  assert.equal(errorLine(res), '✖ Build failed in 2s');
  assert.equal(errorLine({ ...res, stderr: `fatal: token ghp_${'z'.repeat(36)} rejected\n` }), 'fatal: token [redacted] rejected');
  assert.equal(errorLine({ code: null, error: 'spawn nope ENOENT', stdout: '', stderr: '' }), 'spawn nope ENOENT');
  assert.equal(errorLine({ code: 3, error: null, stdout: 'just this\n', stderr: '' }), 'just this');
});

test('run passes arguments literally, never through a shell', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'icathos-run-'));
  try {
    const nasty = ['a & echo pwned > owned.txt', '$(whoami)', '`id`', '%PATH%', '"q"', "'s'", 'x | y', 'z; w', '^&', ''];
    const res = await run(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...nasty], { cwd: dir, env: cleanEnv(process.env) });
    assert.equal(res.code, 0);
    assert.deepEqual(JSON.parse(res.stdout), nasty);
    assert.equal(existsSync(path.join(dir, 'owned.txt')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run reports a missing program or a timeout instead of throwing', async () => {
  const missing = await run('icathos-no-such-program', [], { cwd: tmpdir(), env: cleanEnv(process.env) });
  assert.equal(missing.code, null);
  assert.match(missing.error ?? '', /ENOENT/);
  const slow = await run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { cwd: tmpdir(), env: cleanEnv(process.env), timeoutMs: 300 });
  assert.notEqual(slow.code, 0);
  assert.match(slow.error ?? '', /stopped/);
});

test("git never prompts and never takes optional locks", () => {
  assert.deepEqual(gitArgs(['fetch']), ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'credential.interactive=never', 'fetch']);
  assert.equal(cleanEnv({}).GIT_TERMINAL_PROMPT, '0');
});
