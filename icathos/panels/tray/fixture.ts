// FIXTURE: sample approvals for the preview only, labelled as such on screen. NOT from the feed.
//
// The API (#21 at 69b7fa2) has no approvals model, so there is no real data to show. These three
// cards exist only so the tray's layout can be seen and checked. They point at #21's fixture tasks
// (fx-t4, fx-t3, fx-t5) so the board and the tray tell the same sample story, but their summaries,
// verdicts and risk are sample text written for this preview, not reported by anything.
import type { ApprovalCard } from './cards.js';

export const FIXTURE_LABEL = 'FIXTURE: sample approvals, not from the feed (the feed has no approvals yet)';

export const FIXTURE_CARDS: readonly ApprovalCard[] = [
  {
    id: 'fx-approval-t4',
    kind: 'merge',
    title: 'Review the scene skeleton PR',
    from: 'Reviewer H · PR #1 · example/fixture',
    summary: 'Sample text: adds the scene skeleton and its screenshot tests. Nothing outside the scene changes.',
    verdict: { state: 'approved', by: 'Reviewer H (Codex)' },
    checks: 'passing',
    risk: 'low',
    ownerOnly: false,
    head: null,
  },
  {
    id: 'fx-approval-t3',
    kind: 'packages',
    title: 'Package approval',
    from: 'Codex Chief · needs your OK',
    summary: 'Sample text: one new package the app needs. New packages always come to the owner.',
    verdict: { state: 'pending', by: '2 reviewers' },
    checks: 'unknown',
    risk: 'owner-only',
    ownerOnly: true,
    head: null,
  },
  {
    id: 'fx-approval-t5',
    kind: 'merge',
    title: 'Unit card art pass',
    from: 'Designer · no PR yet',
    summary: null,
    verdict: { state: 'none', by: null },
    checks: 'unknown',
    risk: 'unknown',
    ownerOnly: false,
    head: null,
  },
];
