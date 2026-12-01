// The panels' stand-alone preview build (fixture data over a plain backdrop), for development and
// the deterministic screenshots. The real app mounts the panels from the Scene desk's renderer.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../..');
// 4805: clear of the other desks' previews (Scene 4790, assets 4795, board 4798, tray 4800).
const port = Number(process.env.ICATHOS_PANELS_PORT ?? 4805);

export default defineConfig({
  root: resolve(here, 'preview'),
  base: './',
  publicDir: false,
  build: {
    outDir: resolve(here, '../dist/panels-preview'),
    emptyOutDir: true,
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
