// The recorder guard against real headless Chrome: it lets the preview page through and refuses everything else.
//
//   npx vite build --config icathos/assets/vite.config.ts          (or any build that contains the page)
//   node --import tsx icathos/assets/tests/capture-guard.live.ts [port]
//
// Serves icathos/dist/assets-preview on a unique port (default 4827), runs each case, prints PASS/FAIL per case,
// stops the server and exits non-zero on any failure. It takes no screenshot except on the allowed page.
import { resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { preview } from 'vite';
import { CaptureRefused, assertOnTarget, captureScreenshot, checkLaunch, launchForCapture, openBlank, openForCapture, previewTarget } from './capture-guard.js';

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb'];

type Case = { name: string; expect: 'pass' | 'refuse'; run: (b: Browser, port: number) => Promise<void> };

const CASES: Case[] = [
  {
    name: 'the preview page: captured',
    expect: 'pass',
    run: async (b, port) => {
      const t = previewTarget(port, 'preview.html');
      const p = await openForCapture(b, t, { width: 800, height: 500 });
      await p.goto(`http://127.0.0.1:${port}/preview.html?clock=manual`);
      await p.waitForFunction(() => (window as unknown as { __icathosAssets?: { ready: boolean } }).__icathosAssets?.ready === true, null, { timeout: 60_000 });
      const png = await captureScreenshot(p, t);
      if (png.length < 1000) throw new Error('empty capture');
      await p.close();
    },
  },
  {
    name: 'screen capture is blocked inside the page (inspected, never called)',
    expect: 'pass',
    run: async (b, port) => {
      const t = previewTarget(port, 'preview.html');
      const p = await openForCapture(b, t, { width: 400, height: 300 });
      await p.goto(`http://127.0.0.1:${port}/preview.html?clock=manual`);
      await assertOnTarget(p, t);
      await p.close();
    },
  },
  {
    name: 'another page on the same server: refused',
    expect: 'refuse',
    run: async (b, port) => {
      const t = previewTarget(port, 'preview.html');
      const p = await openForCapture(b, t, { width: 400, height: 300 });
      // Load the preview, then move the page to another path on the same origin (as a link or a redirect would).
      await p.goto(`http://127.0.0.1:${port}/preview.html?clock=manual`);
      await p.evaluate(() => history.pushState({}, '', '/other-page.html'));
      try {
        await captureScreenshot(p, t);
      } finally {
        await p.close();
      }
    },
  },
  {
    name: 'a blank tab (not the preview): refused',
    expect: 'refuse',
    run: async (b, port) => {
      const t = previewTarget(port, 'preview.html');
      const p = await openForCapture(b, t, { width: 400, height: 300 });
      try {
        await captureScreenshot(p, t);
      } finally {
        await p.close();
      }
    },
  },
  {
    name: 'the encoder page is accepted only while blank',
    expect: 'pass',
    run: async (b) => {
      const p = await openBlank(b, { width: 320, height: 200 });
      await p.close();
    },
  },
  {
    name: 'a launch with a screen-capture switch: refused before Chrome starts',
    expect: 'refuse',
    run: async () => checkLaunch({ headless: true, args: [...ARGS, '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen'] }),
  },
  {
    name: 'a headed launch: refused before Chrome starts',
    expect: 'refuse',
    run: async () => checkLaunch({ headless: false, args: ARGS }),
  },
  {
    name: 'a target off this machine: refused',
    expect: 'refuse',
    run: async () => void previewTarget(Number.NaN, 'preview.html'),
  },
];

const port = Number(process.argv[2] ?? 4827);
const server = await preview({ configFile: resolve(import.meta.dirname, '../vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
const browser = await launchForCapture(chromium, { executablePath: CHROME, headless: true, args: ARGS });
let failed = 0;
try {
  for (const c of CASES) {
    let outcome: 'pass' | 'refuse';
    let note = '';
    try {
      await c.run(browser, port);
      outcome = 'pass';
    } catch (e) {
      if (!(e instanceof CaptureRefused)) {
        outcome = 'pass';
        note = `unexpected error: ${String(e)}`;
        failed++;
      } else {
        outcome = 'refuse';
        note = e.message;
      }
    }
    const ok = outcome === c.expect && !note.startsWith('unexpected');
    if (!ok && !note.startsWith('unexpected')) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}${note ? `  (${note})` : ''}`);
  }
} finally {
  await browser.close();
  await new Promise<void>((done) => server.httpServer.close(() => done()));
}
console.log(failed ? `${failed} case(s) failed` : 'all cases behaved');
process.exit(failed ? 1 : 0);
