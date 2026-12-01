// The asset preview page's own Vite build (icathos/assets/preview.html), separate from the office's and the
// scene's. It shares only the repository's node_modules and adds no package.
//
//   npx vite --config icathos/assets/vite.config.ts            (dev, http://127.0.0.1:4795/preview.html)
//   npx vite build --config icathos/assets/vite.config.ts      (static, icathos/dist/assets-preview)
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../..');
const port = Number(process.env.ICATHOS_ASSETS_PORT ?? 4795);

export default defineConfig({
  root: here,
  base: './',
  publicDir: false,
  build: {
    outDir: resolve(here, '../dist/assets-preview'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    target: 'es2022',
    rollupOptions: { input: { preview: resolve(here, 'preview.html') } },
  },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    fs: { allow: [resolve(here, '..'), resolve(repo, 'node_modules')] },
  },
  preview: { host: '127.0.0.1', port, strictPort: true },
});
