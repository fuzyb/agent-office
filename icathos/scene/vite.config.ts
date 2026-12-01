// The Icathos renderer's own Vite build: a static bundle in icathos/dist/renderer, loaded by the Electron
// shell or any browser. Separate from the office's vite.config.ts; it shares only the repository's node_modules.
//
// ICATHOS_OFFICE (for example http://127.0.0.1:4613) makes the dev and preview servers pass the office's two
// read-only routes through, so the page reads the observer on its own origin: /api/observer (the live feed)
// and /api/whoami (is an office here, signed in?). Sign in to that office on the same host first: its session
// cookie is named after its port and cookies ignore ports, so the proxied requests carry it. Nothing else of the
// office is passed through.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../..');
const port = Number(process.env.ICATHOS_PORT ?? 4790);
const office = process.env.ICATHOS_OFFICE;
if (office && !/^https?:\/\/[^/@]+$/.test(office)) throw new Error('ICATHOS_OFFICE must be an origin, like http://127.0.0.1:4613');
const proxy = office
  ? Object.fromEntries(['/api/observer', '/api/whoami'].map((p) => [p, { target: office, changeOrigin: true }]))
  : undefined;

export default defineConfig({
  root: here,
  base: './', // relative asset URLs, so the shell can serve the bundle from its own origin
  publicDir: false,
  build: {
    outDir: resolve(here, '../dist/renderer'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    fs: { allow: [resolve(here, '..'), resolve(repo, 'node_modules')] },
    proxy,
  },
  preview: { host: '127.0.0.1', port, strictPort: true, proxy },
});
