// The one IPC channel between the renderer and the main process, and its validation.
//
// The renderer can ask for exactly four unit commands (the unit card's Talk, Assign, Pause and Send home).
// Every message is checked here, in the main process: the sender must be the app's own page, the payload
// must be one of these shapes with nothing extra, and strings are bounded. Nothing else crosses: no shell,
// no filesystem, no arbitrary network.
//
// Until the Backend desk's command contract (icathos/api) lands, a valid command is answered "not
// available yet" with the reason; the renderer shows its buttons disabled with that reason.
//
// A second channel, `icathos:app-ready`, carries one fact and nothing else: the renderer has shown its first live
// snapshot (icathos/docs/stage4-plan.md §3.2: "the renderer sends `app.ready` over IPC after its first live
// snapshot"). The main process then writes APP_READY_LINE on its stdout, once, for the launcher stub's health gate
// (S4-U2). It takes no payload, and only the app's own page is heard.
import { isAppUrl } from './security.js';

export const APP_READY_CHANNEL = 'icathos:app-ready';
/** The line the launcher stub's health gate reads on the shell's stdout (S4-U2, icathos/launcher/gate.ts). */
export const APP_READY_LINE = 'ICATHOS_APP_READY';

/**
 * The `app.ready` handler: writes APP_READY_LINE through `write`, once per shell run, when the sender is the app's
 * own page. Anything else (another page, a second report) writes nothing. Returns whether this call wrote it.
 */
export function createAppReady(write: (line: string) => void): (senderUrl: string | undefined | null) => boolean {
  let reported = false;
  return (senderUrl) => {
    if (reported || !isAppUrl(senderUrl)) return false;
    reported = true;
    write(APP_READY_LINE);
    return true;
  };
}

export const COMMAND_CHANNEL = 'icathos:command';
export const COMMAND_KINDS = ['talk', 'assign', 'pause', 'send-home'] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

export type UnitCommand =
  | { kind: 'talk'; unitId: string; text: string }
  | { kind: 'assign'; unitId: string; taskId: string }
  | { kind: 'pause'; unitId: string }
  | { kind: 'send-home'; unitId: string };

export type CommandReply = { ok: true } | { ok: false; reason: string };

export const MAX_TEXT = 4000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const FIELDS: Record<CommandKind, string[]> = {
  talk: ['kind', 'unitId', 'text'],
  assign: ['kind', 'unitId', 'taskId'],
  pause: ['kind', 'unitId'],
  'send-home': ['kind', 'unitId'],
};

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Check an untrusted payload from the renderer. */
export function parseCommand(input: unknown): Parsed<UnitCommand> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'not an object' };
  const o = input as Record<string, unknown>;
  if (Object.getPrototypeOf(o) !== Object.prototype && Object.getPrototypeOf(o) !== null) return { ok: false, error: 'not a plain object' };
  const kind = o.kind;
  if (typeof kind !== 'string' || !(COMMAND_KINDS as readonly string[]).includes(kind)) return { ok: false, error: 'unknown command' };
  const k = kind as CommandKind;
  const extra = Object.keys(o).filter((f) => !FIELDS[k].includes(f));
  if (extra.length) return { ok: false, error: `unexpected field: ${extra[0]}` };
  if (typeof o.unitId !== 'string' || !ID.test(o.unitId)) return { ok: false, error: 'bad unitId' };
  switch (k) {
    case 'talk':
      if (typeof o.text !== 'string' || !o.text.trim() || o.text.length > MAX_TEXT) return { ok: false, error: 'bad text' };
      return { ok: true, value: { kind: k, unitId: o.unitId, text: o.text } };
    case 'assign':
      if (typeof o.taskId !== 'string' || !ID.test(o.taskId)) return { ok: false, error: 'bad taskId' };
      return { ok: true, value: { kind: k, unitId: o.unitId, taskId: o.taskId } };
    case 'pause':
    case 'send-home':
      return { ok: true, value: { kind: k, unitId: o.unitId } };
  }
}

export const NOT_AVAILABLE = "Commands aren't available yet: the backend's command contract (icathos/api) hasn't landed.";

/**
 * Handle one IPC request: trust only the app's own page, validate, then forward to the backend if it
 * has a command API. Returns the reply to send back; never throws on bad input.
 */
export async function handleCommand(senderUrl: string | undefined | null, payload: unknown, forward?: (c: UnitCommand) => Promise<CommandReply>): Promise<CommandReply> {
  if (!isAppUrl(senderUrl)) return { ok: false, reason: 'Refused: not from the Icathos window.' };
  const parsed = parseCommand(payload);
  if (!parsed.ok) return { ok: false, reason: `Refused: ${parsed.error}.` };
  if (!forward) return { ok: false, reason: NOT_AVAILABLE };
  try {
    return await forward(parsed.value);
  } catch {
    return { ok: false, reason: "The backend didn't answer." };
  }
}
