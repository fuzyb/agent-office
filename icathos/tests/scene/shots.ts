// Deterministic headless screenshots of the built renderer (icathos/dist/renderer).
//
//   npx vite build --config icathos/scene/vite.config.ts
//   node --import tsx icathos/tests/scene/shots.ts <out-dir> [port]
//
// Serves the build with `vite preview` on a unique port (default 4791), opens it in headless Chrome through
// playwright-core with the clock on manual and software WebGL (SwiftShader, so a run looks the same on any
// machine), takes each shot at fixed times, and stops the server. Set ICATHOS_CHROME to the browser to use.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

export interface Shot {
  name: string;
  width: number;
  height: number;
  /** Query string for the page (clock=manual is added). */
  query?: string;
  /** Manual-clock milliseconds to run before the shot. */
  at: number;
  /** Optional page script to run once ready, before advancing. */
  before?: string;
}

export const SHOTS: Shot[] = [
  { name: 'citadel-1920x1080', width: 1920, height: 1080, at: 2000 },
  { name: 'citadel-1440x900', width: 1440, height: 900, at: 2000 },
  { name: 'citadel-1366x768', width: 1366, height: 768, at: 2000 },
  { name: 'citadel-1366x768-reduced-motion', width: 1366, height: 768, at: 2000, query: 'motion=reduced' },
];

const CHROME = process.env.ICATHOS_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

export async function takeShots(out: string, port: number, shots: Shot[]): Promise<Record<string, unknown>> {
  mkdirSync(out, { recursive: true });
  const server = await preview({ configFile: resolve(import.meta.dirname, '../../scene/vite.config.ts'), preview: { port, strictPort: true, host: '127.0.0.1' } });
  const results: Record<string, unknown> = {};
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--font-render-hinting=none'],
  });
  try {
    for (const s of shots) {
      const page = await browser.newPage({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 1 });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.goto(`http://127.0.0.1:${port}/?clock=manual${s.query ? `&${s.query}` : ''}`);
      await page.waitForFunction(() => window.__icathos?.ready === true, null, { timeout: 60_000 });
      if (s.before) await page.evaluate(s.before);
      await page.evaluate((ms) => window.__icathos!.advance(ms), s.at);
      await page.screenshot({ path: resolve(out, `${s.name}.png`) });
      results[s.name] = { stats: await page.evaluate(() => window.__icathos!.stats()), errors };
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.httpServer.close(() => done()));
  }
  writeFileSync(resolve(out, 'results.json'), JSON.stringify(results, null, 2));
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node --import tsx icathos/tests/scene/shots.ts <out-dir> [port]');
  const port = Number(process.argv[3] ?? 4791);
  console.log(JSON.stringify(await takeShots(resolve(out), port, SHOTS), null, 2));
}
