// Owner-only, session-authenticated, read-only Sites readings. No desktop proof is needed for this GET.
import type { OwnerState } from '../../accounts.js';
import type { Route, RouteRequest } from '../router.js';
import type { Session } from '../../auth.js';
import { readSites, type ReadSites } from '../../icathos-sites.js';
import { send } from '../util.js';

export const SITES_PATH = '/api/icathos/sites';
export interface SitesCtx { cfg: { dataDir: string }; accounts: { readonly owner: OwnerState } }
const ownerAllowed = (ctx: SitesCtx, account: string | undefined) => { const owner = ctx.accounts.owner; return owner.kind === 'named' && owner.id === account; };
export async function handleSites(ctx: SitesCtx, { req, res, session }: RouteRequest & { session: Session }, read: ReadSites = readSites): Promise<void> {
  if (!ownerAllowed(ctx, session.account?.id)) return send(res, 403, { error: 'Only the named owner may read Sites.' });
  if (req.method !== 'GET') return send(res, 405, { error: 'GET only' });
  if (req.url !== SITES_PATH || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'] !== undefined) return send(res, 400, { error: 'Use the exact Sites URL without a query or body.' });
  const answer = await read(ctx.cfg.dataDir).catch(() => ({ ok: false } as const));
  if (!ownerAllowed(ctx, session.account?.id)) return send(res, 403, { error: 'Only the named owner may read Sites.' });
  return answer.ok ? send(res, 200, { sites: answer.sites }) : send(res, 503, { error: 'Sites readings are unavailable.' });
}
// Match all methods here so an attempted write gets a no-store refusal, never another handler.
export const sitesRoutes = { status: { path: SITES_PATH, auth: 'session', handle: handleSites } } satisfies Record<string, Route>;
