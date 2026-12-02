// The Icathos renderer's own Vite build: a static bundle in icathos/dist/renderer, loaded by the Electron
// shell or any browser. Separate from the office's vite.config.ts; it shares only the repository's node_modules.
//
// ICATHOS_OFFICE (for example http://127.0.0.1:4613) makes the dev and preview servers pass exactly two read-only
// office requests through, GET only, so the page reads the observer on its own origin: /api/observer (the live
// feed) and /api/whoami (is an office here, signed in?). The office must be on this machine; anything else is
// refused here, at start-up. The rules are office-proxy.ts. Sign in to that office on the same host first: the
// browser's own request is passed on as it is, and nothing is added.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { officeProxy, officeProxyOrigin } from './office-proxy.js';

const here = import.meta.dirname;
const repo = resolve(here, '../..');
const port = Number(process.env.ICATHOS_PORT ?? 4790);
const proxy = officeProxy(officeProxyOrigin(process.env.ICATHOS_OFFICE));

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
