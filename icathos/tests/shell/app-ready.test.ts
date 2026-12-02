// The renderer's `app.ready` (icathos/docs/stage4-plan.md §3.2) and the line the launcher stub's health gate reads on
// the shell's stdout (S4-U2): one fact, no payload, from the app's own page only, written once.
//   13. the handler: the app's page writes the line once; any other sender, or a second report, writes nothing;
//   14. the preload and main.ts: `appReady()` takes nothing and sends nothing but the fact; main writes exactly
//       that line, and nothing else, on its stdout.
import assert from 'node:assert/strict';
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

test('14. the preload\'s appReady takes nothing and sends nothing but the fact; main writes exactly that line on stdout', () => {
  const preload = shell('preload.cts');
  assert.match(preload, /appReady\(\): Promise<unknown> \{\s*return ipcRenderer\.invoke\(ICATHOS_READY_CHANNEL\);\s*\}/, 'no argument, no payload');
  assert.match(preload, /ICATHOS_READY_CHANNEL = 'icathos:app-ready'/);
  const main = shell('main.ts');
  // the one stdout write: the app-ready line, through createAppReady (which checks the sender and writes once)
  const writes = [...main.matchAll(/process\.std(?:out|err)\.write\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(writes, ['`${line}\\n`'], 'main writes nothing else to stdout or stderr');
  assert.match(main, /const appReady = createAppReady\(\(line\) => void process\.stdout\.write\(`\$\{line\}\\n`\)\);/);
  assert.match(main, /ipcMain\.handle\(APP_READY_CHANNEL, \(event\) => appReady\(event\.senderFrame\?\.url\)\);/, 'only the sender\'s URL is read: no payload');
});
