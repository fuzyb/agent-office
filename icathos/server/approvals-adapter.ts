// The approvals stream's server boundary (stage4-plan.md section 1.6), beside the v1
// `BackendAdapter` and the `TrackAdapter`, plus a FAKE in-memory backend for fixtures and tests.
//
// NOTHING EXECUTES. `FakeApprovalsBackend.approvalCommand` validates a command against the tray
// (`approvalRefusal`) and then answers `not-available`: no merge, no hold, no message, and no
// event. Running the commands is the office's job, after the owner check and the desktop-only
// route (S4-M4) and the owner's merge service (S4-M3).

import { own } from '../api/own.js';
import type { DataOrigin } from '../api/model.js';
import {
  APPROVALS_VERSION, applyApprovalEvent, emptyApprovals,
  type Approval, type ApprovalEvent, type ReadonlyApprovalEnvelope, type ReadonlyApprovalsSnapshot,
} from '../api/approvals.js';
import {
  approvalRefusal, parseApprovalsClientMessage,
  type ApprovalCommand, type ApprovalCommandResult, type ApprovalsServerMessage,
} from '../api/approvals-protocol.js';
import { FIXTURE_ORIGIN } from './fake-adapter.js';

export interface ApprovalsAdapter {
  approvalsSnapshot(): ReadonlyApprovalsSnapshot;
  /** Approval events after `seq` in `epoch` (possibly none), or `null` when a snapshot is needed. */
  approvalEventsSince(epoch: string, seq: number): readonly ReadonlyApprovalEnvelope[] | null;
  /** Run a validated command. Never rejects for a bad request; resolves to an error result. */
  approvalCommand(command: ApprovalCommand): Promise<ApprovalCommandResult>;
  subscribeApprovals(listener: (env: ReadonlyApprovalEnvelope) => void): () => void;
}

/** Answer one untrusted approvals client message (the whole approvals protocol, server side). */
export async function handleApprovalsMessage(adapter: ApprovalsAdapter, raw: unknown): Promise<ApprovalsServerMessage[]> {
  const msg = parseApprovalsClientMessage(raw);
  if (!msg) return [{ type: 'approvals-error', code: 'invalid-message', message: 'Not a valid Icathos approvals message.' }];
  if (msg.type === 'approvals-hello') {
    if (msg.approvalsVersion !== APPROVALS_VERSION) {
      return [{ type: 'approvals-error', code: 'unsupported-version', message: `Server speaks approvals v${APPROVALS_VERSION}, client sent v${msg.approvalsVersion}.` }];
    }
    if (msg.resume) {
      const events = adapter.approvalEventsSince(msg.resume.epoch, msg.resume.seq);
      if (events) return [{ type: 'approvals-resumed', id: msg.id, epoch: msg.resume.epoch, fromSeq: msg.resume.seq, events }];
    }
    return [{ type: 'approvals-snapshot', id: msg.id, snapshot: adapter.approvalsSnapshot() }];
  }
  let result: ApprovalCommandResult;
  try {
    result = await adapter.approvalCommand(msg.command);
  } catch {
    result = { ok: false, code: 'not-available', message: 'The command could not be run.', reasons: [] };
  }
  return [{ type: 'approval-command-result', id: msg.id, result }];
}

export interface FakeApprovalsOptions {
  epoch: string;
  now: () => number;
  origin?: DataOrigin;
  /** Whether approvals are in the feed at all; default `true`. */
  inFeed?: boolean;
  logLimit?: number;
}

/** The answer every valid command gets here: the contract exists, nothing runs it yet. */
export const NOT_WIRED = 'Approvals are not wired to the office in this build. Nothing was merged, held, released or sent.';

/**
 * FAKE approvals backend: in-memory and deterministic, with no processes, files, network or model
 * calls. Everything it serves is labelled `origin.kind: 'fixture'` unless a test says otherwise.
 * `put` and `remove` stand in for what the office's QA service will feed (S4-M5).
 */
export class FakeApprovalsBackend implements ApprovalsAdapter {
  private snap: ReadonlyApprovalsSnapshot;
  private log: ReadonlyApprovalEnvelope[] = [];
  private readonly listeners = new Set<(env: ReadonlyApprovalEnvelope) => void>();
  private readonly logLimit: number;

  constructor(private readonly opts: FakeApprovalsOptions) {
    this.logLimit = opts.logLimit ?? 500;
    this.snap = emptyApprovals(opts.epoch, this.iso(), opts.origin ?? FIXTURE_ORIGIN, opts.inFeed ?? true);
  }

  approvalsSnapshot(): ReadonlyApprovalsSnapshot {
    return this.snap;
  }

  approvalEventsSince(epoch: string, seq: number): readonly ReadonlyApprovalEnvelope[] | null {
    if (epoch !== this.snap.epoch || seq > this.snap.seq) return null;
    if (seq === this.snap.seq) return Object.freeze([]);
    const first = this.log[0];
    if (!first || first.seq > seq + 1) return null;
    return Object.freeze(this.log.filter((e) => e.seq > seq));
  }

  subscribeApprovals(listener: (env: ReadonlyApprovalEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async approvalCommand(c: ApprovalCommand): Promise<ApprovalCommandResult> {
    return this.check(c);
  }

  /** The synchronous core of `approvalCommand`: the tray's refusal, else `not-available`. Never changes state. */
  check(c: ApprovalCommand): ApprovalCommandResult {
    return approvalRefusal(this.snap.approvals, c) ?? { ok: false, code: 'not-available', message: NOT_WIRED, reasons: [] };
  }

  // ── Drivers (stand-ins for the office's QA feed) ───────────────────────────

  put(a: Approval): number {
    return this.emit({ type: 'approval.upsert', approval: a });
  }

  remove(id: string): number {
    return this.emit({ type: 'approval.remove', approvalId: id });
  }

  private emit(event: ApprovalEvent): number {
    const env = own({ epoch: this.snap.epoch, seq: this.snap.seq + 1, at: this.iso(), event });
    this.snap = applyApprovalEvent(this.snap, env);
    this.log.push(env);
    if (this.log.length > this.logLimit) this.log.splice(0, this.log.length - this.logLimit);
    for (const l of this.listeners) l(env);
    return env.seq;
  }

  private iso(): string {
    return new Date(this.opts.now()).toISOString();
  }
}
