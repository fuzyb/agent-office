// Icathos Stage 4, the rollback decision and release clean-up (fuzyb/agent-office#42 §3.2 steps 6 to 8). Pure: no
// clock, no files, no processes. The launcher stub (S4-U2) feeds in what it has seen since it started the new shell
// and acts on the answer.
//
//   6. Health gate, all within 90 s: GET /api/health answers 200; GET /api/version answers the expected SHA; the
//      renderer sends `app.ready` after its first live snapshot.
//   7. Roll back if any gate fails, or the new shell exits within 2 minutes of starting.
//   8. Keep the last three releases; never remove the current or previous one, nor anything not named by a SHA.

export const GATE_MS = 90_000;
export const EXIT_WATCH_MS = 120_000;
export const KEEP_RELEASES = 3;

const SHA = /^[0-9a-f]{40}$/;

export type RollbackReason = 'exited' | 'wrong-version' | 'no-health' | 'no-version' | 'no-app-ready';

/** What the stub has seen of the new release since `startedAt` (all times in ms on one clock). */
export interface Observed {
  expectedSha: string;
  startedAt: number;
  now: number;
  /** GET /api/health has answered 200. */
  health: boolean;
  /** The SHA GET /api/version answered, or null if it hasn't answered. */
  version: string | null;
  /** The renderer has sent app.ready. */
  appReady: boolean;
  /** When the new shell exited, or null while it runs. */
  exitedAt: number | null;
}

export type Decision =
  /** Gates not all passed yet, still inside the 90 s. */
  | { kind: 'wait' }
  /** Every gate passed; still watching for an early exit until 2 minutes. */
  | { kind: 'watch' }
  /** Passed, and it ran past 2 minutes: the update is done. */
  | { kind: 'keep' }
  | { kind: 'rollback'; reason: RollbackReason };

export function decide(o: Observed): Decision {
  const elapsed = o.now - o.startedAt;
  const passed = o.health && o.version === o.expectedSha && o.appReady;
  if (o.exitedAt !== null && o.exitedAt - o.startedAt < EXIT_WATCH_MS) return { kind: 'rollback', reason: 'exited' };
  if (o.version !== null && o.version !== o.expectedSha) return { kind: 'rollback', reason: 'wrong-version' };
  if (passed) return elapsed >= EXIT_WATCH_MS ? { kind: 'keep' } : { kind: 'watch' };
  // Not all passed. A shell that exited after the watch window without passing never passed in time either.
  if (elapsed >= GATE_MS || o.exitedAt !== null) {
    if (!o.health) return { kind: 'rollback', reason: 'no-health' };
    if (o.version === null) return { kind: 'rollback', reason: 'no-version' };
    return { kind: 'rollback', reason: 'no-app-ready' };
  }
  return { kind: 'wait' };
}

const REASON_TEXT: Record<RollbackReason, string> = {
  exited: 'it closed within two minutes',
  'wrong-version': 'a different version answered',
  'no-health': "the office didn't answer",
  'no-version': "the office didn't say its version",
  'no-app-ready': "the map didn't load",
};

/** The banner the app opens on after a rollback. */
export function rollbackBanner(sha: string, reason: RollbackReason, previous: string): string {
  return `The update to ${sha.slice(0, 7)} didn't start (${REASON_TEXT[reason]}). You're back on ${previous.slice(0, 7)}.`;
}

export interface ReleaseFolder {
  /** The folder's name under releases\. */
  name: string;
  /** When it was staged (ms), for "the last three". */
  stagedAt: number;
}

/**
 * Which release folders the stub may remove: anything beyond the newest `keep` SHA-named folders, never the current or
 * previous release, never a release they depend on (`dependedOn`: release.ts `releasesDependedOn` for current and
 * previous, the folders their packages resolve into), and never a folder whose name isn't a SHA (it isn't ours to
 * judge). Packages live in the shared store outside releases\, so `dependedOn` is normally empty; it is required all
 * the same, so a release that holds packages itself can never be offered while the running or rollback release uses it.
 */
export function pruneCandidates(
  folders: readonly ReleaseFolder[],
  current: { sha: string; previous: string | null } | null,
  dependedOn: Iterable<string>,
  keep: number = KEEP_RELEASES,
): string[] {
  const protect = new Set([current?.sha, current?.previous, ...dependedOn].filter((s): s is string => typeof s === 'string'));
  const releases = folders.filter((f) => SHA.test(f.name)).sort((a, b) => b.stagedAt - a.stagedAt || a.name.localeCompare(b.name));
  return releases
    .slice(Math.max(0, keep))
    .map((f) => f.name)
    .filter((name) => !protect.has(name));
}
