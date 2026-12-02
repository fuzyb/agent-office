// The Sites panel's stand-alone preview build, for development and the deterministic screenshots.
// The real app mounts the panel from the map.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../../..');
const port = Number(process.env.ICATHOS_SITES_PORT ?? 4810);

export default defineConfig({
  root: resolve(here, 'preview'),
  base: './',
  publicDir: false,
  build: {
    outDir: resolve(here, '../../dist/sites-preview'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    // The panel and the read model it shows (icathos/sites).
    fs: { allow: [resolve(here, '..'), resolve(here, '../../sites'), resolve(repo, 'node_modules')] },
  },
  preview: { host: '127.0.0.1', port, strictPort: true },
});
