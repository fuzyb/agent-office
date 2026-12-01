// A short screen recording without ffmpeg or any download: capture frames as screenshots, then let
// Chrome's own MediaRecorder encode them into a WebM by drawing each frame onto a canvas.
import { writeFileSync } from 'node:fs';
import type { Browser, Page } from 'playwright-core';

export interface Recorder {
  /** Capture frames for `ms` at the recorder's frame rate. */
  hold(ms: number): Promise<void>;
  /** Encode the captured frames and write the WebM. Returns the number of frames. */
  save(browser: Browser, file: string): Promise<number>;
}

export function recorder(page: Page, fps = 10): Recorder {
  const frames: string[] = [];
  const step = 1000 / fps;
  return {
    async hold(ms) {
      const n = Math.max(1, Math.round(ms / step));
      for (let i = 0; i < n; i++) {
        const t0 = Date.now();
        frames.push((await page.screenshot({ type: 'jpeg', quality: 85 })).toString('base64'));
        const left = step - (Date.now() - t0);
        if (left > 0) await page.waitForTimeout(left);
      }
    },
    async save(browser, file) {
      const vp = page.viewportSize() ?? { width: 1366, height: 768 };
      const enc = await browser.newPage({ viewport: vp });
      await enc.setContent('<canvas></canvas>');
      // A string script, so no bundler helper names reach the page.
      const b64 = (await enc.evaluate(`(async ({ frames, fps, w, h }) => {
        const c = document.querySelector('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        const imgs = await Promise.all(frames.map((f) => new Promise((ok, bad) => {
          const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = 'data:image/jpeg;base64,' + f;
        })));
        g.drawImage(imgs[0], 0, 0);
        const stream = c.captureStream(0);
        const track = stream.getVideoTracks()[0];
        const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 4000000 });
        const chunks = [];
        rec.ondataavailable = (e) => chunks.push(e.data);
        const done = new Promise((ok) => (rec.onstop = ok));
        rec.start();
        for (const i of imgs) {
          g.drawImage(i, 0, 0);
          track.requestFrame();
          await new Promise((ok) => setTimeout(ok, 1000 / fps));
        }
        rec.stop();
        await done;
        const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
        let s = '';
        for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode(...buf.subarray(k, k + 0x8000));
        return btoa(s);
      })(${JSON.stringify({ frames, fps, w: vp.width, h: vp.height })})`)) as string;
      await enc.close();
      writeFileSync(file, Buffer.from(b64, 'base64'));
      return frames.length;
    },
  };
}
