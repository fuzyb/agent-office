// The Icathos brand (I8): Sky's app icon on every page and in a Windows .ico, the logo on the loading screen
// and in the Commander view's title. The files are made from Sky's supplied PNGs (see the I8 PR); this pins
// that they're all there, at the sizes they say, and wired in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const BRAND = path.join(root, 'src/client/public/assets/icathos-v1');
const png = (b: Buffer) => {
  assert.equal(b.readUInt32BE(0), 0x89504e47, 'a PNG');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), rgba: b[25] === 6 };
};

test('the app icon at every size, with room for transparent corners (RGBA)', () => {
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const p = png(readFileSync(path.join(BRAND, `icathos-${s}.png`)));
    assert.deepEqual([p.w, p.h, p.rgba], [s, s, true], `icathos-${s}.png`);
  }
  assert.deepEqual(Object.values(png(readFileSync(path.join(BRAND, 'apple-touch-icon.png')))).slice(0, 2), [180, 180]);
});

test('the Windows .ico has 16 to 256, and the favicon 16, 32 and 48, each entry a PNG of its size', () => {
  const ico = (f: string) => {
    const b = readFileSync(path.join(BRAND, f));
    assert.equal(b.readUInt16LE(2), 1, `${f} is an icon`);
    return Array.from({ length: b.readUInt16LE(4) }, (_, i) => {
      const e = 6 + i * 16;
      const size = b[e] || 256;
      const inner = png(b.subarray(b.readUInt32LE(e + 12), b.readUInt32LE(e + 12) + b.readUInt32LE(e + 8)));
      assert.deepEqual([inner.w, inner.h], [size, size], `${f}: entry ${size}`);
      return size;
    });
  };
  assert.deepEqual(ico('icathos.ico'), [16, 24, 32, 48, 64, 128, 256]);
  assert.deepEqual(ico('favicon.ico'), [16, 32, 48]);
});

test('every page of the office links the icons, from /assets/ (public, so the login page has it too)', () => {
  for (const page of ['index', 'login', 'claim', 'join', 'lite']) {
    const html = readFileSync(path.join(root, `src/client/${page}.html`), 'utf8');
    for (const href of ['/assets/icathos-v1/favicon.ico', '/assets/icathos-v1/icathos-32.png', '/assets/icathos-v1/apple-touch-icon.png']) {
      assert.ok(html.includes(`href="${href}"`), `${page}.html links ${href}`);
      assert.ok(existsSync(path.join(root, 'src/client/public', href)), `${href} exists`);
    }
  }
});

test('the logo on the loading screen and in the Commander title', () => {
  assert.ok(readFileSync(path.join(root, 'src/client/index.html'), 'utf8').includes('<img class="loading-logo" src="/assets/icathos-v1/icathos-logo.png"'));
  assert.ok(readFileSync(path.join(root, 'src/client/features/commander/index.ts'), 'utf8').includes("brandedTitle('Commander')"));
  assert.ok(readFileSync(path.join(root, 'src/client/core/hint.ts'), 'utf8').includes('/assets/icathos-v1/icathos-logo-small.png'));
  for (const f of ['icathos-logo.png', 'icathos-logo-small.png']) assert.ok(png(readFileSync(path.join(BRAND, f))).w > 0);
});
