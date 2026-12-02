// Pause and resume (Icathos, owner decision B, fuzyb/ai-operations-hq#26 7331868919): a hold on NEW turns.
//
// Pausing only marks the worker (`WorkerInfo.paused`, kept across restarts by persist.ts). It never types,
// sends Escape, interrupts, kills, sends home or touches the queue: a turn already running goes on to its end.
// What it changes is the one check every delivery makes (`held`, in WorkerManager.prompt and in resume with a
// prompt): while paused, each is refused with a reason. Resuming clears the mark and sends nothing.

import type { WorkerInfo } from '../../shared/protocol.js';
import type { Worker } from './types.js';

/** Why this worker takes no new turn now, or undefined when it may. The one check every delivery makes. */
export function held(info: Pick<WorkerInfo, 'name' | 'paused'>): string | undefined {
  return info.paused ? `${info.name} is paused` : undefined;
}

/** Pauses an agent; `changed` tells the floor and saves. Returns why it can't, or undefined. */
export function setPause(w: Worker | undefined, by: string, changed: (w: Worker) => void, now: () => number = Date.now): string | undefined {
  if (!w) return 'No such worker';
  if (w.info.kind !== 'agent') return `${w.info.name} is a shell, not an agent`;
  if (w.info.paused) return `${w.info.name} is already paused`;
  w.info.paused = { by: by.slice(0, 64), at: now() };
  changed(w);
  return undefined;
}

/** Lifts a pause; it sends nothing (the worker stays as it is until someone talks to it). */
export function clearPause(w: Worker | undefined, changed: (w: Worker) => void): string | undefined {
  if (!w) return 'No such worker';
  if (!w.info.paused) return `${w.info.name} is not paused`;
  w.info.paused = undefined;
  changed(w);
  return undefined;
}

/**
 * For a prompt a session start hands on (a Muse resume's pending prompt): when the worker was paused in
 * between, the text is kept for later instead of being dropped. Returns `err` unchanged.
 */
export function keepWhileHeld(w: Worker, text: string, err: string | undefined): string | undefined {
  if (err && w.info.paused) w.pendingPrompt = text;
  return err;
}
