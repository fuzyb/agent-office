// The office's pages and the rest of the client bundle.
import path from 'node:path';
import { publicFile, serveFile } from '../static.js';
import { send } from '../util.js';
import type { Route, RouteRequest } from '../router.js';
import type { Ctx } from '../../office/context.js';
import { officeCommit } from '../../version.js';
import { officeInstance } from '../../office-run.js';

/**
 * The commit this office runs, read once as the office loads (version.ts), never on a request: the first caller of
 * the public /api/version can't make the office wait on git.
 */
const OFFICE_COMMIT = officeCommit();

/** One of the bundle's own pages, never cached, so a new version is picked up at once. */
const page = (name: string) => (ctx: Ctx, { res }: RouteRequest) => serveFile(res, path.join(ctx.publicDir, name), false);

export const pageRoutes = {
  // `instance` is this office run's random id (office-run.ts), never a secret: the Icathos launcher matches it with
  // office-run.json to tell its own office from anything else on the port.
  health: { path: '/api/health', auth: 'public', handle: (ctx, { res }) => send(res, 200, { ok: true, instance: officeInstance(ctx) }) },
  // The commit this office runs (version.ts): the Icathos launcher's health gate checks it right after an update,
  // before anyone has signed in, so it is public like the health check. Only the SHA, which the repository shows anyway.
  version: { path: '/api/version', auth: 'public', handle: (_ctx, { req, res }) => (req.method === 'GET' ? send(res, 200, { sha: OFFICE_COMMIT }) : send(res, 405, { error: 'GET only' })) },
  assets: {
    prefix: '/assets/',
    auth: 'public',
    handle(ctx, { res, path: p }) {
      const file = publicFile(ctx.publicDir, p);
      if (file) return serveFile(res, file, true);
      res.writeHead(404).end();
    },
  },
  login: { path: ['/login', '/login.html'], auth: 'public', handle: page('login.html') },
  claim: { path: ['/claim', '/claim.html'], auth: 'public', handle: page('claim.html') },
  join: { path: ['/join', '/join.html'], auth: 'public', handle: page('join.html') },
  favicon: { path: '/favicon.svg', auth: 'public', handle: page('favicon.svg') },
  office: { path: ['/', '/index.html'], auth: 'session', handle: page('index.html') },
  // The 2D view: the workers, their terminals and the boards, without the 3D office (lite.ts).
  lite: { path: ['/lite', '/lite.html'], auth: 'session', handle: page('lite.html') },
  /** Anything else in the bundle; last, since it answers every path. */
  bundle: {
    prefix: '/',
    auth: 'session',
    handle(ctx, { res, path: p }) {
      const file = publicFile(ctx.publicDir, p);
      if (file) return serveFile(res, file, false);
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    },
  },
} satisfies Record<string, Route>;
