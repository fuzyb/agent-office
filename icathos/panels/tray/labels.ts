// The Approvals tray's words. "not in the feed yet" is the label both Chiefs agreed for approvals
// (2026-12-01); the rest are plain words for each value of the API's approvals contract
// (icathos/api/approvals.ts) and for each answer the office's command route gives.
import type { ApprovalCategory } from '../../api/approvals.js';
import type { ChecksState } from '../../api/model.js';

export const NOT_IN_FEED = 'not in the feed yet';

export type Tone = 'good' | 'bad' | 'warn' | 'running' | 'quiet' | 'owner' | 'live';

export const KIND: Record<ApprovalCategory, { text: string; tone: Tone }> = {
  pr: { text: 'Merge', tone: 'running' },
  decision: { text: 'Decision', tone: 'warn' },
  spend: { text: 'Spending', tone: 'owner' },
};

export const CHECKS: Record<ChecksState, { text: string; tone: Tone }> = {
  passing: { text: 'Checks passed', tone: 'good' },
  failing: { text: 'Checks failed', tone: 'bad' },
  pending: { text: 'Checks running', tone: 'running' },
  none: { text: 'No checks', tone: 'quiet' },
  unknown: { text: 'Checks unknown', tone: 'quiet' },
};

export const BACK_UNAVAILABLE = 'There is no map to go back to in this preview.';
export const MEDIA_NOT_IN_FEED = `Screenshots and recordings are ${NOT_IN_FEED}.`;
/** Why the decision and spend cards have no buttons (the contract: read only in Stage 4). */
export const READ_ONLY_KIND = 'Decision and spend cards are read only in Stage 4: they show the question and link out.';
/** Why nothing can be sent while there's no card. */
export const NO_CARD = 'There is no card to act on.';
/**
 * In the desktop app, the buttons stay off until its shell sends the approval commands with the desktop proof
 * (the shell's own key, S4-M6). A browser sends them to the office, which answers for itself.
 */
export const DESKTOP_NOT_YET = 'In the desktop app these stay off until its shell sends them with the desktop proof (S4-M6). Nothing is sent from here yet.';
export const NOT_SENT = 'Nothing was merged, held or sent.';
/** The Record view's honest scope: the office's own record arrives with the owner's merge (S4-M3). */
export const RECORD_SCOPE = "What this window asked the office, and what it answered: kept in this window only. The office's own record (the merge audit) comes with the owner's merge (S4-M3).";

/** How an answer's code reads as a heading; anything else is "Refused". */
export const OUTCOME_TITLE: Record<string, { text: string; tone: Tone }> = {
  done: { text: 'Done', tone: 'good' },
  'not-available': { text: 'Not built yet', tone: 'warn' },
  'desktop-only': { text: 'Desktop app only', tone: 'warn' },
  'not-owner': { text: 'Owner only', tone: 'bad' },
  'confirm-mismatch': { text: "The confirmation didn't match", tone: 'bad' },
  'head-moved': { text: 'Changed since you looked', tone: 'warn' },
  held: { text: 'On hold', tone: 'warn' },
  'not-held': { text: 'Not on hold', tone: 'quiet' },
  'already-held': { text: 'Already on hold', tone: 'quiet' },
  'read-only': { text: 'Read only', tone: 'quiet' },
  'not-ready': { text: 'Not ready', tone: 'warn' },
  'not-mergeable': { text: "Can't be merged", tone: 'quiet' },
  'unknown-approval': { text: 'No longer in the tray', tone: 'quiet' },
  'owner-only-confirm': { text: 'The owner-only line is missing', tone: 'bad' },
  'rate-limited': { text: 'Too many requests', tone: 'warn' },
  network: { text: "Couldn't reach the office", tone: 'bad' },
  'bad-answer': { text: "The answer couldn't be read", tone: 'bad' },
};

export function outcomeTitle(code: string): { text: string; tone: Tone } {
  if (OUTCOME_TITLE[code]) return OUTCOME_TITLE[code];
  if (/^http-4\d\d$/.test(code)) return { text: "The office doesn't take this yet", tone: 'warn' };
  return { text: 'Refused', tone: 'bad' };
}
