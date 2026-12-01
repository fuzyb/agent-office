// The Task board's stand-alone preview build (fixture data), for development and the deterministic
// screenshots. The real app mounts the board from the panels or the Scene desk's renderer.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../..');
const port = Number(process.env.ICATHOS_BOARD_PORT ?? 4798);

export default defineConfig({
  root: resolve(here, 'preview'),
  base: './',
  publicDir: false,
  build: {
    outDir: resolve(here, '../dist/board-preview'),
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
