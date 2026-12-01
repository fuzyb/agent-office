// FIXTURE DATA: a local feed for building and testing the map until a real feed is wired. Every snapshot says
// `origin.kind: 'fixture'`, and the map shows its label on screen. None of it describes a real worker, and no
// Stage 2 claim may rest on it. Shapes are the Backend contract's (see api-temporary.ts, TEMPORARY until #21
// merges; the contract's own fixtures are in icathos/server/fixtures.ts). Deterministic: one snapshot, then a
// fixed timeline of worker events, so runs and screenshots are the same every time. Names echo the mockup's.
// Like the contract's fixtures, everything here is frozen: copy before changing anything.
import type { DataOrigin, EventEnvelope, IcathosEvent, Snapshot, Worker } from './api-temporary.js';
import { deepFreeze, fold } from './store.js';

/** The fixture's "now" at t = 0. */
export const FIXTURE_EPOCH_MS = Date.parse('2026-12-01T19:00:00Z');
export const FIXTURE_EPOCH = 'scene-fixture-1';
/** The contract's fixture label (icathos/server/fake-adapter.ts FIXTURE_ORIGIN). */
export const FIXTURE_ORIGIN: DataOrigin = deepFreeze({ kind: 'fixture', label: 'FIXTURE: sample data, not live workers' });

const iso = (ms: number) => new Date(FIXTURE_EPOCH_MS + ms).toISOString();

const worker = (id: string, name: string, role: string, provider: Worker['provider'], state: Worker['state'], lastMessage: string | null): Worker => ({
  id,
  name,
  role,
  provider,
  state,
  lastMessage,
});

const BUILDER = worker('fx6-builder', 'Builder 2', 'builder', 'claude', 'working', 'Ruins pass done, lighting next');
const REVIEWER_K = worker('fx7-reviewer-k', 'Reviewer K', 'reviewer', 'codex', 'working', 'Fetching the PR head');

export function fixtureSnapshot(): Snapshot {
  return deepFreeze({
    apiVersion: 1,
    epoch: FIXTURE_EPOCH,
    seq: 0,
    generatedAt: iso(0),
    origin: FIXTURE_ORIGIN,
    // sorted by id, as the contract keeps them
    workers: [
      worker('fx1-chief', 'Claude Chief', 'chief', 'claude', 'working', 'Stage 2 plan is ready for you'),
      worker('fx2-codex-chief', 'Codex Chief', 'chief', 'codex', 'needs-you', 'Need your OK on a package'),
      worker('fx3-reviewer', 'Reviewer H', 'reviewer', 'codex', 'working', 'Reviewing 6 files'),
      // reported paused: Stage 2 shows no state for it (pause is Stage 3)
      worker('fx4-galexii-r1', 'Galexii R1', 'builder', 'claude', 'paused', 'Paused, work saved'),
      worker('fx5-designer', 'Designer', 'designer', 'claude', 'done', 'Unit art is in review'),
    ],
  });
}

/** The fixture's events, by milliseconds after start. */
export const FIXTURE_TIMELINE: readonly { readonly at: number; readonly event: IcathosEvent }[] = deepFreeze([
  { at: 1000, event: { type: 'worker.hired', worker: BUILDER } },
  { at: 7000, event: { type: 'worker.message', workerId: 'fx3-reviewer', text: 'Two findings: please look' } },
  { at: 8000, event: { type: 'worker.state', workerId: 'fx3-reviewer', state: 'needs-you' } },
  { at: 13_000, event: { type: 'worker.state', workerId: 'fx2-codex-chief', state: 'working' } },
  { at: 13_000, event: { type: 'worker.message', workerId: 'fx2-codex-chief', text: 'Package pinned' } },
  { at: 15_000, event: { type: 'worker.message', workerId: 'fx6-builder', text: 'Lighting pass done' } },
  { at: 17_000, event: { type: 'worker.left', workerId: 'fx5-designer' } },
  { at: 21_000, event: { type: 'worker.hired', worker: REVIEWER_K } },
  { at: 24_000, event: { type: 'worker.state', workerId: 'fx3-reviewer', state: 'working' } },
  { at: 26_000, event: { type: 'worker.state', workerId: 'fx6-builder', state: 'done' } },
]);

export interface FixtureFeed {
  snapshot(): Snapshot;
  /** The envelopes due by `ms` that have not been handed out yet, numbered in order after the snapshot. */
  due(ms: number): EventEnvelope[];
  /** The fixture "server's" own current snapshot: the answer to a resync. */
  current(): Snapshot;
}

export function createFixtureFeed(): FixtureFeed {
  let next = 0;
  // the "server side": its own snapshot, folded through every event it has handed out
  let server = fixtureSnapshot();
  return {
    snapshot: fixtureSnapshot,
    due(ms) {
      const out: EventEnvelope[] = [];
      while (next < FIXTURE_TIMELINE.length && FIXTURE_TIMELINE[next].at <= ms) {
        const { at, event } = FIXTURE_TIMELINE[next];
        const env: EventEnvelope = deepFreeze({ epoch: FIXTURE_EPOCH, seq: next + 1, at: iso(at), event });
        server = fold(server, env);
        out.push(env);
        next++;
      }
      return out;
    },
    current: () => server,
  };
}
