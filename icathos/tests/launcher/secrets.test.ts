// U-5: no secret reaches a log, the update record or the screen. A whole check, stage, build and test runs with
// dummy secret-shaped variables set (the real default environment path, nothing passed in), and every output is
// searched for them: the results, the record, anything written to stdout or stderr, and the environment the
// release's own steps saw.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { checkForUpdate, prepareUpdate, readCurrent, type Step } from '../../launcher/release.js';
import { BASE_FILES, installFirst, makeWorld } from './world.js';

// Dummy values in the shapes the office, GitHub, Cloudflare and model providers use. None is real.
const DUMMIES: Record<string, string> = {
  AGENT_OFFICE_PASSWORD: 'dummy-office-pass-7Qp2',
  AGENT_OFFICE_CLAIM: 'dummy-claim-value-3Kx9',
  GH_TOKEN: `ghp_${'A1b2C3d4E5'.repeat(4)}`,
  GITHUB_TOKEN: `github_pat_${'Z9y8X7w6V5'.repeat(4)}`,
  CLOUDFLARE_API_TOKEN: 'dummyCloudflareToken0123456789abcdefABCDEF',
  ANTHROPIC_API_KEY: `sk-ant-${'q1W2e3R4t5'.repeat(3)}`,
  AWS_ACCESS_KEY_ID: `${'AKIA'}DUMMYDUMMYDUMMY1`,
  NPM_TOKEN: 'npm_dummyNpmToken0123456789abcdef0123456789',
};

test('U-5: a whole update with secret-shaped variables set leaks none of them anywhere', async () => {
  const w = await makeWorld();
  const saved = Object.fromEntries(Object.keys(DUMMIES).map((k) => [k, process.env[k]]));
  const seen: string[] = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  try {
    const c1 = await w.commit(BASE_FILES, 'First release');
    const url = w.upstream;
    // The cache must exist for installFirst; the first check creates it (default environment from here on).
    Object.assign(process.env, DUMMIES);
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => (seen.push(String(chunk)), out(chunk, ...rest))) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: never[]) => (seen.push(String(chunk)), err(chunk, ...rest))) as typeof process.stderr.write;

    const first = await checkForUpdate({ cacheRepo: w.home.cacheRepo, url, current: null, checksPassed: async () => true, rolledBack: new Set() });
    assert.equal(first.kind, 'offer');
    await installFirst(w, c1);
    const c2 = await w.commit({ 'src/app.txt': 'version 2\n' }, `Second release (mentions ${'ghp_'}${'x'.repeat(36)} in its title)`);
    const check = await checkForUpdate({ cacheRepo: w.home.cacheRepo, url, current: c1, checksPassed: async () => true, rolledBack: new Set() });
    assert.equal(check.kind === 'offer' && check.tip, c2);
    assert.equal(check.kind === 'offer' && check.commits[0]?.title, 'Second release (mentions [redacted] in its title)');

    const node = process.execPath;
    const steps: Step[] = [
      // The release's own step records the environment it was given.
      { name: 'env', cwd: '.', command: node, args: ['-e', "require('fs').writeFileSync('seen-env.json', JSON.stringify(process.env))"] },
      // A step that tries its hardest to print secrets, then fails.
      {
        name: 'leaky',
        cwd: 'icathos',
        command: node,
        args: [
          '-e',
          [
            "const vals = Object.values(process.env).join(' ');",
            'console.log(vals);',
            "console.error('error: could not build with ' + (process.env.GH_TOKEN || 'no GH_TOKEN') + ' ghp_' + 'Q'.repeat(36) + ' https://u:p4ss@example.com/x');",
            'process.exit(2);',
          ].join('\n'),
        ],
      },
    ];
    const res = await prepareUpdate({ home: w.home, sha: c2, who: 'owner', steps });
    assert.equal(res.kind, 'failed');
    assert.equal(res.kind === 'failed' && res.line, 'error: could not build with no GH_TOKEN [redacted] https://[redacted]@example.com/x');

    // The release's steps never saw a secret variable (nor any variable outside the allowlist).
    const stepEnv = JSON.parse(readFileSync(path.join(w.home.releasesDir, c2, 'seen-env.json'), 'utf8')) as Record<string, string>;
    for (const name of Object.keys(DUMMIES)) assert.equal(stepEnv[name], undefined, name);
    assert.ok(!Object.keys(stepEnv).some((k) => /^(AGENT_OFFICE_|GH_|GITHUB_|CLOUDFLARE_|ICATHOS_|ELECTRON_|NPM_)/i.test(k)), Object.keys(stepEnv).join(','));
    assert.equal(stepEnv.GIT_TERMINAL_PROMPT, '0');

    // Nothing anywhere holds a dummy value: results, the record, current.json, and anything printed.
    const outputs = [JSON.stringify(first), JSON.stringify(check), JSON.stringify(res), readFileSync(w.home.recordFile, 'utf8'), JSON.stringify(readCurrent(w.home.currentFile)), seen.join('')];
    for (const text of outputs) {
      for (const [name, value] of Object.entries(DUMMIES)) assert.ok(!text.includes(value), `${name} leaked`);
      assert.ok(!/ghp_[A-Za-z0-9]{20,}/.test(text), 'a token-shaped value leaked');
      assert.ok(!text.includes('p4ss'), 'a URL credential leaked');
    }
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    w.dispose();
  }
});
