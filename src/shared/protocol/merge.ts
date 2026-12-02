// Controlled automatic merging (see shared/merge.ts and docs/auto-merge.md). Off by default, behind a gate
// only whoever starts the office can open, and then per repository, by an admin, with a written authorization.
// Nothing here is available to an agent: no worker route, no MCP tool, no message a worker can send.
// Once on, it merges what is verified, and never billing, payments, subscriptions or spending.

import type { PrAssessment, QaState } from './qa.js';

/** Per repository: off, merge only what a person approved for this exact commit, or merge what passes every check by itself. */
export type MergeMode = 'off' | 'approve' | 'auto';

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export interface RepoMergePolicy {
  mode: MergeMode;
  method: MergeMethod;
  /** Branches pull requests may be merged into. */
  bases: string[];
  /** Most changed lines (added plus removed) and files a pull request may have. */
  maxChangedLines: number;
  maxFiles: number;
  /** Paths (globs) the owner always keeps for a person, besides the ones nothing can lift (billing, payments, governance). */
  humanPaths: string[];
  /** What authorizes it: a link or reference to the owner's governance record. Required to turn it on. */
  authorization: string;
  authorizedBy: string;
  authorizedAt: number;
}

export type MergeVerdict = 'eligible' | 'human';

/** How hard a change is verified: 'strict' (CI, installs, infrastructure, dependencies, security, configuration) needs more independent reviews. */
export type MergeTier = 'standard' | 'strict';

/** Whether a change may be merged without a person, and how hard it must be verified. Decided from the change by plain code. */
export interface MergeClassification {
  verdict: MergeVerdict;
  tier: MergeTier;
  /** A reason nothing can lift (billing, payments, subscriptions, spending, governance, the safeguards themselves): the office does not even ask for a review. */
  hard: boolean;
  /** Why a person is needed, or why it qualifies. */
  reasons: string[];
}

/** A person's yes to merging this pull request at this exact commit (only in 'approve' mode). */
export interface MergeApproval {
  pr: number;
  sha: string;
  by: string;
  at: number;
}

export type MergeStatus =
  | 'not-ready' // checks or reviews are not there yet (see its QA state)
  | 'human' // billing, payments, spending, governance or not fully known: a person merges it
  | 'awaiting-approval' // eligible, and 'approve' mode is waiting for a person's yes to this commit
  | 'queued' // eligible and approved (or 'auto'), about to be revalidated and merged
  | 'merged'
  | 'blocked'; // revalidation refused it

export interface MergePr {
  number: number;
  title: string;
  url: string;
  sha: string;
  qa: QaState;
  classification: MergeClassification;
  approval?: MergeApproval;
  status: MergeStatus;
  /** Why it is not merging (or that it merged). */
  reasons: string[];
}

export type AuditKind =
  | 'decision' | 'approval' | 'revoked' | 'attempt' | 'merging' | 'merged' | 'blocked' | 'policy' | 'stop' | 'resume' | 'assigned' | 'routed' | 'escalated'
  // The owner's own merge from the Icathos desktop app (S4-M3, server/merge/owner.ts).
  | 'owner-approve-click' | 'owner-refused' | 'owner-merging' | 'owner-merged'
  | 'tree-verified' | 'tree-mismatch' | 'tree-unverified'
  // Reserved for the follow-up that builds Ask for changes and Hold (no code writes them yet).
  | 'owner-changes-asked' | 'owner-hold' | 'owner-hold-released';

/** A review counted toward an owner's merge, as the record keeps it: who, on which provider, and when. */
export interface AuditReview {
  reviewer: string;
  provider?: string;
  kind: 'worker' | 'human';
  at: number;
}

/** One line of the permanent record. Nothing in it is a credential. */
export interface AuditEntry {
  at: number;
  repo: string;
  kind: AuditKind;
  /** A person's name, or 'office' for what the office decided by itself. For the owner's merge, the session's account name. */
  by: string;
  pr?: number;
  sha?: string;
  ok?: boolean;
  reasons?: string[];
  mergeCommit?: string;
  // The owner's merge (S4-M3). All optional: older lines don't have them.
  /** The owner's account id, from the session, never a typed name. */
  byId?: string;
  /** Why an owner's merge was refused (an `OwnerMergeCode`). */
  code?: string;
  method?: MergeMethod;
  source?: 'icathos-desktop';
  base?: string;
  /** The base's tip when the tree was pre-checked. */
  baseSha?: string;
  requiredChecks?: string[];
  reviews?: AuditReview[];
  headTree?: string;
  mergeTree?: string;
  /** Reserved for Ask for changes and Hold. */
  toWorkerId?: string;
  textLength?: number;
  reason?: string;
}

/**
 * Why the owner's merge refused (server/merge/owner.ts; icathos/docs/stage4-m3-design.md §2.2). `not-owner` and
 * `desktop-only` are the owner route's own rule, asked again after every wait and right before the merge.
 */
export type OwnerMergeCode =
  | 'stopped' | 'not-owner' | 'desktop-only' | 'unknown-approval' | 'confirm-mismatch' | 'already-merged' | 'busy' | 'audit-failed'
  | 'head-moved' | 'not-open' | 'fork' | 'base' | 'diff-unreadable' | 'files-unseen' | 'owner-only-confirm' | 'no-permission'
  | 'no-required-checks' | 'not-enforced' | 'behind' | 'not-mergeable' | 'refused' | 'not-ready' | 'no-review' | 'strict-reviews'
  | 'void' | 'github-refused' | 'not-merged-after';

/** What the owner's merge answers. A merge whose tree couldn't be verified or didn't match is still `ok: true`: it merged. */
export type OwnerMergeResult =
  | { ok: true; mergeCommit: string; tree: 'verified' | 'mismatch' | 'unverified'; message: string }
  | { ok: false; code: OwnerMergeCode; message: string };

export interface MergeViewState {
  floorId: string;
  /** Whether this installation allows automatic merging at all. False unless the operator turned the gate on when starting the office. */
  gate: boolean;
  /** Set while the emergency stop is on, office-wide. */
  stopped?: { by: string; at: number; reason?: string };
  /** This floor's repository, when it has one. */
  repo?: string;
  policy?: RepoMergePolicy;
  /** The repositories with automatic merging on, anywhere in the office (admins only; others see their own). */
  allowlist: { repo: string; mode: MergeMode }[];
  prs: MergePr[];
  audit: AuditEntry[];
  at: number;
}

export type MergeClientMsg =
  | { t: 'merge.state' }
  /** Admin only, and only with the gate open. Sets this floor's repository policy; `mode: 'off'` turns it off. */
  | { t: 'merge.policy'; mode: MergeMode; authorization?: string; method?: MergeMethod; bases?: string[]; maxChangedLines?: number; maxFiles?: number; humanPaths?: string[] }
  /** Admin only. A yes to merging this pull request at this exact commit. */
  | { t: 'merge.approve'; pr: number; sha: string }
  | { t: 'merge.revoke'; pr: number }
  /** Anyone: stops every automatic merge in the office at once. Safe to press. */
  | { t: 'merge.stop'; reason?: string }
  /** Admin only. */
  | { t: 'merge.resume' };

export type MergeServerMsg =
  | { t: 'merge.state'; state: MergeViewState }
  | { t: 'merge.result'; ok: boolean; message: string };

/** What QA knows of a pull request, for the merge decision. */
export type MergeQa = Pick<PrAssessment, 'number' | 'sha' | 'state' | 'base' | 'title' | 'url'>;
