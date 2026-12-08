// Icathos's terminal view: the stream and the typing (../../icathos-terminal.ts has the rules and why). Both are
// signed-in routes; every method is matched here so anything but the one each takes gets a no-store refusal.
import { handleTerminalInput, handleTerminalStream, TerminalStreams, TERMINAL_INPUT_PATH, TERMINAL_PATH } from '../../icathos-terminal.js';
import type { Route } from '../router.js';

/** The office's open terminal streams (one registry for this office run). */
export const terminalStreams = new TerminalStreams();

export const terminalRoutes = {
  stream: { path: TERMINAL_PATH, auth: 'session', handle: (ctx, r) => handleTerminalStream(ctx, terminalStreams, r) },
  input: { path: TERMINAL_INPUT_PATH, auth: 'session', handle: (ctx, r) => handleTerminalInput(ctx, terminalStreams, r) },
} satisfies Record<string, Route>;
