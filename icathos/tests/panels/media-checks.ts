// Browser checks for inline media and the media viewer (Stage 3, handoff item 6), run by shots.ts
// against the preview build. Every capture goes through shots.ts's guarded `shoot` / `snap`.
//
// The preview's media references are fuzyb/agent-office#40's fixture, where no file is served
// (`url: null`). To check zoom on a real image, one test reference with a same-origin
// /api/icathos/media/<id> path is added through the preview's fixture driver, and Playwright answers
// that one request with a PNG of this preview page itself (taken through the guard), labelled as a
// fixture test image. Nothing else is served, and an off-origin URL is never requested.
import type { Browser, Page } from 'playwright-core';

type Check = (ok: boolean, what: string) => void;
type Open = (page: Page, query?: string) => Promise<void>;
type Shoot = (page: Page, name: string) => Promise<void>;
type Snap = (page: Page) => Promise<Buffer>;

const READ = `(() => {
  const t = (el) => (el ? el.innerText.replace(/\\s+/g, ' ').trim() : null);
  const v = document.querySelector('[data-icathos-viewer]');
  const img = v.querySelector('.icp-viewer-img');
  const z = (c) => { const b = v.querySelector(c); return { disabled: b.disabled, title: b.title }; };
  return {
    strip: t(document.querySelector('.icp-media')),
    stripState: document.querySelector('.icp-media').dataset.media,
    tiles: [...document.querySelectorAll('.icp-tile')].map((b) => b.dataset.mediaId),
    thumbs: [...document.querySelectorAll('.icp-tile img')].map((i) => i.getAttribute('src')),
    open: !v.hidden,
    title: t(v.querySelector('.icp-viewer-title')),
    caption: t(v.querySelector('.icp-viewer-cap')),
    stage: t(v.querySelector('.icp-viewer-stage')),
    zoomText: t(v.querySelector('.icp-zoom-text')),
    zoomIn: z('.icp-zoom-in'), zoomOut: z('.icp-zoom-out'), fit: z('.icp-zoom-fit'),
    img: img ? { natural: img.naturalWidth, width: Math.round(img.getBoundingClientRect().width), complete: img.complete } : null,
    focus: document.activeElement ? (document.activeElement.dataset.mediaId || document.activeElement.className) : null,
  };
})()`;

interface Read {
  strip: string; stripState: string; tiles: string[]; thumbs: string[]; open: boolean; title: string; caption: string; stage: string; zoomText: string;
  zoomIn: { disabled: boolean; title: string }; zoomOut: { disabled: boolean; title: string }; fit: { disabled: boolean; title: string };
  img: { natural: number; width: number; complete: boolean } | null; focus: string | null;
}
const read = (page: Page) => page.evaluate(READ) as Promise<Read>;

const NOT_SERVED = "The office doesn't serve this file yet, so only its reference is shown.";
const ZOOM_NEEDS_FILE = "Nothing to zoom: the office doesn't serve this file yet.";

export async function mediaChecks(browser: Browser, open: Open, shoot: Shoot, snap: Snap, check: Check, results: Record<string, unknown>): Promise<void> {
  // 1. Builder 2's references: before and after, oldest first, neither file served.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await open(page);
    const s = await read(page);
    results.mediaStrip = s;
    check(s.stripState === 'tiles' && JSON.stringify(s.tiles) === JSON.stringify(['fx-media-1', 'fx-media-2']), `the unit card shows Builder 2's media, oldest first: ${JSON.stringify(s.tiles)}`);
    check(
      s.strip === '▣ Citadel before the lighting pass Before · screenshot · 11:00 AM · not served yet ▣ Citadel after the lighting pass After · screenshot · 12:20 PM · not served yet',
      `media tiles say what they are and that the file isn't served: ${s.strip}`,
    );
    // The viewer: the reference, "not served yet", zoom disabled with its reason; Next; Escape returns focus.
    await page.click('.icp-tile[data-media-id="fx-media-1"]');
    const v = await read(page);
    check(v.open && v.title === 'Citadel before the lighting pass' && v.caption === 'Before · screenshot · 11:00 AM · 1 of 2', `viewer: ${v.title} / ${v.caption}`);
    check(v.stage === `▣ ${NOT_SERVED}` && v.zoomIn.disabled && v.zoomIn.title === ZOOM_NEEDS_FILE && v.fit.disabled, `no file: zoom disabled with its reason (${v.stage} / ${v.zoomIn.title})`);
    check(v.focus?.includes('icp-vclose') === true, `focus moves into the viewer (${v.focus})`);
    await shoot(page, 'media-viewer-not-served-1440x900');
    await page.click('.icp-vnext');
    const n = await read(page);
    check(n.title === 'Citadel after the lighting pass' && n.caption === 'After · screenshot · 12:20 PM · 2 of 2', `Next shows the after file: ${n.caption}`);
    await page.keyboard.press('Escape');
    const c = await read(page);
    check(!c.open && c.focus === 'fx-media-1', `Escape closes the viewer and focus returns to its tile (${c.focus})`);
    // The Designer's recording.
    await page.evaluate("window.__icathosPanels.select('fx-designer')");
    const d = await read(page);
    check(JSON.stringify(d.tiles) === JSON.stringify(['fx-media-3']) && /Evidence · recording · 11:52 AM · not served yet/.test(d.strip), `the Designer's recording: ${d.strip}`);
    await page.close();
  }

  // 2. A served screenshot: a thumbnail, then the viewer at Fit; zoom in, 100%, zoom out with the keyboard,
  //    Fit; an off-origin URL is never loaded.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await open(page);
    const png = await snap(page); // a page-only screenshot of this preview, through the guard
    const requested: string[] = [];
    page.on('request', (r) => requested.push(r.url()));
    await page.route('**/api/icathos/media/fx-test-shot', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }));
    await page.evaluate(`window.__icathosPanels.addMedia({ id: 'fx-test-shot', kind: 'image', title: 'FIXTURE test image (this preview)', taskId: 'fx-t2', workerId: 'fx-builder', role: 'evidence', url: '/api/icathos/media/fx-test-shot', at: '2026-12-01T17:25:00.000Z' })`);
    await page.evaluate(`window.__icathosPanels.addMedia({ id: 'fx-offsite', kind: 'image', title: 'An off-origin reference', taskId: 'fx-t2', workerId: 'fx-builder', role: 'evidence', url: 'https://example.com/x.png', at: '2026-12-01T17:26:00.000Z' })`);
    await page.waitForFunction(() => (document.querySelector('.icp-tile img') as HTMLImageElement | null)?.complete === true);
    const s = await read(page);
    check(JSON.stringify(s.thumbs) === JSON.stringify(['/api/icathos/media/fx-test-shot']), `only the same-origin file gets a thumbnail: ${JSON.stringify(s.thumbs)}`);
    check(/An off-origin reference Evidence · screenshot · 12:26 PM · not served yet/.test(s.strip), 'an off-origin URL reads "not served yet"');
    await page.click('.icp-tile[data-media-id="fx-test-shot"]');
    await page.waitForFunction(() => !(document.querySelector('.icp-zoom-in') as HTMLButtonElement).disabled);
    const fit = await read(page);
    check(fit.img !== null && fit.img.natural === 1440 && fit.img.width < 1440 && /\(fit\)$/.test(fit.zoomText) && !fit.zoomIn.disabled, `the file opens at Fit (${fit.zoomText}, ${fit.img?.width}px)`);
    await shoot(page, 'media-viewer-fit-1440x900');
    await page.click('.icp-zoom-100');
    const full = await read(page);
    check(full.zoomText === '100%' && full.img?.width === 1440, `100% shows it at its own size (${full.zoomText}, ${full.img?.width}px)`);
    await page.click('.icp-zoom-in');
    const zin = await read(page);
    check(zin.zoomText === '150%' && zin.img?.width === 2160, `zoom in: ${zin.zoomText}, ${zin.img?.width}px`);
    await shoot(page, 'media-viewer-zoomed-1440x900');
    await page.focus('.icp-viewer-stage');
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    const zout = await read(page);
    check(zout.zoomText === '75%' && zout.img?.width === 1080, `the keyboard zooms out: ${zout.zoomText}`);
    await page.keyboard.press('0');
    const back = await read(page);
    check(/\(fit\)$/.test(back.zoomText), `0 fits it again (${back.zoomText})`);
    check(!requested.some((u) => u.includes('example.com')), `no request left the app's origin: ${requested.filter((u) => !u.startsWith('http://127.0.0.1')).join(', ')}`);
    await page.keyboard.press('Escape');
    await page.close();
  }

  // 3. No media source: the card says screenshots and recordings are not in the feed yet.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'media=none');
    const s = await read(page);
    check(s.stripState === 'not-in-feed' && s.strip === 'Screenshots and recordings are not in the feed yet', `no media source: ${s.strip}`);
    await page.close();
  }
}
