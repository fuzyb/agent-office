// A short recording of the built renderer: units walking and states changing.
//
//   npx vite build --config icathos/scene/vite.config.ts
//   node --import tsx icathos/tests/scene/record.ts <out.webm> [port] [seconds] [query] [hours, e.g. 6-30]
//
// Deterministic and page-only: it serves the build with `vite preview` on a unique port (default 4793),
// steps the manual clock 1/15 s at a time, and takes a screenshot of the page at each step (nothing outside
// the page can ever be captured: no screen or tab capture). It then plays those frames, at 15 fps, into a
// canvas in a blank page and records that canvas with MediaRecorder (VP9 WebM). No ffmpeg needed. The
// server is stopped when done.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { assertAppPage, assertBlankRecorderPage, launchForCapture, openAppPage, openBlankRecorderPage } from './capture-guard.js';
import { parseHours } from './hours-arg.js';

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FPS = 15;

/**
 * `hours`, when given, sweeps the time of day from the first hour to the second across the recording (the map's
 * setHour test hook; hours past 24 wrap), so a short recording shows a whole day on the owner's clock.
 */
export async function record(out: string, port: number, seconds: number, query = '', size = { width: 1366, height: 768 }, select?: { at: number; id: string }[], hours?: [number, number]): Promise<number> {
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../scene/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const app = `http://127.0.0.1:${port}`;
  const browser = await launchForCapture(chromium, CHROME); // headless, fixed flags (capture-guard.ts)
  try {
    // 1. the frames, one screenshot per 1/15 s of fixture time
    const page = await openAppPage(browser, app, `/?clock=manual&feed=fixture${query ? `&${query}` : ''}`, { viewport: size, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
    await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
    const frames: string[] = [];
    const picks = [...(select ?? [])].sort((a, b) => a.at - b.at);
    const total = seconds * FPS;
    for (let n = 0; n < total; n++) {
      if (hours) await page.evaluate((h) => window.__icathos!.setHour(h % 24), hours[0] + ((hours[1] - hours[0]) * n) / Math.max(1, total - 1));
      await page.evaluate((ms) => window.__icathos!.advance(ms), 1000 / FPS);
      while (picks.length && picks[0].at * 1000 <= ((n + 1) * 1000) / FPS) await page.evaluate((id) => window.__icathos!.select(id), picks.shift()!.id);
      await assertAppPage(page, app); // refuse to capture anything but the app page
      frames.push((await page.screenshot({ type: 'jpeg', quality: 82 })).toString('base64'));
    }
    await page.close();

    // 2. play them into a canvas at 15 fps and record it
    const rec = await openBlankRecorderPage(browser, { viewport: size });
    await rec.setContent(`<canvas id="c" width="${size.width}" height="${size.height}"></canvas>`);
    await assertBlankRecorderPage(rec); // a blank page holding only its own canvas
    await rec.evaluate(() => {
      (window as unknown as { __frames: ImageBitmap[] }).__frames = [];
    });
    for (let i = 0; i < frames.length; i += 30) {
      await rec.evaluate(async (chunk) => {
        const store = (window as unknown as { __frames: ImageBitmap[] }).__frames;
        for (const b64 of chunk) store.push(await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob()));
      }, frames.slice(i, i + 30));
    }
    const b64 = await rec.evaluate(async (fps) => {
      const frames = (window as unknown as { __frames: ImageBitmap[] }).__frames;
      const canvas = document.getElementById('c') as HTMLCanvasElement;
      const g = canvas.getContext('2d')!;
      g.drawImage(frames[0], 0, 0);
      const stream = canvas.captureStream(fps);
      const mr = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 3_000_000 });
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => chunks.push(e.data);
      mr.start(1000);
      const t0 = performance.now();
      for (let n = 0; n < frames.length; n++) {
        g.drawImage(frames[n], 0, 0);
        const wait = t0 + ((n + 1) * 1000) / fps - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      await new Promise<void>((done) => {
        mr.onstop = () => done();
        mr.stop();
      });
      const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    }, FPS);
    const bytes = Buffer.from(b64, 'base64');
    writeFileSync(out, bytes);
    return bytes.length;
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.httpServer.close(() => done()));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node --import tsx icathos/tests/scene/record.ts <out.webm> [port] [seconds] [query] [hours, e.g. 12-36]');
  const hours = parseHours(process.argv[6]); // throws on a malformed sweep instead of silently recording a plain day
  const n = await record(
    resolve(out),
    Number(process.argv[3] ?? 4793),
    Number(process.argv[4] ?? 27),
    process.argv[5] ?? '',
    undefined,
    [
      { at: 5, id: 'fx-builder' },
      { at: 7.5, id: 'fx-reviewer' },
      { at: 21.5, id: 'fx-reviewer-k' },
    ],
    hours,
  );
  console.log(`wrote ${out} (${(n / 1e6).toFixed(1)} MB)`);
}
