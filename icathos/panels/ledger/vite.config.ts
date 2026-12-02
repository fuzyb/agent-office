// The Ledger panel's stand-alone preview build, for development and the deterministic screenshots.
// The real app mounts the panel from a usage bar on the map.
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;
const repo = resolve(here, '../../..');
const port = Number(process.env.ICATHOS_LEDGER_PORT ?? 4812);

export default defineConfig({
  root: resolve(here, 'preview'),
  base: './',
  publicDir: false,
  build: {
    outDir: resolve(here, '../../dist/ledger-preview'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    // The panel, the contract it reads (icathos/api) and the FIXTURE ledger source the preview asks (icathos/server).
    fs: { allow: [resolve(here, '..'), resolve(here, '../../api'), resolve(here, '../../server'), resolve(repo, 'node_modules')] },
  },
  preview: { host: '127.0.0.1', port, strictPort: true },
});
