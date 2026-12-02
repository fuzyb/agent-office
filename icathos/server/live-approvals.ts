// LIVE approvals adapter (Stage 4, S4-M5): the API v2 approvals stream (icathos/api/approvals.ts, the contract
// from fuzyb/agent-office#56) built from Agent Office's read-only observer feed, the same frames the v1 and track
// adapters read. The shape is the one Sky approved: icathos/docs/stage4-m5-shape.md (fuzyb/ai-operations-hq#26
// 7338967549).
//
// - A card is a pull request whose office QA state is `ready`, with checks counted on its exact head and nothing
//   failed, pending or missing, and at least one review that counts at that head. Its fields come from the
//   observer's `qa` entry, the floor's repository and the pull request's title (§2 of the doc).
// - A pull request that leaves `ready`, closes, or moves to a new head loses its card (`approval.remove`). A floor
//   without a repository gives no cards. A record that isn't a true one (`approvalProblem`) is left out, never
//   repaired.
// - `summary`, `mergeOrder` and `heldBy` are null and `media` is empty: no source for them yet (holds are S4-M4).
// - Read-only: every command is checked against the current cards and then answered `not-available`. Nothing here
//   merges, asks, holds, releases or sends anything; the office's command route is S4-M4, on Sky's OK.
//
// One epoch per feed state: a fresh observer snapshot is reconciled into events, so the stream's seq stays
// contiguous. Only a change of `inFeed` (an observer with or without the QA list) starts a new epoch, and the
// transport is told (`onReset`) so connected clients get a fresh snapshot.

import {
  REPO, applyApprovalEvent, approvalIdOf, approvalProblem, emptyApprovals,
  type Approval, type ApprovalEvent, type ReadonlyApprovalsEnvelope, type ReadonlyApprovalsSnapshot,
} from '../api/approvals.js';
import { checkApprovalCommand, parseApprovalCommand, type ApprovalCommandResult } from '../api/approvals-protocol.js';
import { own } from '../api/own.js';
import { LIVE_ORIGIN } from './live-adapter.js';
import { ObserverCursor, type IngestResult, type ObsEvent, type ObsQaPr, type ObsRisk, type ObsSnapshot } from './observer-wire.js';

/** The office's risk categories, in plain words for the card. */
export const RISK_WORDS: Readonly<Record<ObsRisk, string>> = Object.freeze({
  'ci-workflow': 'It changes CI workflows (what runs with the repository’s credentials).',
  install: 'It changes how the app is installed or deployed.',
  dependencies: 'It changes dependencies.',
  security: 'It touches authentication, accounts, secrets or permissions.',
  source: 'It changes source code.',
  tests: 'It changes tests.',
  docs: 'It changes documentation.',
  other: 'It changes other files.',
  unknown: 'Its file list is incomplete or unknown.',
});

/** One observer QA entry as an `Approval` card, or null when it isn't one (not ready, no repository, not a true record). */
export function approvalFromQa(q: ObsQaPr, repo: string | null, title: string | undefined): Approval | null {
  if (q.state !== 'ready' || repo === null || !REPO.test(repo)) return null;
  const k = q.checks;
  if (!k.exact || k.failed > 0 || k.pending > 0 || k.missing > 0) return null;
  if (q.reviews.length === 0) return null;
  const name = typeof title === 'string' && title.trim() !== '' ? title.slice(0, 200) : `Pull request ${q.number}`;
  const a: Approval = {
    id: approvalIdOf(repo, q.number), kind: 'pr', repo, pr: q.number, headSha: q.sha, title: name, summary: null,
    verdict: { state: 'approve', reviews: q.reviews.map((r) => ({ reviewer: r.reviewer, provider: r.provider, at: new Date(r.at).toISOString() })) },
    checks: 'passing',
    risk: [...new Set(q.risk.map((r) => RISK_WORDS[r]))],
    ownerOnly: [...q.ownerOnly],
    mergeOrder: null, heldBy: null, media: [], source: 'office', updatedAt: q.updatedAt,
  };
  return approvalProblem(a) === null ? a : null;
}

export interface LiveApprovalsOptions {
  /** This adapter's epoch prefix (one server lifetime). */
  epoch: string;
  now: () => number;
  logLimit?: number;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class LiveApprovalsAdapter {
  private snap: ReadonlyApprovalsSnapshot;
  private log: ReadonlyApprovalsEnvelope[] = [];
  private readonly listeners = new Set<{ event: (env: ReadonlyApprovalsEnvelope) => void; reset?: () => void }>();
  private readonly cursor = new ObserverCursor();
  private generation = 0;
  private readonly repos = new Map<string, string | null>();
  private readonly titles = new Map<string, Map<number, string>>();
  private readonly qa = new Map<string, ObsQaPr[]>();
  /** Each floor's cards, by id. */
  private readonly cards = new Map<string, Set<string>>();
  private readonly logLimit: number;

  constructor(private readonly opts: LiveApprovalsOptions) {
    this.logLimit = opts.logLimit ?? 500;
    this.snap = emptyApprovals(opts.epoch, this.iso(), LIVE_ORIGIN, false);
  }

  // ── The approvals stream ───────────────────────────────────────────────────

  approvalsSnapshot(): ReadonlyApprovalsSnapshot {
    return this.snap;
  }

  /** Events after `seq` in `epoch` (possibly none), or null when a snapshot is needed. */
  approvalsEventsSince(epoch: string, seq: number): readonly ReadonlyApprovalsEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq || seq < 0) return null;
    if (seq === this.snap.seq) return Object.freeze([]);
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null;
    return Object.freeze(this.log.filter((e) => e.seq > seq));
  }

  /** `onReset`: a new epoch began (the feed came in or went out); send the client a fresh snapshot. */
  subscribeApprovals(listener: (env: ReadonlyApprovalsEnvelope) => void, onReset?: () => void): () => void {
    const entry = { event: listener, reset: onReset };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  /** Read-only: a command is checked against the current cards, then answered `not-available`. Nothing runs it. */
  async approvalCommand(raw: unknown): Promise<ApprovalCommandResult> {
    const c = parseApprovalCommand(raw);
    if (!c) return { ok: false, code: 'invalid', message: 'Not a valid approval command.' };
    const refused = checkApprovalCommand(this.snap, c);
    if (refused) return { ok: false, ...refused };
    return { ok: false, code: 'not-available', message: "Nothing runs approvals yet: the office's command route comes with S4-M4." };
  }

  // ── The observer feed ──────────────────────────────────────────────────────

  observerResume(): string | null {
    return this.cursor.resume();
  }

  ingest(event: string, data: unknown): IngestResult {
    return this.cursor.ingest(event, data, { rebuild: (s) => this.rebuild(s), apply: (e) => this.apply(e) });
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private rebuild(s: ObsSnapshot): void {
    const inFeed = s.qa !== null;
    if (inFeed !== this.snap.inFeed) {
      this.generation++;
      this.snap = emptyApprovals(`${this.opts.epoch}-${this.generation}`, this.iso(), LIVE_ORIGIN, inFeed);
      this.log = [];
      this.cards.clear();
      for (const l of this.listeners) l.reset?.();
    }
    const before = [...this.cards.keys()];
    this.repos.clear();
    this.titles.clear();
    this.qa.clear();
    for (const f of s.floors) this.repos.set(f.id, f.repo);
    for (const p of s.pulls) this.titleMap(p.floor).set(p.number, p.title ?? '');
    for (const q of s.qa ?? []) this.qa.set(q.floor, [...(this.qa.get(q.floor) ?? []), q]);
    // Floors that had cards first (so a card that moved floors is let go before it is taken), then the rest.
    for (const f of new Set([...before, ...this.repos.keys(), ...this.qa.keys()])) this.refresh(f);
  }

  private apply(e: ObsEvent): void {
    if (e.t === 'floor') {
      this.repos.set(e.floor.id, e.floor.repo);
      this.refresh(e.floor.id);
    } else if (e.t === 'floor.gone') {
      this.repos.delete(e.id);
      this.titles.delete(e.id);
      this.qa.delete(e.id);
      this.refresh(e.id);
    } else if (e.t === 'pulls') {
      this.titles.set(e.floor, new Map(e.pulls.map((p) => [p.number, p.title ?? ''])));
      this.refresh(e.floor);
    } else if (e.t === 'qa') {
      if (e.prs.length) this.qa.set(e.floor, e.prs);
      else this.qa.delete(e.floor);
      this.refresh(e.floor);
    }
    // Workers, tasks, limits and meetings are v1 and track facts (live-adapter.ts, live-track.ts).
  }

  private titleMap(floor: string): Map<number, string> {
    let m = this.titles.get(floor);
    if (!m) this.titles.set(floor, (m = new Map()));
    return m;
  }

  /** A floor's cards now: the ready pull requests, upserted when changed, removed when gone. */
  private refresh(floor: string): void {
    if (!this.snap.inFeed) return;
    const repo = this.repos.get(floor) ?? null;
    const titles = this.titles.get(floor);
    const want = new Map<string, Approval>();
    for (const q of this.qa.get(floor) ?? []) {
      const a = approvalFromQa(q, repo, titles?.get(q.number));
      if (a) want.set(a.id, a);
    }
    const had = this.cards.get(floor) ?? new Set<string>();
    for (const id of had) if (!want.has(id)) this.emit({ type: 'approval.remove', approvalId: id });
    for (const [id, a] of want) {
      if (!same(this.snap.approvals.find((x) => x.id === id), a)) this.emit({ type: 'approval.upsert', approval: a });
    }
    if (want.size) this.cards.set(floor, new Set(want.keys()));
    else this.cards.delete(floor);
  }

  private emit(event: ApprovalEvent): number {
    const env = own({ epoch: this.snap.epoch, seq: this.snap.seq + 1, at: this.iso(), event });
    this.snap = applyApprovalEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l.event(env);
    return env.seq;
  }

  private iso(): string {
    return new Date(this.opts.now()).toISOString();
  }
}
