// The capture guard (owner's ask, 7321946495): screenshots and recordings may only ever capture the app's own
// page, in a headless browser this script launched. Never the desktop, a window, a tab picker or another page.
//
// - launchForCapture(): headless only, with a fixed set of flags; any screen- or tab-capture flag is refused.
// - openAppPage(): before the page loads, screen and camera capture APIs are disabled inside it.
// - assertAppPage(): before EVERY screenshot, the page must be the app on its own loopback origin
//   (http://127.0.0.1:<port>) in headless Chrome; otherwise the run aborts.
// - assertBlankRecorderPage(): the recorder's second page (which plays frames into a canvas) must be a blank
//   page holding nothing but that canvas.
import type { Browser, BrowserType, Page } from 'playwright-core';

/** The only flags a capture browser is launched with. */
export const CAPTURE_ARGS: readonly string[] = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--font-render-hinting=none'];

/** Flags that could capture anything outside the page; a capture run refuses to start with any of them. */
const FORBIDDEN_FLAGS = /desktop-?capture|tab-?capture|fake-ui-for-media-stream|auto-accept-this-tab|auto-select|use-fake-device|screen-?capture|display-?media/i;

/** Why a capture target is refused, or null when it is the app page. Pure, tested. */
export function captureRefusal(pageUrl: string, appOrigin: string, userAgent: string): string | null {
  let page: URL;
  let app: URL;
  try {
    page = new URL(pageUrl);
    app = new URL(appOrigin);
  } catch {
    return `not a URL: ${pageUrl}`;
  }
  if (app.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(app.hostname)) return `the app origin must be a loopback http origin, not ${appOrigin}`;
  if (page.origin !== app.origin) return `the page is ${page.origin || page.protocol}, not the app (${app.origin})`;
  if (!/HeadlessChrome/.test(userAgent)) return 'the browser is not headless Chrome';
  return null;
}

export function checkLaunchArgs(args: readonly string[]): void {
  const bad = args.filter((a) => FORBIDDEN_FLAGS.test(a));
  if (bad.length) throw new Error(`capture guard: refusing to launch with ${bad.join(' ')}`);
}

export async function launchForCapture(chromium: BrowserType, executablePath: string): Promise<Browser> {
  checkLaunchArgs(CAPTURE_ARGS);
  return chromium.launch({ executablePath, headless: true, args: [...CAPTURE_ARGS] });
}

/** Disable every capture API inside a page before any of its scripts run. */
async function disableCaptureApis(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const refuse = () => Promise.reject(new DOMException('capture is disabled on this page', 'NotAllowedError'));
    const md = navigator.mediaDevices as unknown as Record<string, unknown> | undefined;
    if (md) {
      for (const k of ['getDisplayMedia', 'getUserMedia']) Object.defineProperty(md, k, { value: refuse, configurable: false });
    }
  });
}

/** Open the app page on its loopback origin and check it is what will be captured. */
export async function openAppPage(browser: Browser, appOrigin: string, path: string, options: Parameters<Browser['newPage']>[0] = {}): Promise<Page> {
  const page = await browser.newPage(options);
  await disableCaptureApis(page);
  await page.goto(new URL(path, appOrigin).href);
  await assertAppPage(page, appOrigin);
  return page;
}

/** Abort unless this page is the app, on its own origin, in headless Chrome. Call before every capture. */
export async function assertAppPage(page: Page, appOrigin: string): Promise<void> {
  const ua = await page.evaluate(() => navigator.userAgent);
  const why = captureRefusal(page.url(), appOrigin, ua);
  if (why) throw new Error(`capture guard: refusing to capture (${why})`);
}

/** The recorder's playback page: blank, holding only its own canvas, with capture APIs disabled. */
export async function openBlankRecorderPage(browser: Browser, options: Parameters<Browser['newPage']>[0] = {}): Promise<Page> {
  const page = await browser.newPage(options);
  await disableCaptureApis(page);
  return page;
}

export async function assertBlankRecorderPage(page: Page): Promise<void> {
  const ok = page.url() === 'about:blank' && (await page.evaluate(() => document.body.children.length === 1 && document.body.firstElementChild?.tagName === 'CANVAS'));
  if (!ok) throw new Error('capture guard: the recorder page must be a blank page holding only its canvas');
}
