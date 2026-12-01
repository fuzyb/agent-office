// The capture guard refuses anything but the app page on its loopback origin, in headless Chrome.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPTURE_ARGS, captureRefusal, checkLaunchArgs } from './capture-guard.js';

const APP = 'http://127.0.0.1:4791';
const HEADLESS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0.0.0 Safari/537.36';
const HEADED = HEADLESS.replace('HeadlessChrome', 'Chrome');

test('the app page on its own loopback origin, in headless Chrome, may be captured', () => {
  assert.equal(captureRefusal(`${APP}/?clock=manual`, APP, HEADLESS), null);
  assert.equal(captureRefusal(`${APP}/`, APP, HEADLESS), null);
});

test('anything else is refused', () => {
  const refused: [string, string, string][] = [
    ['https://mail.example.com/', APP, HEADLESS], // another site
    ['http://127.0.0.1:9999/', APP, HEADLESS], // another local server
    ['file:///C:/Users/someone/Desktop/x.html', APP, HEADLESS], // a local file
    ['about:blank', APP, HEADLESS],
    ['chrome://settings', APP, HEADLESS],
    [`${APP}/`, APP, HEADED], // a headed browser
    [`${APP}/`, 'http://example.com', HEADLESS], // a non-loopback "app"
    [`${APP}/`, 'https://127.0.0.1:4791', HEADLESS],
    ['not a url', APP, HEADLESS],
  ];
  for (const [url, app, ua] of refused) assert.notEqual(captureRefusal(url, app, ua), null, `${url} / ${app}`);
});

test('the launch flags are fixed, and screen- or tab-capture flags are refused', () => {
  assert.doesNotThrow(() => checkLaunchArgs(CAPTURE_ARGS));
  for (const bad of ['--use-fake-ui-for-media-stream', '--auto-accept-this-tab-capture', '--auto-select-desktop-capture-source=Entire screen', '--enable-features=ScreenCapture']) {
    assert.throws(() => checkLaunchArgs([...CAPTURE_ARGS, bad]), /refusing/, bad);
  }
});
