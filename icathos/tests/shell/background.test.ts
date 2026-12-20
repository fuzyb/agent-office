// Closing Icathos' window no longer stops the office (background.ts, main.ts). The office is the shell's own child,
// and on Windows every worker's terminal runs inside it: quitting on the last window's close stopped the Chief and
// every worker until Icathos was opened again. These pin the decision, the tray's icon and labels, and that main.ts
// is wired to them (a literal check of its source: main.ts itself needs Electron to run).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  BACKGROUND_NOTICE,
  RESTART_LIMIT,
  RESTART_WINDOW_MS,
  TRAY_QUIT_LABEL,
  createBackgroundNotice,
  createOfficeWatch,
  officeDownText,
  officeLogLine,
  restartNotice,
  trayIconFile,
  whenAllWindowsClosed,
} from '../../shell/background.js';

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
  // an office being started again after a crash counts as kept, so closing the window doesn't cancel the restart
  assert.match(src, /app\.on\('window-all-closed',[\s\S]{0,300}const keepsOffice = backend !== null \|\| restartTimer !== null;\s*if \(whenAllWindowsClosed\(\{ quitting, keepsOffice, trayShown: tray !== null \}\)/);
  // quit-for-update: quitting is set before the windows are destroyed, so their closing can't leave the app running
  assert.match(src, /quitting = true;[^\n]*\n\s*for \(const win of BrowserWindow\.getAllWindows\(\)\) win\.destroy\(\);\n\s*app\.quit\(\);/);
  // the tray's Quit and any other quit mark the quit as intended; will-quit still stops the shell's own office
  assert.match(src, /app\.on\('before-quit', \(\) => \{\s*quitting = true;/);
  assert.match(src, /app\.on\('will-quit', \(\) => \{\s*if \(restartTimer\) clearTimeout\(restartTimer\);\s*tray\?\.destroy\(\);\s*backend\?\.kill\(\);/);
  // reopening after the window was closed makes a new window instead of doing nothing
  assert.match(src, /function focusWindow\(\)[\s\S]{0,600}const fresh = createWindow\(\);/);
});

const crash = { quitting: false, code: 1, started: true };
const min = 60_000;

test('an office that crashes is started again, up to the limit in the time window, then reported', () => {
  const watch = createOfficeWatch();
  const got = [0, 1, 2, 3].map((i) => watch(crash, i * min));
  assert.deepEqual(got, [
    { action: 'restart', attempt: 1 },
    { action: 'restart', attempt: 2 },
    { action: 'restart', attempt: RESTART_LIMIT },
    { action: 'report', reason: 'kept-stopping' }, // a fourth stop within 10 minutes: stop trying
  ]);
  // a signal (code null) after it ran is a crash too
  assert.deepEqual(createOfficeWatch()({ quitting: false, code: null, started: true }, 0), { action: 'restart', attempt: 1 });
});

test('restarts older than the window no longer count, so an office that crashes now and then keeps coming back', () => {
  const watch = createOfficeWatch();
  for (let i = 0; i < 10; i++) assert.equal(watch(crash, i * (RESTART_WINDOW_MS / 2)).action, 'restart', `stop ${i}`);
});

test('an explicit quit does nothing; an office that never started or closed itself is reported, not restarted', () => {
  const watch = createOfficeWatch();
  assert.deepEqual(watch({ quitting: true, code: 1, started: true }, 0), { action: 'none' }); // tray Quit, quit-for-update
  assert.deepEqual(watch({ quitting: true, code: null, started: false }, 0), { action: 'none' });
  // a missing or refused program says `error` and never `exit` (Office Keep's finding 2): no tray left claiming an office
  assert.deepEqual(watch({ quitting: false, code: null, started: false }, 0), { action: 'report', reason: 'never-started' });
  // exit 0: the office closed itself on purpose; starting it again would undo that
  assert.deepEqual(watch({ quitting: false, code: 0, started: true }, 0), { action: 'report', reason: 'closed' });
  // none of these used up a restart
  assert.deepEqual(watch(crash, 0), { action: 'restart', attempt: 1 });
});

test('what Sky is told: the restart notice, the down-for-good window, and the office log line', () => {
  const n = restartNotice(2);
  assert.match(n.title, /stopped unexpectedly/);
  assert.match(n.text, /try 2 of 3/);
  for (const reason of ['never-started', 'closed', 'kept-stopping'] as const) {
    const text = officeDownText(reason);
    assert.match(text, /Close this window to quit, then open Icathos again/, reason);
    assert.match(text, /office\.log/, reason);
  }
  assert.match(officeDownText('never-started'), /couldn't start/);
  assert.match(officeDownText('kept-stopping'), /stopped 4 times in 10 minutes/);
  assert.equal(officeLogLine({ action: 'restart', attempt: 1 }, 3221225477), '[icathos] the office stopped (exit 3221225477); starting it again (try 1)');
  assert.equal(officeLogLine({ action: 'report', reason: 'never-started' }, null), '[icathos] the office is down (never-started, exit null); not starting it again');
});

test('main.ts hands every stop of its office to officeStopped once, and only for the current office', () => {
  const src = readFileSync(path.join(appRoot, 'shell', 'main.ts'), 'utf8').replace(/\r\n/g, '\n');
  // a spawn failure (error, no exit) is handled like an exit; an error on a running office waits for its exit
  assert.match(src, /child\.on\('error', \(\) => \{\s*if \(started\) return;[^\n]*\n\s*console\.error\('\[icathos\] backend could not start'\);\s*ends\(null\);/);
  assert.match(src, /child\.on\('exit', \(code\) => \{\s*console\.error\(`\[icathos\] backend exited \(\$\{code\}\)`\);\s*ends\(code\);/);
  assert.match(src, /if \(ended\) return;\s*ended = true;\s*if \(backend === child\) backend = null;\s*officeStopped\(code, started\);/);
  // a restart starts the office again unless a quit came first; down for good drops the tray and says so in a window
  assert.match(src, /restartTimer = setTimeout\(\(\) => \{\s*restartTimer = null;\s*if \(!quitting\) startBackend\(\);\s*\}, RESTART_DELAY_MS\);/);
  assert.match(src, /tray\?\.destroy\(\);\s*tray = null;\s*const win = BrowserWindow\.getAllWindows\(\)\[0\] \?\? \(app\.isReady\(\) \? createWindow\(\) : null\);/);
  assert.match(src, /dialog\.showMessageBox\(win, \{ type: 'warning', title: 'Icathos', message: officeDownText\(next\.reason\) \}\)/);
});
