// GET /api/icathos/hiring (terminals and hiring, PR-B): what Icathos's Hire sheet offers, for the named owner only.
// Session-authenticated and read-only, like the Sites read (icathos-sites.ts): no desktop proof for this GET, the hire
// itself needs it (`worker.hire`, desktop only). The exact URL only: no query, no body.
//
// What it says: each floor's id and name, whether a hire there gets its own worktree by default, its free seats, and the
// agent providers it can run (label, whether it is the office default, the efforts it takes, its fixed models when it
// has some); the office's worker count and limit; whether the owner's own Claude sign-in is ready; the roles.
// What it never says: a folder or path, a repository, an email, a token, a sign-in's details, or anything a provider's
// CLI would have to be run for (a catalogue of models is left to the hire's own checks).
import type { OwnerState } from '../../accounts.js';
import type { Route, RouteRequest } from '../router.js';
import type { Session } from '../../auth.js';
import { SEATS, deskBuilt } from '../../../shared/layout.js';
import { AGENT_EFFORTS, PROVIDER_META, type AgentProvider } from '../../../shared/providers.js';
import { WORKER_ROLES } from '../../../shared/worker-identity.js';
import { send } from '../util.js';

export const HIRING_PATH = '/api/icathos/hiring';

/** One floor, as the hiring read uses it: no more. */
export interface HiringFloor {
  id: string;
  def: { name: string };
  project: { agentProviders: AgentProvider[]; branch?: string };
  plan: { wing: number };
  workers: { deskOccupied(deskId: string): boolean; readonly officeDefault: { provider: AgentProvider } };
}

/** What the hiring read reads from the office: no more. */
export interface HiringCtx {
  accounts: { readonly owner: OwnerState };
  floors: { values(): Iterable<HiringFloor> };
  signins: { claudeReady(id: string): boolean };
  machine: { state(): { workers: number; limit?: number } };
}

export interface HiringProvider { id: AgentProvider; label: string; isDefault: boolean; efforts: string[]; models: { id: string; name: string | null }[] | null }
export interface HiringAnswer {
  floors: { id: string; name: string; worktreeDefault: boolean; seatsFree: number; providers: HiringProvider[] }[];
  workers: { active: number; limit: number | null };
  claudeSignIn: 'ready' | 'needed';
  roles: { id: string; label: string }[];
}

const ownerAllowed = (ctx: HiringCtx, account: string | undefined) => {
  const owner = ctx.accounts.owner;
  return owner.kind === 'named' && account !== undefined && owner.id === account;
};

/** The answer, read from the office as it is now. Nothing here waits. */
export function hiringAnswer(ctx: HiringCtx, accountId: string): HiringAnswer {
  const floors = [...ctx.floors.values()].map((f) => {
    const preferred = f.workers.officeDefault.provider;
    return {
      id: f.id,
      name: f.def.name,
      worktreeDefault: !!f.project.branch,
      seatsFree: SEATS.filter((d) => deskBuilt(d, f.plan.wing) && !f.workers.deskOccupied(d.id)).length,
      providers: f.project.agentProviders.map((p): HiringProvider => {
        const meta = PROVIDER_META[p];
        const fixed = meta.models?.fixed;
        return { id: p, label: meta.label, isDefault: p === preferred, efforts: meta.takesEffort ? [...AGENT_EFFORTS] : [], models: fixed ? fixed.map((m) => ({ id: m.id, name: m.name ?? null })) : null };
      }),
    };
  });
  const m = ctx.machine.state();
  return {
    floors,
    workers: { active: m.workers, limit: m.limit ?? null },
    claudeSignIn: ctx.signins.claudeReady(accountId) ? 'ready' : 'needed',
    roles: WORKER_ROLES.map((r) => ({ id: r.id, label: r.label })),
  };
}

export function handleHiring(ctx: HiringCtx, { req, res, session }: RouteRequest & { session: Session }): void {
  const accountId = session.account?.id;
  if (!ownerAllowed(ctx, accountId) || accountId === undefined) return send(res, 403, { error: 'Only the named owner may read what hiring offers.' });
  if (req.method !== 'GET') return send(res, 405, { error: 'GET only' });
  if (req.url !== HIRING_PATH || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'] !== undefined) {
    return send(res, 400, { error: 'Use the exact hiring URL without a query or body.' });
  }
  return send(res, 200, hiringAnswer(ctx, accountId));
}

// Match all methods here so an attempted write gets a no-store refusal, never another handler.
export const hiringRoutes = { read: { path: HIRING_PATH, auth: 'session', handle: handleHiring } } satisfies Record<string, Route>;
