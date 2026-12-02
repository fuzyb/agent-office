// Worker-to-worker messages, as /office/workers/tell delivers them (owner decision D(i),
// fuzyb/ai-operations-hq#26 7331868919), so Icathos's team channel can show who told whom what.
//
// Only a hand-off point: `told` passes each DELIVERED message to whoever subscribed (the Icathos talk
// log, subscribed outside the hooks code) and keeps nothing itself, so with no subscriber nothing
// is retained at all. A subscriber that throws never affects the delivery or the other subscribers.
// Nothing here is written to disk, sent over the network or shown to anyone by itself.

export const TOLD_TEXT_MAX = 4000;

export interface Told {
  floor: string;
  /** The worker that sent it: who it is comes from its own hook token, never from what it says. */
  from: { id: string; name: string };
  to: { id: string; name: string };
  text: string;
  at: number;
}

const listeners = new Set<(t: Told) => void>();

/** A message one worker's /tell delivered to another. */
export function told(t: Omit<Told, 'at'>, now: () => number = Date.now): void {
  if (!listeners.size) return;
  const entry: Told = {
    floor: String(t.floor),
    from: { id: String(t.from.id), name: String(t.from.name) },
    to: { id: String(t.to.id), name: String(t.to.name) },
    text: String(t.text).slice(0, TOLD_TEXT_MAX),
    at: now(),
  };
  for (const l of listeners) {
    try {
      l(structuredClone(entry));
    } catch {
      // A subscriber's failure is its own; the message was already delivered.
    }
  }
}

/** Hear every delivered worker-to-worker message from now on. Returns the unsubscribe function. */
export function onTold(fn: (t: Told) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
