// The code stack (codestack.ts): every floor's count, for a browser that's just come in (the office
// sends it again by itself whenever a count changes).
import type { Ctx } from '../../office/context.js';
import { send } from '../util.js';
import type { Route } from '../router.js';

export const CODE_STACK_PATH = '/api/codestack';

export const codeStackRoutes = {
  state: { method: 'GET', path: CODE_STACK_PATH, auth: 'session', handle: (ctx: Ctx, { res }) => send(res, 200, ctx.codeStack.state()) },
} satisfies Record<string, Route>;
