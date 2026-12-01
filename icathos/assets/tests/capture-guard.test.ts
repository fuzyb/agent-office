// The recorder guard refuses every capture that isn't of the preview page, in a headless browser.
// Pure checks with fake pages here (no browser needed); capture-guard.live.ts runs the same guard against real
// headless Chrome.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { BLOCK_SCREEN_CAPTURE, CaptureRefused, assertOnTarget, checkLaunch, checkTarget, previewTarget } from './capture-guard.js';

const OK_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--font-render-hinting=none'];
const HEADLESS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/146.0.0.0 Safari/537.36';

interface Facts {
  href: string;
  origin: string;
  path: string;
  userAgent: string;
  frames: number;
  displayMediaBlocked: boolean;
}

/** A stand-in page: the driver's URL and what the page reports about itself. */
function fakePage(url: string, f: Partial<Facts> = {}): Page {
  const u = new URL(url);
  const facts: Facts = { href: url, origin: u.origin, path: u.pathname, userAgent: HEADLESS_UA, frames: 0, displayMediaBlocked: true, ...f };
  return { url: () => url, evaluate: async () => facts } as unknown as Page;
}

const refused = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: unknown) => e instanceof CaptureRefused && re.test((e as Error).message));

test('launch: headless only, and no switch that lets a page capture the screen', () => {
  assert.doesNotThrow(() => checkLaunch({ headless: true, args: OK_ARGS }));
  assert.throws(() => checkLaunch({ args: OK_ARGS }), CaptureRefused);
  assert.throws(() => checkLaunch({ headless: false, args: OK_ARGS }), /headless: true/);
  for (const flag of [
    '--use-fake-ui-for-media-stream',
    '--auto-select-desktop-capture-source=Entire screen',
    '--auto-accept-this-tab-capture',
    '--enable-usermedia-screen-capturing',
    '--allow-http-screen-capture',
    '--auto-select-tab-capture-source-by-title=Inbox',
    '--use-fake-device-for-media-stream',
  ]) {
    assert.throws(() => checkLaunch({ headless: true, args: [...OK_ARGS, flag] }), /can capture the screen/, flag);
  }
});

test('target: only an explicit .html page this desk serves on 127.0.0.1', () => {
  const t = previewTarget(4825, 'preview-units.html');
  assert.deepEqual(t, { origin: 'http://127.0.0.1:4825', paths: ['/preview-units.html'] });
  for (const origin of ['https://127.0.0.1:4825', 'http://localhost:4825', 'http://192.168.1.4:4825', 'https://mail.google.com', 'file:///C:/', 'http://127.0.0.1', 'chrome://newtab', 'about:blank']) {
    assert.throws(() => checkTarget({ origin, paths: ['/preview.html'] }), CaptureRefused, origin);
  }
  for (const paths of [[], ['/'], ['/preview'], ['/../secret.html'], ['/a/b.html'], ['preview.html']]) {
    assert.throws(() => checkTarget({ origin: 'http://127.0.0.1:4825', paths }), CaptureRefused, JSON.stringify(paths));
  }
});

test('page: passes only on the exact preview page, headless, frameless, with screen capture blocked', async () => {
  const t = previewTarget(4825, 'preview-units.html');
  await assertOnTarget(fakePage('http://127.0.0.1:4825/preview-units.html?clock=manual'), t);
  await refused(assertOnTarget(fakePage('https://mail.google.com/mail/u/0/'), t), /not the preview/);
  await refused(assertOnTarget(fakePage('about:blank'), t), /not the preview|not a URL/);
  await refused(assertOnTarget(fakePage('http://127.0.0.1:4826/preview-units.html'), t), /not the preview/);
  await refused(assertOnTarget(fakePage('http://127.0.0.1:4825/preview-tech.html'), t), /not the preview/);
  // The driver's URL looks right but the page itself is somewhere else (a redirect, a navigation).
  await refused(assertOnTarget(fakePage('http://127.0.0.1:4825/preview-units.html', { origin: 'https://evil.example', href: 'https://evil.example/' }), t), /reports/);
  // A headed browser, a page with frames, or screen capture left available: refused.
  await refused(assertOnTarget(fakePage('http://127.0.0.1:4825/preview-units.html', { userAgent: HEADLESS_UA.replace('HeadlessChrome', 'Chrome') }), t), /headless/);
  await refused(assertOnTarget(fakePage('http://127.0.0.1:4825/preview-units.html', { frames: 1 }), t), /frame/);
  await refused(assertOnTarget(fakePage('http://127.0.0.1:4825/preview-units.html', { displayMediaBlocked: false }), t), /screen capture is not blocked/);
});

test('the in-page block is plain JavaScript that locks both capture calls', () => {
  // A string, so no TypeScript helper can break it inside the page; it must parse as a script.
  assert.equal(typeof BLOCK_SCREEN_CAPTURE, 'string');
  assert.doesNotThrow(() => new Function(BLOCK_SCREEN_CAPTURE));
  assert.doesNotMatch(BLOCK_SCREEN_CAPTURE, /__name|require\(|import /);
  for (const s of ['getDisplayMedia', 'getUserMedia', 'writable: false', 'configurable: false', 'blocked by the capture guard']) assert.ok(BLOCK_SCREEN_CAPTURE.includes(s), s);
});

test('every capture script goes through the guard and nothing else', () => {
  for (const [file, page] of [
    ['shots.ts', 'preview.html'],
    ['shots-tech.ts', 'preview-tech.html'],
    ['shots-units.ts', 'preview-units.html'],
  ]) {
    const src = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    assert.match(src, /from '\.\/capture-guard\.js'/, `${file} imports the guard`);
    assert.match(src, new RegExp(`const PAGE = '${page.replace('.', '\\.')}'`), `${file} names its one page`);
    assert.match(src, /launchForCapture\(chromium/, `${file} launches through the guard`);
    assert.match(src, /openForCapture\(/, `${file} opens pages through the guard`);
    assert.match(src, /openBlank\(/, `${file} encodes in a guarded blank page`);
    for (const raw of [/\.screenshot\(/, /chromium\.launch\(/, /\.newPage\(/, /getDisplayMedia/, /getUserMedia/, /screencast/i, /desktopCapturer/]) {
      assert.doesNotMatch(src, raw, `${file} must not use ${raw}`);
    }
    assert.match(src, /headless: true/, `${file} launches headless`);
  }
});
