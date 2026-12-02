// What the panels show of a worker's state (Sky's decisions, fuzyb/ai-operations-hq#26 7320139175 and
// 7331868919).
//
// Stage 2 has three real states only: working, needs you and done. The contract's other states
// (starting, idle, unknown) are not Stage 2 states and are never drawn as busy.
//
// Stage 3 lifts that rule for `paused` only, and only on the unit card: once the feed reports a worker
// as `paused` (the office's Pause, decision B; the live adapter says so once a held worker is at rest),
// the card shows it as Paused, with its own look and the worker's last message. "Paused" comes from the
// feed and nowhere else: pressing Pause never draws it. A paused worker is still not busy, so the
// districts' counts and order stay on the Stage 2 states.
import type { WorkerState } from '../api/model.js';

export const STAGE2_STATES: readonly WorkerState[] = ['working', 'needs-you', 'done'];

/** True for the three states Stage 2 shows (and the districts count). */
export function isStage2State(s: WorkerState): boolean {
  return STAGE2_STATES.includes(s);
}

/** The states the unit card shows: Stage 2's three, plus Stage 3's `paused`. */
export const CARD_STATES: readonly WorkerState[] = [...STAGE2_STATES, 'paused'];

/** True for a state the unit card shows by name; every other one reads "State unavailable". */
export function isCardState(s: WorkerState): boolean {
  return CARD_STATES.includes(s);
}

/**
 * The unit card's reason for its disabled Pause and Resume buttons when it is given no way to the office
 * (no `control` channel). Pause and Resume are approved for Stage 3 (Sky's decision B,
 * fuzyb/ai-operations-hq#26 7331868919); the panels' default channel is the office's command route, in a
 * browser and inside the desktop shell (which forwards that one route, icathos/shell/office.ts).
 */
export const PAUSE_UNAVAILABLE = "Pause and Resume aren't connected to the office here.";
