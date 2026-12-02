// What Stage 2 shows of a worker's state (Sky's decision, fuzyb/ai-operations-hq#26 7320139175).
//
// Stage 2 has three real states only: working, needs you and done. "paused" is never shown as a
// state, a label or a count: it is hidden or shown as unavailable (the live feed doesn't report it
// yet). The contract's other states (starting, idle, unknown) are not Stage 2 states either and are
// never drawn as busy.
import type { WorkerState } from '../api/model.js';

export const STAGE2_STATES: readonly WorkerState[] = ['working', 'needs-you', 'done'];

/** True for the three states Stage 2 shows. */
export function isStage2State(s: WorkerState): boolean {
  return STAGE2_STATES.includes(s);
}

/**
 * The unit card's reason for its disabled Pause and Resume buttons when it is given no way to the office
 * (no `control` channel). Pause and Resume are approved for Stage 3 (Sky's decision B,
 * fuzyb/ai-operations-hq#26 7331868919); the panels' default channel is the office's command route in
 * a browser, and "Pause and Resume aren't available in the desktop app yet." inside the shell.
 */
export const PAUSE_UNAVAILABLE = "Pause and Resume aren't connected to the office here.";
