// Closing Icathos' window no longer stops the office (background.ts, main.ts). The office is the shell's own child,
// and on Windows every worker's terminal runs inside it: quitting on the last window's close stopped the Chief and
// every worker until Icathos was opened again. These pin the decision, the tray's icon and labels, and that main.ts
// is wired to them (a literal check of its source: main.ts itself needs Electron to run).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_NOTICE, TRAY_QUIT_LABEL, createBackgroundNotice, trayIconFile, whenAllWindowsClosed } from '../../shell/background.js';

const here = import.meta.dirname; // icathos/tests/shell
const appRoot = path.resolve(here, '../..'); // icathos/

test('the last window closing keeps the app (and its office) only when it runs an office of its own and has a tray', () => {
  const cases: [quitting: boolean, keepsOffice: boolean, trayShown: boolean, want: 'quit' | 'stay'][] = [
    [false, true, true, 'stay'], // the fix: the office and its workers keep running behind the tray icon
    [true, true, true, 'quit'], // an explicit quit (tray Quit, quit-for-update) still quits, and stops the office
    [false, false, true, 'quit'], // no office of its own (attached to one elsewhere, or none): nothing to keep
    [false, true, false, 'quit'], // no tray: no way back or out, so close quits as it always did
    [true, false, false, 'quit'],
  ];
  for (const [quitting, keepsOffice, trayShown, want] of cases)
    assert.equal(whenAllWindowsClosed({ quitting, keepsOffice, trayShown }), want, JSON.stringify({ quitting, keepsOffice, trayShown }));
});

test('the tray uses the office\'s own Icathos icon, which the build ships', () => {
  const win = trayIconFile(appRoot, 'win32');
  const other = trayIconFile(appRoot, 'linux');
  assert.equal(path.relative(appRoot, win), path.join('..', 'dist', 'public', 'assets', 'icathos-v1', 'favicon.ico'));
  assert.equal(path.basename(other), 'icathos-32.png');
  // dist/public is Vite's copy of src/client/public: the source files must exist for the build to ship them.
  for (const name of ['favicon.ico', 'icathos-32.png'])
    assert.ok(existsSync(path.join(appRoot, '..', 'src', 'client', 'public', 'assets', 'icathos-v1', name)), `${name} is in the client's public assets`);
});

test('the still-running notice comes once per run, and the quit label says what quitting stops', () => {
  const due = createBackgroundNotice();
  assert.deepEqual([due(), due(), due()], [true, false, false]);
  assert.match(BACKGROUND_NOTICE.text, /keep working/);
  assert.match(TRAY_QUIT_LABEL, /stops the office and its workers/);
});

test('main.ts decides the last window\'s close with whenAllWindowsClosed, and quit-for-update still quits', () => {
  const src = readFileSync(path.join(appRoot, 'shell', 'main.ts'), 'utf8').replace(/\r\n/g, '\n'); // any checkout's line endings
  assert.doesNotMatch(src, /app\.on\('window-all-closed',\s*\(\)\s*=>\s*app\.quit\(\)\)/, 'no unconditional quit on the last window');
  assert.match(src, /app\.on\('window-all-closed',[\s\S]{0,200}whenAllWindowsClosed\(\{ quitting, keepsOffice: backend !== null, trayShown: tray !== null \}\)/);
  // quit-for-update: quitting is set before the windows are destroyed, so their closing can't leave the app running
  assert.match(src, /quitting = true;[^\n]*\n\s*for \(const win of BrowserWindow\.getAllWindows\(\)\) win\.destroy\(\);\n\s*app\.quit\(\);/);
  // the tray's Quit and any other quit mark the quit as intended; will-quit still stops the shell's own office
  assert.match(src, /app\.on\('before-quit', \(\) => \{\s*quitting = true;/);
  assert.match(src, /app\.on\('will-quit', \(\) => \{\s*tray\?\.destroy\(\);\s*backend\?\.kill\(\);/);
  // reopening after the window was closed makes a new window instead of doing nothing
  assert.match(src, /function focusWindow\(\)[\s\S]{0,600}const fresh = createWindow\(\);/);
});
