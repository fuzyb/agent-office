// What Stage 2 shows of a worker's state (Sky's decision, fuzyb/ai-operations-hq#26 7320139175).
//
// Stage 2 has three real states only: working, needs you and done. Pause moves to Stage 3, so
// "paused" is never shown as a state, a label or a count: it is hidden or shown as unavailable, and
// the unit card's Pause button stays disabled with PAUSE_UNAVAILABLE. The contract's other states
// (starting, idle, unknown) are not Stage 2 states either and are never drawn as busy.
import type { WorkerState } from '../api/model.js';

export const STAGE2_STATES: readonly WorkerState[] = ['working', 'needs-you', 'done'];

/** True for the three states Stage 2 shows. */
export function isStage2State(s: WorkerState): boolean {
  return STAGE2_STATES.includes(s);
}

/**
 * The unit card's reason for its disabled Pause and Resume buttons. Pause and Resume are approved for
 * Stage 3 (Sky's decision B, fuzyb/ai-operations-hq#26 7331868919) and Backend is building the office
 * side; until it lands they stay disabled, and a paused worker still reads "State unavailable".
 */
export const PAUSE_UNAVAILABLE = "Pause and Resume wait for the office's Pause, which Backend is building.";
