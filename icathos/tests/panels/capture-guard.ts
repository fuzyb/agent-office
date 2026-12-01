// The recorder guard (the owner's ask, HQ #26 7321946495): a capture refuses to run unless its target
// is the app or preview page. Before every screenshot and around every recorded stretch it checks:
// - the browser is headless (the page's user agent says HeadlessChrome, and the page reports
//   navigator.webdriver), so no visible window and nothing of the desktop is in play;
// - the page's origin is exactly the preview server this run started, on a loopback host;
// - the page is the app page itself: its own marker element is present.
// Anything else throws CaptureRefused before a single pixel is taken, so a wrong target can never end
// up in a screenshot or a recording. Captures are page screenshots only (playwright's
// page.screenshot); nothing here can capture the screen, a window or a tab.
import type { Page } from 'playwright-core';
import { recorder, type Recorder } from './record.js';

export class CaptureRefused extends Error {
  constructor(reason: string) {
    super(`capture refused: ${reason}`);
    this.name = 'CaptureRefused';
  }
}

export interface CaptureTarget {
  /** The preview server's origin this run started, e.g. "http://127.0.0.1:4799". */
  origin: string;
  /** A CSS selector only the app page has, e.g. "[data-icathos-board]". */
  marker: string;
}

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;

/** Throws CaptureRefused unless `page` is the app page of `target`, in a headless browser. */
export async function assertCapturable(page: Page, target: CaptureTarget): Promise<void> {
  let url: URL;
  try {
    url = new URL(page.url());
  } catch {
    throw new CaptureRefused(`the page has no URL (${page.url()})`);
  }
  const expected = new URL(target.origin);
  if (!LOOPBACK.test(expected.hostname)) throw new CaptureRefused(`the target origin isn't a loopback preview server (${target.origin})`);
  if (url.origin !== expected.origin) throw new CaptureRefused(`the page is ${url.origin || url.protocol}, not the preview at ${expected.origin}`);
  const env = (await page.evaluate('({ ua: navigator.userAgent, webdriver: navigator.webdriver === true })')) as { ua: string; webdriver: boolean };
  if (!/HeadlessChrome/.test(env.ua) || !env.webdriver) throw new CaptureRefused('the browser is not a headless automation browser');
  if ((await page.$(target.marker)) === null) throw new CaptureRefused(`the app page's marker (${target.marker}) is missing`);
}

/** A page screenshot, taken only after the guard passes. */
export async function guardedScreenshot(page: Page, target: CaptureTarget, options: Parameters<Page['screenshot']>[0]): Promise<Buffer> {
  await assertCapturable(page, target);
  return page.screenshot(options);
}

/**
 * The page-frame recorder (record.ts), with the guard checked before and after every stretch of
 * frames. If the page ever stops being the app page, the run throws before the recording is saved.
 */
export function guardedRecorder(page: Page, target: CaptureTarget, fps = 10): Recorder {
  const rec = recorder(page, fps);
  return {
    async hold(ms) {
      await assertCapturable(page, target);
      await rec.hold(ms);
      await assertCapturable(page, target);
    },
    async save(browser, file) {
      await assertCapturable(page, target);
      return rec.save(browser, file);
    },
  };
}
