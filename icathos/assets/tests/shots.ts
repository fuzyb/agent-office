// Deterministic headless screenshots, and a turntable recording, of the built preview page.
//
//   npx vite build --config icathos/assets/vite.config.ts
//   node --import tsx icathos/assets/tests/shots.ts <out-dir> [port] [--record]
//
// Serves icathos/dist/assets-preview with `vite preview` on a unique port (default 4796), opens it in headless
// Chrome through playwright-core (already in the repo) with the clock on manual and software WebGL
// (SwiftShader, so a run looks the same on any machine), and stops the server afterwards. With --record it
// also writes turntable.webm: frames stepped on the manual clock, encoded in the browser by MediaRecorder, so
// no encoder is installed. Set ICATHOS_CHROME to the browser to use.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { assertOnTarget, captureScreenshot, launchForCapture, openBlank, openForCapture, previewTarget } from './capture-guard.js';

/** The one page this script may capture; the guard refuses anything else (capture-guard.ts). */
const PAGE = 'preview.html';
import { preview } from 'vite';

export interface Shot {
  name: string;
  width: number;
  height: number;
  /** Extra query (clock=manual is always added). */
  query?: string;
  /** Manual-clock milliseconds before the shot. */
  at: number;
}

export const SHOTS: Shot[] = [
  { name: 'assets-1920x1080-iso', width: 1920, height: 1080, at: 0, query: 'spin=0' },
  { name: 'assets-1920x1080-turned', width: 1920, height: 1080, at: 2600 },
  { name: 'assets-1366x768-iso', width: 1366, height: 768, at: 0, query: 'spin=0' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function open(browser: Browser, port: number, width: number, height: number, query: string) {
  const target = previewTarget(port, PAGE);
  const page = await openForCapture(browser, target, { width, height });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/preview.html?clock=manual${query ? `&${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosAssets?.ready === true, null, { timeout: 60_000 });
  await assertOnTarget(page, target); // refuse early, before any frame
  return { page, errors, target };
}

/** Steps the turntable on the manual clock, screenshots each frame, and encodes them as WebM in the page. */
async function record(browser: Browser, port: number, out: string): Promise<{ frames: number; bytes: number }> {
  const fps = 20;
  const frames = 120; // 6 s; at 1.05 rad/s that is one full turn
  const { page, target } = await open(browser, port, 1280, 720, 'speed=1.0472');
  const shots: string[] = [];
  for (let f = 0; f < frames; f++) {
    if (f) await page.evaluate((ms) => window.__icathosAssets!.advance(ms), 1000 / fps);
    else await page.evaluate(() => window.__icathosAssets!.advance(0));
    shots.push((await captureScreenshot(page, target, { type: 'jpeg', quality: 88 })).toString('base64'));
  }
  await page.close();
  // The encoder is a blank page that only ever sees the frames captured above.
  const enc = await openBlank(browser, { width: 1280, height: 720 });
  const b64 = await enc.evaluate(
    async ({ shots, fps }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d')!;
      const stream = canvas.captureStream(0);
      const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame: () => void };
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 6_000_000 });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      const done = new Promise<void>((ok) => (rec.onstop = () => ok()));
      rec.start();
      for (const s of shots) {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${s}`;
        await img.decode();
        ctx.drawImage(img, 0, 0);
        track.requestFrame();
        await new Promise((ok) => setTimeout(ok, 1000 / fps));
      }
      rec.stop();
      await done;
      const buf = await new Blob(chunks, { type: 'video/webm' }).arrayBuffer();
      let bin = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    { shots, fps },
  );
  await enc.close();
  const data = Buffer.from(b64, 'base64');
  writeFileSync(resolve(out, 'turntable.webm'), data);
  return { frames, bytes: data.length };
}

export async function takeShots(out: string, port: number, shots: Shot[], withRecording: boolean): Promise<Record<string, unknown>> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const results: Record<string, unknown> = {};
  const browser = await launchForCapture(chromium, {
    executablePath: CHROME,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--font-render-hinting=none'],
  });
  try {
    for (const s of shots) {
      const { page, errors, target } = await open(browser, port, s.width, s.height, s.query ?? '');
      await page.evaluate((ms) => window.__icathosAssets!.advance(ms), s.at);
      await captureScreenshot(page, target, { path: resolve(out, `${s.name}.png`) });
      results[s.name] = { stats: await page.evaluate(() => window.__icathosAssets!.stats()), errors };
      await page.close();
    }
    if (withRecording) results.recording = await record(browser, port, out);
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.httpServer.close(() => done()));
  }
  writeFileSync(resolve(out, 'results.json'), JSON.stringify(results, null, 2));
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const out = args[0];
  if (!out) throw new Error('usage: node --import tsx icathos/assets/tests/shots.ts <out-dir> [port] [--record]');
  const port = Number(args[1] ?? 4796);
  console.log(JSON.stringify(await takeShots(resolve(out), port, SHOTS, process.argv.includes('--record')), null, 2));
}
