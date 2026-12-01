// The boundary every Icathos backend implements: the fake adapter today, a live adapter over
// Agent Office's worker/usage services later. Transports (WebSocket, Electron IPC) only ever
// talk to this interface through `handleClientMessage`.

import type { EventEnvelope } from '../api/events.js';
import { API_VERSION, type Snapshot } from '../api/model.js';
import { parseClientMessage, type Command, type CommandResult, type ServerMessage } from '../api/protocol.js';

export interface BackendAdapter {
  /** The current authoritative snapshot. */
  snapshot(): Snapshot;
  /**
   * Events after `seq` in `epoch`, or `null` when they are no longer (or never were) available,
   * in which case the caller must send a snapshot instead.
   */
  eventsSince(epoch: string, seq: number): EventEnvelope[] | null;
  /** Run a validated command. Never throws for a bad request; returns an error result. */
  command(command: Command): CommandResult;
  /** Receive every event, in order, as it is appended. Returns an unsubscribe function. */
  subscribe(listener: (env: EventEnvelope) => void): () => void;
}

/**
 * Answer one untrusted client message. This is the whole server-side protocol; a transport
 * wraps it and pushes `subscribe` events to the same client afterwards.
 */
export function handleClientMessage(adapter: BackendAdapter, raw: unknown): ServerMessage[] {
  const msg = parseClientMessage(raw);
  if (!msg) return [{ type: 'error', code: 'invalid-message', message: 'Not a valid Icathos client message.' }];
  if (msg.type === 'hello') {
    if (msg.apiVersion !== API_VERSION) {
      return [{ type: 'error', code: 'unsupported-version', message: `Server speaks API v${API_VERSION}, client sent v${msg.apiVersion}.` }];
    }
    if (msg.resume) {
      const events = adapter.eventsSince(msg.resume.epoch, msg.resume.seq);
      if (events) return [{ type: 'events', events }];
    }
    return [{ type: 'snapshot', snapshot: adapter.snapshot() }];
  }
  return [{ type: 'command-result', id: msg.id, result: adapter.command(msg.command) }];
}
