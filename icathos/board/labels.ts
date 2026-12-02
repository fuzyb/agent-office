// The board's words. The feed labels are the ones both Chiefs agreed (2026-12-01); the rest are plain
// words for what each contract value means.
import type { ChecksState, TaskColumn } from '../api/model.js';

/** What the feed doesn't carry yet. */
export const NOT_IN_FEED = 'not in the feed yet';

/** District bars measure task completion, never "milestone progress". */
export const DISTRICT_BAR_LABEL = 'tasks done / total';

/** The board's five columns, in the mockup's order. */
export const COLUMNS: readonly { id: TaskColumn; name: string }[] = [
  { id: 'todo', name: 'To do' },
  { id: 'in-progress', name: 'In progress' },
  { id: 'in-review', name: 'In review' },
  { id: 'ready-to-merge', name: 'Ready to merge' },
  { id: 'done', name: 'Done' },
];

export type CheckTone = 'good' | 'bad' | 'running' | 'quiet';

/** Each checks state in plain words. "unknown" is said as such, never as passed. */
export const CHECKS: Record<ChecksState, { text: string; tone: CheckTone }> = {
  passing: { text: 'Checks passed', tone: 'good' },
  failing: { text: 'Checks failed', tone: 'bad' },
  pending: { text: 'Checks running', tone: 'running' },
  none: { text: 'No checks', tone: 'quiet' },
  unknown: { text: 'Checks unknown', tone: 'quiet' },
};

/** Moving cards between columns and reprioritising have no command in the API yet. */
export const MOVE_UNAVAILABLE = `Moving cards and reprioritising are ${NOT_IN_FEED}: the API has no command for them.`;
export const BACK_UNAVAILABLE = 'There is no map to go back to in this preview.';
