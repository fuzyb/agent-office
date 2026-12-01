// Deterministic headless screenshots and a turntable recording of preview-units.html.
//
//   node --import tsx icathos/assets/tests/shots-units.ts <out-dir> [port] [--record]
//
// Builds the page itself through Vite's API with icathos/assets/vite.config.ts, overriding only the entry
// (preview-units.html) and the output folder (icathos/dist/assets-units), so no config file changes. Then serves
// it with `vite preview` on a unique port (default 4825), shoots it in headless Chrome (playwright-core, already
// in the repo) on the manual clock with software WebGL, and stops the server. --record also writes
// turntable.webm, encoded in the browser by MediaRecorder. Set ICATHOS_CHROME to the browser to use.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { assertOnTarget, captureScreenshot, launchForCapture, openBlank, openForCapture, previewTarget } from './capture-guard.js';

/** The one page this script may capture; the guard refuses anything else (capture-guard.ts). */
const PAGE = 'preview-units.html';
import { build, preview } from 'vite';

const here = import.meta.dirname;
const configFile = resolve(here, '../vite.config.ts');
const outDir = resolve(here, '../../dist/assets-units');
const entry = resolve(here, '../preview-units.html');
const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

export const SHOTS = [
  { name: 'units-1920x1080-iso', width: 1920, height: 1080, at: 1500, query: 'spin=0' },
  { name: 'units-1920x1080-turned', width: 1920, height: 1080, at: 2600, query: '' },
  { name: 'units-1366x768-iso', width: 1366, height: 768, at: 1500, query: 'spin=0' },
];

async function open(browser: Browser, port: number, width: number, height: number, query: string) {
  const target = previewTarget(port, PAGE);
  const page = await openForCapture(browser, target, { width, height });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/preview-units.html?clock=manual${query ? `&${query}` : ''}`);
  await page.waitForFunction(() => window.__icathosAssets?.ready === true, null, { timeout: 60_000 });
  await assertOnTarget(page, target); // refuse early, before any frame
  return { page, errors, target };
}

async function record(browser: Browser, port: number, out: string): Promise<{ frames: number; bytes: number }> {
  const fps = 20;
  const frames = 120;
  const { page, target } = await open(browser, port, 1280, 720, 'speed=1.0472');
  const shots: string[] = [];
  for (let f = 0; f < frames; f++) {
    await page.evaluate((ms) => window.__icathosAssets!.advance(ms), f ? 1000 / fps : 0);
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
      const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    { shots, fps },
  );
  await enc.close();
  const data = Buffer.from(b64, 'base64');
  writeFileSync(resolve(out, 'turntable-units.webm'), data);
  return { frames, bytes: data.length };
}

export async function takeShots(out: string, port: number, withRecording: boolean): Promise<Record<string, unknown>> {
  mkdirSync(out, { recursive: true });
  // A string entry replaces the config's own input (objects would merge with it).
  await build({ configFile, logLevel: 'warn', build: { outDir, rollupOptions: { input: entry } } });
  const server = await preview({ configFile, build: { outDir }, preview: { port, strictPort: true, host: '127.0.0.1' } });
  const results: Record<string, unknown> = {};
  const browser = await launchForCapture(chromium, {
    executablePath: CHROME,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--font-render-hinting=none'],
  });
  try {
    for (const s of SHOTS) {
      const { page, errors, target } = await open(browser, port, s.width, s.height, s.query);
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
  writeFileSync(resolve(out, 'results-units.json'), JSON.stringify(results, null, 2));
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!args[0]) throw new Error('usage: node --import tsx icathos/assets/tests/shots-units.ts <out-dir> [port] [--record]');
  console.log(JSON.stringify(await takeShots(resolve(args[0]), Number(args[1] ?? 4825), process.argv.includes('--record')), null, 2));
}
