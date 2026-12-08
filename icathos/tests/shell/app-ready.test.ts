// The renderer's `app.ready` (icathos/docs/stage4-plan.md §3.2) and the line the launcher stub's health gate reads on
// the shell's stdout (S4-U2): one fact, no payload, from the app's own page only, written once.
//   13. the handler: the app's page writes the line once; any other sender, or a second report, writes nothing;
//   14. the preload and main.ts: `appReady()` takes nothing and sends nothing but the fact; main writes exactly
//       app-ready and the backend PID on stdout; diagnostics stay on stderr.
import assert from 'node:assert/strict';
import { backendPidLine } from '../../shell/lifecycle.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { APP_READY_CHANNEL, APP_READY_LINE, createAppReady } from '../../shell/ipc.js';
import { APP_ENTRY, APP_ORIGIN } from '../../shell/security.js';

const shell = (f: string) => readFileSync(path.resolve(import.meta.dirname, '../../shell', f), 'utf8');

test('13. app.ready: the app\'s own page writes ICATHOS_APP_READY once; any other sender, or a second report, writes nothing', () => {
  // The launcher's line (fuzyb/agent-office#76, icathos/launcher/gate.ts APP_READY_LINE): the exact text it reads.
  assert.equal(APP_READY_LINE, 'ICATHOS_APP_READY');
  assert.equal(APP_READY_CHANNEL, 'icathos:app-ready');
  const written: string[] = [];
  const ready = createAppReady((line) => written.push(line));
  for (const other of [undefined, null, '', 'https://example.com/', 'http://127.0.0.1:4613/login', 'icathos://evil/index.html', 'icathos://user:pw@app/index.html', 'file:///C:/index.html']) {
    assert.equal(ready(other), false, String(other));
  }
  assert.deepEqual(written, [], 'nothing from any other page');
  assert.equal(ready(APP_ENTRY), true);
  assert.deepEqual(written, ['ICATHOS_APP_READY']);
  assert.equal(ready(`${APP_ORIGIN}/index.html`), false, 'a second report writes nothing');
  assert.deepEqual(written, ['ICATHOS_APP_READY'], 'once per shell run');
});

test('14. preload reports only app-ready; main stdout permits only app-ready and the validated backend PID', () => {
  const preload = shell('preload.cts');
  assert.match(preload, /appReady\(\): Promise<unknown> \{\s*return ipcRenderer\.invoke\(ICATHOS_READY_CHANNEL\);\s*\}/, 'no argument, no payload');
  assert.match(preload, /ICATHOS_READY_CHANNEL = 'icathos:app-ready'/);
  const main = shell('main.ts');
  assertLifecycleOutput(main);
  assert.equal(backendPidLine(321), 'ICATHOS_BACKEND_PID 321');
  assert.match(main, /ipcMain\.handle\(APP_READY_CHANNEL, \(event\) => appReady\(event\.senderFrame\?\.url\)\);/, 'only the sender\'s URL is read: no payload');
});

/** Remove exactly the permitted expressions, then reject every remaining stream/console access.
 * Replacing each expression only once makes even a duplicate lifecycle write fail. */
function assertLifecycleOutput(main: string): void {
  let remainder = main;
  const onlyOnce = (expression: string) => {
    assert.ok(remainder.includes(expression), `missing approved output expression: ${expression}`);
    remainder = remainder.replace(expression, '/* approved output */');
  };
  onlyOnce('process.stdout.write(`${pidLine}\\n`)');
  onlyOnce('process.stdout.write(`${line}\\n`)');
  // These diagnostics contain only a validated refusal/plan reason, fixed text, or an exit code.
  onlyOnce('console.error(`[icathos] office refused (${officeSetting.refused}), showing the fixture`)');
  onlyOnce('console.error(`[icathos] backend: ${plan.reason}`)');
  onlyOnce("console.error('[icathos] backend could not start')");
  onlyOnce('console.error(`[icathos] backend exited (${code})`)');
  // The backend's two streams are allowed only in the array feeding the redacting file sink.
  onlyOnce('for (const stream of [backend.stdout, backend.stderr])');
  assert.doesNotMatch(remainder, /\.\s*std(?:out|err)\b|\[\s*['"]std(?:out|err)['"]\s*\]|\bprocess\s*\[/, 'no other stdout/stderr access, including aliases or bracket access');
  assert.doesNotMatch(remainder, /\bconsole\b/, 'no other console access, including aliases and optional calls; diagnostics stay on stderr');
  assert.match(main, /const pidLine = backendPidLine\(backend\.pid\);\s*if \(pidLine\) process\.stdout\.write\(`\$\{pidLine\}\\n`\);/, 'ICATHOS_BACKEND_PID <pid> comes only from the validated formatter');
  assert.match(main, /const appReady = createAppReady\(\(line\) => void process\.stdout\.write\(`\$\{line\}\\n`\)\);/, 'ICATHOS_APP_READY comes only from the validated once-only handler');
}


test('the output guard rejects additional lifecycle writes, unsafe diagnostics and stream aliases', () => {
  const main = shell('main.ts');
  for (const extra of [
    "process.stdout.write('unexpected');",
    "process.stdout.write('ICATHOS_BACKEND_PID 321\\n');",
    "process.stderr.write('cookie=synthetic-dummy');",
    "process['stdout'].write('unexpected');",
    "const out = process.stdout; out.write('unexpected');",
    "console.log('unexpected');",
    "console?.log('unexpected');",
    "const logger = console; logger.log('unexpected');",
    "console.error('cookie=synthetic-dummy');",
  ]) assert.throws(() => assertLifecycleOutput(main + '\n' + extra), assert.AssertionError, extra);
  const pidWrite = main.match(/if \(pidLine\) (process\.stdout\.write[^\n]+)/)![1];
  assert.throws(() => assertLifecycleOutput(main + '\n' + pidWrite), assert.AssertionError, 'even an exact duplicate PID write is refused');
  assert.throws(() => assertLifecycleOutput(main.replace('console.error', 'console.log')), assert.AssertionError);
  assert.throws(() => assertLifecycleOutput(main.replace('backendPidLine(backend.pid)', "'cookie=synthetic-dummy'")), assert.AssertionError);
});
