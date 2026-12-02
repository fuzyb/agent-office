// The map's feed, on the Backend contract (icathos/api; on this work-in-progress branch fuzyb/agent-office#21 is merged LOCALLY ONLY).
//
// Exactly as icathos/api/README.md describes the Scene's integration: one ClientStore, talking to the contract's
// fixture backend (icathos/server/fixtures.ts) through `handleClientMessage`, with the backend's pushes fed back
// as `events`. Everything it serves says `origin.kind: 'fixture'`, and the map shows that label. No protocol of
// the scene's own: resyncs, coverage of every gap seen, and frozen state are the ClientStore's.
//
// Recovery policy (the Backend desk's alignment answer): snapshot-only. The transport passes each hello on with
// `resume: null`, keeping the ClientStore's own id, so the backend answers with a fresh snapshot that the store
// accepts as the correlated reply. Epoch and seq, duplicates, and "never live while a gap is unresolved" stay the
// ClientStore's. No API type is replaced or extended.
//
// Two scene-side additions, both fixture-only: replies arrive after a short delay (as over a real transport, and
// so a resync is visible on screen), and a deterministic timeline drives the fake backend through its own driver
// methods and commands (a worker sent home, one hired, state reports and messages), so units walk and states
// change. None of it is evidence of live states.
import { ClientStore, type SyncStatus } from '../../api/client.js';
import type { ReadonlyEnvelope, ReadonlySnapshot } from '../../api/events.js';
import type { Worker } from '../../api/model.js';
import type { ClientMessage, ServerMessage } from '../../api/protocol.js';
import { handleClientMessage } from '../../server/adapter.js';
import type { FakeBackend } from '../../server/fake-adapter.js';
import { FIXTURE_NOW, createFixtureApprovals, createFixtureBackend } from '../../server/fixtures.js';
import type { ReadonlyApprovalsSnapshot } from '../../api/approvals.js';

/** How a state change reached the map: a snapshot places units where they are; events make them walk. */
export type ChangeKind = 'snapshot' | 'events' | 'status';

/** What the map and the panels read: one ClientStore, with the status to show, whichever backend feeds it. */
export interface FeedSource {
  /** 'fixture': sample data (dev and preview), labelled so on screen; 'live': the office's read-only observer. */
  readonly mode: 'fixture' | 'live';
  readonly store: ClientStore;
  /**
   * The status to show: the store's, except that a live feed is never 'live' while its link to the office is
   * down (connecting before the first answer, resyncing while it reconnects).
   */
  readonly status: SyncStatus;
  /**
   * The state to show: the store's, except that a live feed has none until the office first answers (so the map
   * and the panels both say "connecting", with no figures).
   */
  readonly state: ReadonlySnapshot | null;
  /** Called every frame with the ms since start: the fixture runs its timeline; a live feed does its own timing. */
  tick(ms: number): void;
  /** The feed's clock (epoch ms), which the panels age readings by. */
  now(): number;
  /** Hear every change (state or status); returns a function that stops hearing them. */
  subscribe(fn: (state: ReadonlySnapshot | null, status: SyncStatus, kind: ChangeKind) => void): () => void;
  /** Test hook: a push from `ahead` positions on (2 = one event missed), as a dropped message would cause. */
  injectGap(ahead?: number): void;
  /** Teardown: close any connection and stop any timer. Safe to call more than once. */
  dispose(): void;
  /**
   * The API v2 approvals stream this feed carries (icathos/api/approvals.ts): the contract's fixture with the
   * fixture feed (labelled so), the office's own with the live feed (icathos/server/live-approvals.ts, from the same
   * observer frames). The panels' Approvals button and tray read it.
   */
  readonly approvals: ApprovalsFeed;
}

/** One approvals stream: the latest snapshot, and a way to hear it change. */
export interface ApprovalsFeed {
  readonly state: ReadonlyApprovalsSnapshot;
  /** Hear every change; returns a function that stops hearing them. */
  subscribe(fn: (state: ReadonlyApprovalsSnapshot) => void): () => void;
}

/** The fixture feed, with what its tests look at. */
export interface FixtureFeedSource extends FeedSource {
  readonly mode: 'fixture';
  readonly backend: FakeBackend;
  /** Every message the transport sent to the backend, as sent (for tests). */
  readonly sent: readonly ClientMessage[];
}

/** Replies to the store's hellos arrive this long after they are asked for (the first connect is immediate). */
export const REPLY_DELAY_MS = 800;

const iso = (ms: number) => new Date(FIXTURE_NOW + ms).toISOString();

function reviewerK(ms: number): Worker {
  return {
    id: 'fx-reviewer-k',
    name: 'Reviewer K',
    role: 'reviewer',
    provider: 'codex',
    district: 'icathos',
    taskId: null,
    state: 'working',
    stateSince: iso(ms),
    stateSource: 'fixture',
    blocker: null,
    lastMessage: 'Fetching the PR head',
    hiredAt: iso(ms),
  };
}

/** A task the fake backend already has, moved to done (work landing: it brightens the obelisk). */
function land(b: FakeBackend, taskId: string, ms: number): void {
  const t = b.snapshot().tasks.find((x) => x.id === taskId);
  if (!t) return;
  const planned = t.progress?.planned ?? 1;
  b.upsertTask({ ...t, column: 'done', progress: { done: planned, planned, label: null }, updatedAt: iso(ms) });
}

/** The fixture timeline: what the fake backend is told, by milliseconds after start. */
export const TIMELINE: readonly { at: number; run: (b: FakeBackend) => void }[] = [
  { at: 1000, run: (b) => void b.command({ type: 'worker.send-home', workerId: 'fx-designer' }) },
  { at: 4000, run: (b) => void b.hire(reviewerK(4000)) },
  { at: 7000, run: (b) => void b.say('fx-reviewer', 'Two findings: please look') },
  { at: 8000, run: (b) => void b.report('fx-reviewer', 'needs-you', { kind: 'needs-owner', text: 'Two findings to look at', since: iso(8000), waitingOn: null }) },
  { at: 13_000, run: (b) => void b.report('fx-codex-chief', 'working') },
  { at: 15_000, run: (b) => void b.say('fx-builder', 'Lighting pass done') },
  // Reviewer K's pause takes effect when its turn ends (Stage 3: shown only with a track stream, track/source.ts)
  { at: 18_000, run: (b) => void b.report('fx-reviewer-k', 'paused') },
  { at: 20_000, run: (b) => land(b, 'fx-t5', 20_000) },
  { at: 24_000, run: (b) => void b.report('fx-reviewer', 'working') },
  { at: 26_000, run: (b) => void b.report('fx-builder', 'done') },
  { at: 26_500, run: (b) => land(b, 'fx-t2', 26_500) },
];

export function createFeedSource(): FixtureFeedSource {
  let now = 0;
  const backend = createFixtureBackend(() => FIXTURE_NOW + now);
  const listeners: ((s: ReadonlySnapshot | null, st: SyncStatus, k: ChangeKind) => void)[] = [];
  const replies: { at: number; msg: ServerMessage }[] = [];
  let delivering: ChangeKind = 'status';
  let connected = false;
  const sent: ClientMessage[] = [];

  const store: ClientStore = new ClientStore({
    send: (msg: ClientMessage) => {
      // snapshot-only recovery: ask for a fresh snapshot, keeping the store's hello id so its reply is correlated
      const out: ClientMessage = msg.type === 'hello' ? { ...msg, resume: null } : msg;
      sent.push(out);
      const answer = handleClientMessage(backend, out);
      for (const m of answer) replies.push({ at: connected ? now + REPLY_DELAY_MS : now, msg: m });
    },
    onChange: (state, status) => {
      for (const fn of listeners) fn(state, status, delivering);
    },
  });
  const deliver = (msg: ServerMessage) => {
    delivering = msg.type === 'snapshot' ? 'snapshot' : msg.type === 'resumed' || msg.type === 'events' ? 'events' : 'status';
    store.receive(msg);
    delivering = 'status';
  };
  backend.subscribe((env: ReadonlyEnvelope) => deliver({ type: 'events', events: [env] }));

  let next = 0;
  const flush = () => {
    for (let i = 0; i < replies.length; ) {
      if (replies[i].at <= now) deliver(replies.splice(i, 1)[0].msg);
      else i++;
    }
  };

  return {
    mode: 'fixture',
    store,
    get status() {
      return store.status;
    },
    get state() {
      return store.state;
    },
    dispose() {},
    backend,
    sent,
    // the contract's fixture approvals (origin "fixture", labelled on screen); they don't change
    approvals: { state: createFixtureApprovals(), subscribe: () => () => undefined },
    tick(ms) {
      if (!connected) {
        store.connect();
        flush();
        connected = true;
      }
      now = ms;
      while (next < TIMELINE.length && TIMELINE[next].at <= ms) TIMELINE[next++].run(backend);
      flush();
    },
    now() {
      return FIXTURE_NOW + now;
    },
    subscribe(fn) {
      listeners.push(fn);
      return () => {
        const at = listeners.indexOf(fn);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    injectGap(ahead = 2) {
      const s = store.state;
      if (!s) return;
      deliver({ type: 'events', events: [{ epoch: s.epoch, seq: s.seq + ahead, at: iso(now), event: { type: 'worker.message', workerId: 'fx-chief', text: 'seen early' } }] });
    },
  };
}
