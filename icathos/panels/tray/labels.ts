// The Approvals tray's words. "not in the feed yet" is the label both Chiefs agreed for approvals
// (2026-12-01); the rest are plain words for each value.
import type { ApprovalKind, ChecksState, RiskLevel, VerdictState } from './cards.js';

export const NOT_IN_FEED = 'not in the feed yet';

export type Tone = 'good' | 'bad' | 'warn' | 'running' | 'quiet' | 'owner' | 'live';

export const KIND: Record<ApprovalKind, { text: string; tone: Tone }> = {
  merge: { text: 'Merge', tone: 'running' },
  decision: { text: 'Decision', tone: 'warn' },
  packages: { text: 'Packages', tone: 'warn' },
  spending: { text: 'Spending', tone: 'owner' },
  deploy: { text: 'Deploy', tone: 'live' },
};

export function verdictText(state: VerdictState, by: string | null): { text: string; tone: Tone } {
  switch (state) {
    case 'approved':
      return { text: by ? `Approved by ${by}` : 'Approved', tone: 'good' };
    case 'changes-requested':
      return { text: by ? `Changes asked by ${by}` : 'Changes asked', tone: 'bad' };
    case 'pending':
      return { text: by ? `In review by ${by}` : 'In review', tone: 'running' };
    case 'none':
      return { text: 'Not reviewed yet', tone: 'quiet' };
    default:
      return { text: 'Review verdict unknown', tone: 'quiet' };
  }
}

export const CHECKS: Record<ChecksState, { text: string; tone: Tone }> = {
  passing: { text: 'Checks passed', tone: 'good' },
  failing: { text: 'Checks failed', tone: 'bad' },
  pending: { text: 'Checks running', tone: 'running' },
  none: { text: 'No checks', tone: 'quiet' },
  unknown: { text: 'Checks unknown', tone: 'quiet' },
};

export const RISK: Record<RiskLevel, { text: string; tone: Tone }> = {
  low: { text: 'Low risk', tone: 'good' },
  medium: { text: 'Medium risk', tone: 'warn' },
  high: { text: 'High risk', tone: 'bad' },
  'owner-only': { text: 'Needs owner OK', tone: 'owner' },
  unknown: { text: 'Risk unknown', tone: 'quiet' },
};

/** Why the three buttons are disabled: no approvals feed, and merging is Stage 4. */
export const ACTIONS_UNAVAILABLE = `Approvals are ${NOT_IN_FEED}, and merging comes in Stage 4, so these buttons don't merge or send anything.`;
export const BACK_UNAVAILABLE = 'There is no map to go back to in this preview.';
export const MEDIA_NOT_IN_FEED = `Screenshots and recordings are ${NOT_IN_FEED}.`;
export const OWNER_ONLY = 'Owner only: payments, spending, packages and governance always come to Sky.';
