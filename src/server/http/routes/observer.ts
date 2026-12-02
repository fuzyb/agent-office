// The read-only feed for Icathos (observer.ts) as Server-Sent Events: GET /api/observer.
//
// Signed-in browsers only, through the router's existing session check; there is no POST and no
// command. Connecting or reconnecting only reads: it never wakes a worker, never marks a floor
// arrived, never joins anyone to a floor and never appears as a person in the office. A reader on
// an account with its own Claude sign-in isn't shown the office's Claude plan (that isn't theirs).
//
// ?resume=<epoch>:<seq> gets the events after that position when the feed still has them;
// otherwise, or without it, a snapshot. Then live events, and a comment line now and then to keep
// the connection open, with a read-only look at the floors again at the same time.

import type { Ctx } from '../../office/context.js';
import type { ObserverEnvelope, ObserverSnapshot } from '../../observer.js';
import type { Route, RouteRequest } from '../router.js';
import type { Session } from '../../auth.js';

export const OBSERVER_PATH = '/api/observer';
const KEEPALIVE_MS = 25_000;

/** What the route reads from the office: no more. */
export type ObserverCtx = Pick<Ctx, 'observer' | 'floors' | 'limits' | 'codexLimits' | 'signins'>;

/** Parses `epoch:seq`; null when absent or malformed. */
export function parseResume(v: string | null): { epoch: string; seq: number } | null {
  if (!v) return null;
  const m = /^([0-9a-z-]{1,64}):(\d{1,15})$/i.exec(v);
  return m ? { epoch: m[1], seq: Number(m[2]) } : null;
}

export function handleObserver(ctx: ObserverCtx, { req, res, url, session }: RouteRequest & { session: Session }): void {
  const { observer } = ctx;
  // Whether this reader may see the office's Claude plan: not on an account with its own sign-in.
  const accountId = session.account?.id;
  const officePlan = !accountId || !ctx.signins.claudeKey(accountId);
  const scrubSnap = (s: ObserverSnapshot): ObserverSnapshot => (officePlan ? s : { ...s, limits: { ...s.limits, claude: null } });
  const scrubEnv = (e: ObserverEnvelope): ObserverEnvelope =>
    officePlan || e.event.t !== 'limits' || e.event.provider !== 'claude' ? e : { ...e, event: { ...e.event, limits: null } };

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'keep-alive',
  });
  const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // Know the floors as they are now (read-only lists), then answer.
  observer.sync(ctx.floors.values());
  const resume = parseResume(url.searchParams.get('resume'));
  const missed = resume ? observer.since(resume.epoch, resume.seq) : null;
  if (missed) write('events', missed.map(scrubEnv));
  else write('snapshot', scrubSnap(observer.snapshot()));

  const off = observer.subscribe((env) => write('events', [scrubEnv(env)]));
  // Fresh limits for a new reader, at most as often as each reader allows.
  ctx.limits.refresh();
  ctx.codexLimits.refresh();
  // Now and then, look again (read-only): a handoff ticked or a reply written since changes nothing
  // the floor broadcasts. Only what changed is sent.
  const keepalive = setInterval(() => {
    observer.sync(ctx.floors.values());
    res.write(': keepalive\n\n');
  }, KEEPALIVE_MS);
  keepalive.unref?.();
  const close = () => {
    clearInterval(keepalive);
    off();
  };
  req.on('close', close);
  res.on('close', close);
}

export const observerRoutes = {
  feed: { method: 'GET', path: OBSERVER_PATH, auth: 'session', handle: (ctx: Ctx, r) => handleObserver(ctx, r) },
} satisfies Record<string, Route>;
