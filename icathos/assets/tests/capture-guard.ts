// The recorder guard (owner ask, fuzyb/ai-operations-hq#26 7321946495): every screenshot and recording this
// desk makes must be of the preview page and nothing else. A desktop or tab capture once picked up Sky's inbox
// (7320662376), so the capture scripts go through this module, which refuses to run otherwise:
//
// - the browser must be launched headless, with no screen-capture flags (checkLaunch / launchForCapture);
// - the target must be a page this desk serves on loopback: http://127.0.0.1:<port>/<page>.html (checkTarget);
// - before every capture, both the driver's URL and the page's own location must be exactly that page, in a
//   headless context, with no frames (assertOnTarget);
// - screen capture is switched off inside every page (getDisplayMedia and getUserMedia reject);
// - the only capture call is page.screenshot(), which renders the page itself, never the screen;
// - the recorder's encoder is a blank page that only ever sees frames captureScreenshot() returned, and a
//   comparison may only be composed in a blank page from data: images (assertBlankPage / assertComposition).
//
// Any failure throws CaptureRefused before a single pixel is taken.
import type { Browser, BrowserType, LaunchOptions, Page } from 'playwright-core';

export class CaptureRefused extends Error {
  constructor(reason: string) {
    super(`capture refused: ${reason}`);
    this.name = 'CaptureRefused';
  }
}

/** Chrome switches that let a page capture the screen, a window or a tab without asking. */
const FORBIDDEN_FLAGS: readonly RegExp[] = [
  /^--use-fake-ui-for-media-stream/,
  /^--auto-select-desktop-capture-source/,
  /^--auto-select-tab-capture-source-by-title/,
  /^--auto-accept-this-tab-capture/,
  /^--auto-accept-camera-and-microphone-capture/,
  /^--enable-usermedia-screen-capturing/,
  /^--allow-http-screen-capture/,
  /^--use-fake-device-for-media-stream/,
  /^--headless=(false|0)$/,
];

/** Refuses a launch that isn't headless or that carries a screen-capture switch. */
export function checkLaunch(opts: LaunchOptions): void {
  if (opts.headless !== true) throw new CaptureRefused('the browser must be launched with headless: true');
  for (const a of opts.args ?? []) if (FORBIDDEN_FLAGS.some((r) => r.test(a))) throw new CaptureRefused(`launch switch ${a} can capture the screen`);
}

/** Launches the capture browser, only after checkLaunch() passes. */
export async function launchForCapture(type: BrowserType, opts: LaunchOptions): Promise<Browser> {
  checkLaunch(opts);
  return type.launch(opts);
}

/** A capture target: one origin on loopback and the exact page paths allowed on it. */
export interface CaptureTarget {
  origin: string;
  paths: readonly string[];
}

/** The target for one of this desk's preview pages served by `vite preview` on `port`. */
export function previewTarget(port: number, ...pages: string[]): CaptureTarget {
  const t = { origin: `http://127.0.0.1:${port}`, paths: pages.map((p) => `/${p.replace(/^\//, '')}`) };
  checkTarget(t);
  return t;
}

/** Refuses a target that isn't a loopback http origin with explicit .html pages. */
export function checkTarget(t: CaptureTarget): void {
  let u: URL;
  try {
    u = new URL(t.origin);
  } catch {
    throw new CaptureRefused(`target origin ${t.origin} is not a URL`);
  }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !u.port || u.origin !== t.origin) {
    throw new CaptureRefused(`target ${t.origin} is not a page this desk serves on 127.0.0.1`);
  }
  if (!t.paths.length || t.paths.some((p) => !/^\/[\w-]+\.html$/.test(p))) {
    throw new CaptureRefused(`target paths ${JSON.stringify(t.paths)} must be explicit preview pages (/<name>.html)`);
  }
}

/**
 * Runs in every page before its own scripts: no screen, window, tab, camera or microphone capture. Plain
 * JavaScript in a string, not a compiled function: a TypeScript runner can wrap named functions in helpers
 * (tsx's __name) that don't exist inside the page, and the block would silently never be installed.
 */
export const BLOCK_SCREEN_CAPTURE = `(() => {
  const md = navigator.mediaDevices;
  if (!md) return;
  for (const name of ['getDisplayMedia', 'getUserMedia']) {
    Object.defineProperty(md, name, {
      value: function refuse() { return Promise.reject(new DOMException('blocked by the capture guard', 'NotAllowedError')); },
      writable: false,
      configurable: false,
    });
  }
})();`;

/** A new page for capturing `target`, with screen capture switched off inside it. */
export async function openForCapture(browser: Browser, target: CaptureTarget, viewport: { width: number; height: number }): Promise<Page> {
  checkTarget(target);
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.addInitScript({ content: BLOCK_SCREEN_CAPTURE });
  return page;
}

/** What the page says about itself, from inside it. */
interface PageFacts {
  href: string;
  origin: string;
  path: string;
  userAgent: string;
  frames: number;
  displayMediaBlocked: boolean;
}

async function facts(page: Page): Promise<PageFacts> {
  return page.evaluate(() => {
    // Never call getDisplayMedia to test it: if the block had failed, the test itself would capture the screen.
    // Look at the function instead: it must be the guard's refusal, locked in place.
    const md = navigator.mediaDevices as MediaDevices | undefined;
    let displayMediaBlocked = true;
    if (md) {
      const d = Object.getOwnPropertyDescriptor(md, 'getDisplayMedia');
      displayMediaBlocked = !!d && d.writable === false && d.configurable === false && String(d.value).includes('blocked by the capture guard');
    }
    return { href: location.href, origin: location.origin, path: location.pathname, userAgent: navigator.userAgent, frames: window.frames.length, displayMediaBlocked };
  });
}

/** Refuses unless the page is exactly the target, headless, frameless, with screen capture switched off. */
export async function assertOnTarget(page: Page, target: CaptureTarget): Promise<void> {
  checkTarget(target);
  let u: URL;
  try {
    u = new URL(page.url());
  } catch {
    throw new CaptureRefused(`the page's URL ${page.url()} is not a URL`);
  }
  if (u.origin !== target.origin || !target.paths.includes(u.pathname)) throw new CaptureRefused(`the page is ${page.url()}, not the preview (${target.origin}${target.paths.join(', ')})`);
  const f = await facts(page);
  if (f.origin !== target.origin || !target.paths.includes(f.path)) throw new CaptureRefused(`the page reports ${f.href}, not the preview`);
  if (!/HeadlessChrome/.test(f.userAgent)) throw new CaptureRefused('the page is not in a headless browser context');
  if (f.frames !== 0) throw new CaptureRefused(`the page holds ${f.frames} frame(s); only the preview itself may be captured`);
  if (!f.displayMediaBlocked) throw new CaptureRefused('screen capture is not blocked in the page');
}

/** The only way to take a picture: checks the target, then renders the page itself (never the screen). */
export async function captureScreenshot(page: Page, target: CaptureTarget, opts: { path?: string; type?: 'png' | 'jpeg'; quality?: number } = {}): Promise<Buffer> {
  await assertOnTarget(page, target);
  return page.screenshot({ ...opts, fullPage: false, animations: 'allow' });
}

/** Refuses unless the page is about:blank in a headless context (the recorder's encoder page). */
export async function assertBlankPage(page: Page): Promise<void> {
  if (page.url() !== 'about:blank') throw new CaptureRefused(`the encoder page is ${page.url()}, not about:blank`);
  const f = await page.evaluate(() => ({ href: location.href, userAgent: navigator.userAgent, frames: window.frames.length }));
  if (f.href !== 'about:blank' || !/HeadlessChrome/.test(f.userAgent) || f.frames !== 0) throw new CaptureRefused('the encoder page is not a blank headless page');
}

/** A blank page for encoding frames or composing a comparison, with screen capture switched off. */
export async function openBlank(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.addInitScript({ content: BLOCK_SCREEN_CAPTURE });
  await page.goto('about:blank');
  await assertBlankPage(page);
  return page;
}

/** Refuses a composed comparison unless it is a blank page whose every image is a data: image passed in. */
export async function assertComposition(page: Page): Promise<void> {
  await assertBlankPage(page);
  const sources = await page.evaluate(() => {
    const out: string[] = [];
    document.querySelectorAll('img').forEach((i) => out.push(i.getAttribute('src') ?? ''));
    document.querySelectorAll<HTMLElement>('*').forEach((e) => {
      const bg = getComputedStyle(e).backgroundImage;
      for (const m of bg.matchAll(/url\("?([^")]+)"?\)/g)) out.push(m[1]);
    });
    if (document.querySelector('iframe, frame, object, embed, video, canvas')) out.push('embedded content');
    return out;
  });
  const bad = sources.filter((s) => !s.startsWith('data:image/'));
  if (bad.length) throw new CaptureRefused(`the comparison page loads ${bad.slice(0, 3).join(', ')}; only data: images are allowed`);
}

/** Takes a composed comparison's picture after assertComposition(). */
export async function captureComposition(page: Page, path: string): Promise<void> {
  await assertComposition(page);
  await page.screenshot({ path, fullPage: false });
}
