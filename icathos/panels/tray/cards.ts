// What the Approvals tray shows for one item: a UI view model, NOT a contract type.
//
// The API (#21 at 69b7fa2) has no approvals model yet; until it does, the tray says "not in the feed
// yet" and shows no items. When Backend adds approvals to the feed, the host maps each one onto this
// shape (a contract request has been raised through the Claude Chief). The preview fills it with
// clearly labelled FIXTURE samples only.

export type ApprovalKind = 'merge' | 'decision' | 'packages' | 'spending' | 'deploy';
export type VerdictState = 'approved' | 'changes-requested' | 'pending' | 'none' | 'unknown';
export type ChecksState = 'passing' | 'failing' | 'pending' | 'none' | 'unknown';
export type RiskLevel = 'low' | 'medium' | 'high' | 'owner-only' | 'unknown';

export interface ApprovalCard {
  readonly id: string;
  readonly kind: ApprovalKind;
  readonly title: string;
  /** Who asks and where, e.g. "Reviewer H · PR #1 · example/fixture". */
  readonly from: string;
  /** What changed, in plain words; null when nobody wrote one. */
  readonly summary: string | null;
  readonly verdict: { readonly state: VerdictState; readonly by: string | null };
  readonly checks: ChecksState;
  readonly risk: RiskLevel;
  /** Payments, spending, packages and governance always need the owner. */
  readonly ownerOnly: boolean;
  /** The exact head the approval would be for; null when unknown. */
  readonly head: string | null;
}
