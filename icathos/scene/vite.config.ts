// The Icathos renderer's own Vite build: a static bundle in icathos/dist/renderer, loaded by the Electron
// shell or any browser. Separate from the office's vite.config.ts; it shares only the repository's node_modules.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../..');
const port = Number(process.env.ICATHOS_PORT ?? 4790);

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
  },
  preview: { host: '127.0.0.1', port, strictPort: true },
});
