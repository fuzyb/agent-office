// The owner's own merge, from the Icathos desktop app (Stage 4, S4-M3). Built exactly to the approved design,
// icathos/docs/stage4-m3-design.md (Sky: "M3 paths OK, all (a)", fuzyb/ai-operations-hq#26 7351812539).
//
// It is a PERSON's merge: Sky clicked Approve and merge and typed the PR number. So it needs neither the operator gate
// (AGENT_OFFICE_AUTOMERGE) nor a repository policy, which are for merging without a person. Everything else the
// automatic merge checks, it checks too, in the same order, asked of GitHub again just before:
// - the emergency stop blocks it (Decision 9), and a stop or resume during the checks voids the attempt;
// - the exact approved head, open, not a draft, not a fork, into `main` only (M3-a);
// - the head-pinned diff fully seen; owner-only reasons (GOVERNANCE paths, billing or spending) from that diff, never
//   the card, and then the owner's exact second line;
// - the login may merge; the base has required checks AND its protection is enforced for administrators (M3-e);
// - GitHub calls it MERGEABLE and CLEAN; the tree pre-check (`behind_by` 0);
// - QA ready at this exact commit, and workers' reviews of this exact commit only (M3-c): a person's recorded review
//   carries a session-chosen name, so it never counts here;
// - the tree post-check after the merge: recorded and alerted, never reverted (M3-b).
//
// The owner rule is asked again (`recheck`, the route's own `ownerGate` and `fromDesktop`), with the stop and the
// revision, after EVERY wait and in the last look; nothing is awaited between the last look and the merge call.
// Every attempt is in the floor's append-only record; a record that can't be written before the merge means no merge.
//
// It has no socket message, no worker route, no MCP tool and no timer. Its only caller is the owner route
// (src/server/http/routes/icathos.ts). It never calls GitHub.merge() (the classic dialog's call): only MergeOps.merge.

import { financialReasons } from '../../shared/financial.js';
import { filesOfDiff, isGovernance, isSensitive, STRICT_REVIEWS } from '../../shared/merge.js';
import type { AuditEntry, AuditKind, AuditReview, OwnerMergeCode, OwnerMergeResult } from '../../shared/protocol/merge.js';
import type { GhPull } from '../../shared/protocol.js';
import { FILES_SEEN_MAX } from '../../shared/qa.js';
import type { MergeOps } from '../gh-merge.js';
import { OWNER_ONLY_CONFIRM } from '../http/routes/icathos-owner.js';
import type { MergeQaSource } from './service.js';
import type { FloorMergeStore, MergePolicyStore } from './store.js';

/** The only branch the owner merges into from the app (Decision M3-a). Anything else is merged on GitHub. */
export const OWNER_BASES: readonly string[] = ['main'];

/** The owner route's rule, asked again: `null` while the caller is still the named owner, on the desktop with this run's proof. */
export type OwnerRecheck = () => { code: string; message: string } | null;

export interface OwnerMergeRequest {
  repo: string;
  pr: number;
  headSha: string;
  /** The PR number, as typed. */
  confirm: string;
  /** The second line, as typed, for an owner-only change. */
  ownerOnlyConfirm: string | null;
  /** The session's owner account: never a typed name. */
  by: { id: string; name: string };
  source: 'icathos-desktop';
  recheck: OwnerRecheck;
}

export interface OwnerMergeDeps {
  floorId: string;
  /** This floor's repository, owner/name. */
  repo(): string | undefined;
  /** The floor's record and in-flight set: the same ones the automatic merge uses. */
  store: FloorMergeStore;
  /** The emergency stop and its revision. */
  policy: Pick<MergePolicyStore, 'stopped' | 'revision'>;
  qa: Pick<MergeQaSource, 'reassess'>;
  pulls(): GhPull[];
  ops: Pick<MergeOps, 'pull' | 'canMerge' | 'diff' | 'merge' | 'compare' | 'treeOf' | 'adminsEnforced'>;
  checks: { requiredChecks(base: string, fresh?: boolean): Promise<string[] | null> };
  toast(text: string): void;
  /** Tells the floor its merge view changed. */
  push(): void;
}

class Refused extends Error {
  constructor(
    readonly code: OwnerMergeCode,
    message: string,
    readonly reasons: string[] = [message],
  ) {
    super(message);
  }
}

const NOTHING = 'Nothing was merged.';
const ON_GITHUB = 'Merge it on GitHub.';
const some = (list: readonly string[], n = 5) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;

export class OwnerMergeService {
  constructor(private d: OwnerMergeDeps) {}

  /** One owner click on Approve and merge. Never throws: every outcome is an answer, and every attempt is in the record. */
  async merge(r: OwnerMergeRequest): Promise<OwnerMergeResult> {
    const repo = this.d.repo() ?? '';
    const sha = r.headSha;
    const key = `${r.pr}@${sha}`;
    const line = (kind: AuditKind, e: Partial<AuditEntry> = {}): AuditEntry => ({ at: Date.now(), repo, kind, by: r.by.name, byId: r.by.id, pr: r.pr, sha, ...e });
    const refuse = (code: OwnerMergeCode, message: string, reasons: string[] = [message]): OwnerMergeResult => {
      try {
        this.d.store.add(line('owner-refused', { ok: false, code, reasons }));
      } catch {
        // the refusal stands either way; nothing was merged
      }
      this.d.push();
      return { ok: false, code, message };
    };

    // The stop, the revision and the owner rule, as they are when this begins. Asked again after every wait.
    const rev = this.d.policy.revision;
    const look = () => {
      const stopped = this.d.policy.stopped;
      if (stopped) throw new Refused('stopped', `Emergency stop is on (${stopped.by}${stopped.reason ? `: ${stopped.reason}` : ''}): nothing merges until an admin resumes it. ${NOTHING}`);
      if (this.d.policy.revision !== rev) throw new Refused('void', `The emergency stop or the merge policy changed during the checks, so this attempt is void. ${NOTHING}`);
      const no = r.recheck();
      if (no) throw new Refused(no.code === 'desktop-only' ? 'desktop-only' : 'not-owner', `${no.message} ${NOTHING}`);
    };

    // Steps 1 to 4, before anything is claimed or asked of GitHub.
    try {
      look();
      if (!repo || repo.toLowerCase() !== String(r.repo).toLowerCase()) throw new Refused('unknown-approval', `That pull request isn't on this floor's repository. ${NOTHING}`);
      if (!Number.isSafeInteger(r.pr) || r.pr <= 0 || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Refused('refused', `That isn't a pull request and a commit. ${NOTHING}`);
      if (typeof r.confirm !== 'string' || r.confirm.trim() !== String(r.pr)) throw new Refused('confirm-mismatch', `Type the pull request number (${r.pr}) to confirm. ${NOTHING}`);
      if (this.d.store.merged.has(key)) throw new Refused('already-merged', `This commit was already merged. ${NOTHING}`);
      if (this.d.store.inFlight.size) throw new Refused('busy', 'Another merge on this floor is running. Try again when it finishes.');
    } catch (e) {
      return e instanceof Refused ? refuse(e.code, e.message, e.reasons) : refuse('refused', `The merge check stopped unexpectedly. ${NOTHING}`);
    }

    this.d.store.inFlight.add(key);
    let asked = false;
    try {
      // 5. The click, in the record, before anything else. If it can't be written, nothing happens.
      try {
        this.d.store.add(line('owner-approve-click', { method: 'squash', source: 'icathos-desktop' }));
      } catch {
        throw new Refused('audit-failed', `The office's record couldn't be written, so ${NOTHING.toLowerCase()}`);
      }

      // 6. Everything again, from GitHub, not from the last sync.
      const fresh = await this.d.ops.pull(r.pr).catch((e: unknown) => {
        throw new Refused('refused', `The pull request couldn't be read from GitHub (${String((e as Error)?.message ?? e).slice(0, 120)}). ${NOTHING}`);
      });
      look();
      if (fresh.repo.toLowerCase() !== repo.toLowerCase()) throw new Refused('unknown-approval', `It belongs to ${fresh.repo || 'an unknown repository'}, not ${repo}. ${NOTHING}`);
      if (fresh.state !== 'OPEN') throw new Refused('not-open', `It is ${fresh.state.toLowerCase() || 'not open'}. ${NOTHING}`);
      if (fresh.draft) throw new Refused('not-open', `It is a draft. ${NOTHING}`);
      if (fresh.head !== sha) throw new Refused('head-moved', `Changed since you looked: the head is now ${fresh.head.slice(0, 7)}. ${NOTHING}`);
      if (fresh.fork) throw new Refused('fork', `It comes from a fork. ${ON_GITHUB}`);
      if (!OWNER_BASES.includes(fresh.base)) throw new Refused('base', `It targets ${fresh.base}; the app merges into main only. ${ON_GITHUB}`);
      const base = fresh.base;

      // 7. The change itself, pinned to this commit, fully seen.
      const diff = await this.d.ops.diff(base, sha).catch(() => {
        throw new Refused('diff-unreadable', `Its changes couldn't be read from GitHub, so what it touches is unknown. ${NOTHING}`);
      });
      look();
      const files = filesOfDiff(diff);
      if (!files.length || files.length >= FILES_SEEN_MAX) throw new Refused('files-unseen', `Some of its files can't be seen, so merge it on GitHub. ${NOTHING}`);

      // 8. Owner-only, from the diff and not from the card: the rules themselves, and billing, payments or spending.
      const rules = files.filter(isGovernance);
      const ownerOnly = [
        ...(rules.length ? [`it changes the rules or the safeguards (${some(rules)})`] : []),
        ...financialReasons({ files, diff, title: this.d.pulls().find((p) => p.number === r.pr)?.title }),
      ];
      if (ownerOnly.length && (typeof r.ownerOnlyConfirm !== 'string' || r.ownerOnlyConfirm.trim() !== OWNER_ONLY_CONFIRM)) {
        throw new Refused('owner-only-confirm', `This is an owner-only change: ${ownerOnly[0]}. Type "${OWNER_ONLY_CONFIRM}" to confirm. ${NOTHING}`, ownerOnly);
      }

      // 9. The login may merge here.
      const canMerge = await this.d.ops.canMerge().catch(() => {
        throw new Refused('no-permission', `It couldn't confirm the office's GitHub login may merge here. ${NOTHING}`);
      });
      look();
      if (!canMerge) throw new Refused('no-permission', `The GitHub login the office runs as may not merge in this repository. ${NOTHING}`);

      // 10. GitHub would enforce the checks, and on this login too (M3-e).
      const required = await this.d.checks.requiredChecks(base, true).catch(() => null);
      look();
      if (!required || required.length === 0) throw new Refused('no-required-checks', `${base} has no readable required checks, so GitHub wouldn't enforce them. ${NOTHING}`);
      const enforced = await this.d.ops.adminsEnforced(base).catch(() => false);
      look();
      if (!enforced) throw new Refused('not-enforced', `${base}'s protection isn't enforced for administrators, so GitHub wouldn't hold this merge to it. ${NOTHING}`);

      // 11. GitHub's own merge state.
      if (fresh.mergeState === 'BEHIND') throw new Refused('behind', `Behind ${base}: ask for changes ("merge ${base}"), then look again. ${NOTHING}`);
      if (fresh.mergeable !== 'MERGEABLE' || fresh.mergeState !== 'CLEAN') throw new Refused('not-mergeable', `GitHub doesn't call it mergeable (${fresh.mergeable}, ${fresh.mergeState}). ${NOTHING}`);

      // 12. The tree pre-check: the head already contains the base's tip, so a squash is exactly the head's tree.
      const cmp = await this.d.ops.compare(base, sha).catch(() => {
        throw new Refused('refused', `It couldn't compare the head with ${base}, so the tree can't be checked. ${NOTHING}`);
      });
      look();
      if (cmp.behindBy > 0) throw new Refused('behind', `Behind ${base} by ${cmp.behindBy} commit${cmp.behindBy === 1 ? '' : 's'}: ask for changes ("merge ${base}"), then look again. ${NOTHING}`);
      if (cmp.aheadBy <= 0) throw new Refused('refused', `There's nothing to merge: it adds nothing to ${base}. ${NOTHING}`);

      // 13. QA, worked out again now: the required checks of exactly this commit.
      const again = await this.d.qa.reassess(r.pr).catch(() => {
        throw new Refused('not-ready', `The checks and the reviews of this commit couldn't be confirmed. ${NOTHING}`);
      });
      look();
      if (!again || again.sha !== sha) throw new Refused('head-moved', `Changed since you looked: the head moved while the checks were confirmed. ${NOTHING}`);
      if (again.state !== 'ready') throw new Refused('not-ready', `Not ready: ${again.state}${again.reasons[0] ? ` (${again.reasons[0]})` : ''}. ${NOTHING}`);

      // 14. Workers' reviews of exactly this commit (M3-c): a person's recorded review never counts here.
      const counting = again.evidence.filter((e) => e.status === 'counts' && e.sha === sha && e.kind === 'worker');
      const reviewers = new Set(counting.map((e) => e.reviewerId ?? e.id));
      if (!reviewers.size) throw new Refused('no-review', `No independent review of this exact commit by a reviewing worker. (A person's recorded review doesn't count toward the app's merge.) ${NOTHING}`);
      if (files.some(isSensitive) && reviewers.size < STRICT_REVIEWS) throw new Refused('strict-reviews', `A sensitive change needs ${STRICT_REVIEWS} different reviewing workers at this commit, and it has ${reviewers.size}. ${NOTHING}`);
      const reviews: AuditReview[] = counting.map((e) => ({ reviewer: e.reviewerName ?? e.reviewerId ?? e.id, ...(e.reviewerProvider ? { provider: e.reviewerProvider } : {}), kind: 'worker', at: e.at }));

      // 15. The last look. From here to the merge call nothing is awaited: the record line is synchronous (appendFileSync).
      look();
      if (!OWNER_BASES.includes(base)) throw new Refused('base', `${base} isn't a branch the app merges into. ${NOTHING}`);
      // 16. The record, before GitHub is asked. If it can't be written, nothing is merged.
      try {
        this.d.store.add(line('owner-merging', { base, baseSha: cmp.baseSha, requiredChecks: required, reviews, reasons: [`asking GitHub to merge (squash, matching head ${sha.slice(0, 7)})`] }));
      } catch {
        throw new Refused('audit-failed', `The office's record couldn't be written, so ${NOTHING.toLowerCase()}`);
      }
      // 17. `gh pr merge <n> --squash --match-head-commit <sha>`: GitHub refuses it if the head moved or a rule isn't met.
      asked = true;
      const merging = this.d.ops.merge(r.pr, sha, 'squash');
      try {
        await merging;
      } catch (e) {
        throw new Refused('github-refused', `GitHub refused the merge: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
      }

      // 18. Whatever GitHub says now is the truth.
      const after = await this.d.ops.pull(r.pr).catch(() => undefined);
      if (!after || after.state !== 'MERGED' || !after.mergeCommit || !/^[0-9a-f]{40}$/.test(after.mergeCommit)) {
        throw new Refused('not-merged-after', "GitHub didn't report it merged. Look at the pull request on GitHub before trying again.");
      }
      const mergeCommit = after.mergeCommit;
      let recorded = this.tryAdd(line('owner-merged', { ok: true, mergeCommit, reasons: [`merged by ${r.by.name} from the Icathos desktop app (squash)`] }));

      // 19. The tree post-check: recorded and alerted, never reverted (M3-b).
      let tree: 'verified' | 'mismatch' | 'unverified';
      let headTree: string | undefined;
      let mergeTree: string | undefined;
      try {
        headTree = await this.d.ops.treeOf(sha);
        mergeTree = await this.d.ops.treeOf(mergeCommit);
        tree = headTree === mergeTree ? 'verified' : 'mismatch';
      } catch {
        tree = 'unverified';
      }
      recorded = this.tryAdd(line(tree === 'verified' ? 'tree-verified' : tree === 'mismatch' ? 'tree-mismatch' : 'tree-unverified', { ok: tree === 'verified', mergeCommit, ...(headTree ? { headTree } : {}), ...(mergeTree ? { mergeTree } : {}) })) && recorded;
      if (tree === 'mismatch') this.d.toast(`⚠️ PR #${r.pr} merged, but its merged tree isn't the head that was approved: look at it, and open a revert PR if it's wrong`);
      const said =
        tree === 'verified'
          ? `Merged PR ${r.pr} at ${sha.slice(0, 7)}; the merged tree is exactly the head you approved.`
          : tree === 'mismatch'
            ? `Merged, but the merged tree isn't the head you approved: ${base} moved during the merge. Nothing was reverted. Open a revert PR if it's wrong.`
            : `Merged PR ${r.pr} at ${sha.slice(0, 7)}, but the merged tree couldn't be read to verify it.`;
      return { ok: true, mergeCommit, tree, message: recorded ? said : `${said} The office's record couldn't be fully written.` };
    } catch (e) {
      if (e instanceof Refused) return refuse(e.code, e.message, e.reasons);
      // Anything unexpected: still one refusal line, and the claim released below.
      return refuse('refused', asked ? `The merge check stopped after GitHub was asked to merge. Look at the pull request on GitHub.` : `The merge check stopped unexpectedly. ${NOTHING}`);
    } finally {
      this.d.store.inFlight.delete(key);
      this.d.push();
    }
  }

  /** A line about something that already happened: reported if it can't be written, never thrown. */
  private tryAdd(e: AuditEntry): boolean {
    try {
      this.d.store.add(e);
      return true;
    } catch {
      return false;
    }
  }
}
