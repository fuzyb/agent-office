// A local fixture feed, used until the Backend desk's feed (icathos/api) lands. It is sample data, labelled
// as such on screen, in the provisional contract's shape: one snapshot, then a fixed timeline of events, so
// runs (and screenshots) are the same every time. The people and tasks echo the approved mockup's.
import type { FeedEvent, FeedEventBody, ProviderUsage, Snapshot, Unit } from './contract.js';
import { reduce } from './store.js';

/** The fixture's "now" at t = 0. */
export const FIXTURE_EPOCH = Date.parse('2026-12-01T19:00:00Z'); // 2:00 PM in New York
const iso = (ms: number) => new Date(FIXTURE_EPOCH + ms).toISOString();
const MIN = 60_000;

function unit(u: Partial<Unit> & Pick<Unit, 'id' | 'name' | 'short' | 'role' | 'provider' | 'station' | 'state'>): Unit {
  return { task: null, lastMessage: null, log: [], usage: null, ...u };
}

const B2: Unit = unit({
  id: 'b2',
  name: 'Builder 2',
  short: 'Builder 2',
  role: 'builder',
  provider: 'claude',
  station: 's2',
  state: 'working',
  task: { title: 'World scene: citadel tiles and ruins', stepsDone: 3, stepsPlanned: 5 },
  lastMessage: { text: 'Ruins pass done, lighting next', at: iso(1000) },
  log: ['> npm run build  ok', '> screenshot 1440x900 saved', '> 14 tests passed'],
  usage: { sessionSharePct: 9, readAt: iso(0) },
});

const RK: Unit = unit({
  id: 'rk',
  name: 'Reviewer K',
  short: 'Reviewer K',
  role: 'reviewer',
  provider: 'codex',
  station: 's5',
  state: 'working',
  task: { title: 'Reviewing the units PR', stepsDone: 0, stepsPlanned: 3 },
  lastMessage: { text: 'Fetching the PR head', at: iso(20_000) },
  log: ['> fetch pr head'],
  usage: null,
});

export function fixtureSnapshot(): Snapshot {
  const claude: ProviderUsage = {
    provider: 'claude',
    session: { usedPct: 34, resetsAt: iso(70 * MIN) },
    weekly: { usedPct: 16, resetsAt: iso(4 * 24 * 60 * MIN) },
    todayShareOfWeeklyPct: 5,
    source: 'Claude Code usage (fixture)',
    readAt: iso(-1 * MIN),
    staleAfterSec: 15 * 60,
  };
  // Codex usage is unknown until an approved reader exists: nothing reported, so every number stays unknown.
  const codex: ProviderUsage = {
    provider: 'codex',
    session: { usedPct: null, resetsAt: null },
    weekly: { usedPct: null, resetsAt: null },
    todayShareOfWeeklyPct: null,
    source: 'Not reported (no approved Codex usage reader yet)',
    readAt: null,
    staleAfterSec: 15 * 60,
  };
  return {
    version: 1,
    seq: 1,
    at: iso(0),
    fixture: true,
    units: [
      unit({
        id: 'cc',
        name: 'Claude Chief',
        short: 'Chief',
        role: 'chief',
        provider: 'claude',
        station: 's1',
        state: 'working',
        task: { title: 'Planning Icathos stage 2 desks', stepsDone: 2, stepsPlanned: 5 },
        lastMessage: { text: 'Stage 2 plan is ready for you', at: iso(-4 * MIN) },
        log: ['> reading spec, 9 sections', '> drafting desk plan', '> posting to team channel'],
        usage: { sessionSharePct: 6, readAt: iso(0) },
      }),
      unit({
        id: 'xc',
        name: 'Codex Chief',
        short: 'Codex Chief',
        role: 'chief',
        provider: 'codex',
        station: 's3',
        state: 'needs-you',
        task: { title: 'Waiting on you: approve two packages', stepsDone: 4, stepsPlanned: 5 },
        lastMessage: { text: 'Need your OK on 2 packages', at: iso(-12 * MIN) },
        log: ['> packages listed', '> 2 reviews done', '> waiting for Sky'],
        usage: null,
      }),
      unit({
        id: 'rh',
        name: 'Reviewer H',
        short: 'Reviewer H',
        role: 'reviewer',
        provider: 'codex',
        station: 's4',
        state: 'working',
        task: { title: 'Reviewing the scene skeleton PR', stepsDone: 1, stepsPlanned: 3 },
        lastMessage: { text: 'Reviewing 6 files', at: iso(-2 * MIN) },
        log: ['> fetch pr head', '> reading diff, 6 files', '> running tests'],
        usage: null,
      }),
      unit({
        id: 'ds',
        name: 'Designer',
        short: 'Designer',
        role: 'designer',
        provider: 'claude',
        station: 's5',
        state: 'done',
        task: { title: 'Unit card art pass', stepsDone: 4, stepsPlanned: 4 },
        lastMessage: { text: 'Unit art is in review', at: iso(-20 * MIN) },
        log: ['> 4 screenshots attached', '> PR opened', '> handed to reviewer'],
        usage: { sessionSharePct: 4, readAt: iso(0) },
      }),
      unit({
        id: 'r1',
        name: 'Galexii R1',
        short: 'R1',
        role: 'builder',
        provider: 'claude',
        station: 's6',
        state: 'paused',
        task: { title: 'Paused: glass cards, option B', stepsDone: 3, stepsPlanned: 6 },
        lastMessage: { text: 'Paused, work saved', at: iso(-90 * MIN) },
        log: ['> work pushed', '> waiting for Galexii to resume'],
        usage: null,
      }),
    ],
    usage: [claude, codex],
    districts: [
      { id: 'icathos', name: 'Icathos', milestone: 'stage 2, the world', tasksDone: 4, tasksPlanned: 10, paused: false },
      { id: 'galexii', name: 'Galexii', milestone: 'launch', tasksDone: null, tasksPlanned: null, paused: true },
      { id: 'sites', name: 'Icathos Sites', milestone: 'first client', tasksDone: 1, tasksPlanned: 10, paused: false },
    ],
    approvalsPending: 3,
    channel: [
      { id: 'm1', at: iso(-6 * MIN), from: 'b2', to: 'rh', text: 'delta pushed, ready for re-review' },
      { id: 'm2', at: iso(-3 * MIN), from: 'xc', to: 'cc', text: 'packages list posted for Sky' },
    ],
    rundown: {
      from: 'Claude Chief',
      at: '2026-12-01T14:00:00Z', // 9:00 AM in New York
      shipped: 3,
      blocked: 1,
      note: "Blocked: Reviewer H's sandbox has no network. Fix it in one click, or move the review to a Claude reviewer.",
    },
  };
}

/** The fixture's events, by milliseconds after start. */
export const FIXTURE_TIMELINE: { at: number; body: FeedEventBody }[] = [
  { at: 1000, body: { type: 'unit.joined', unit: B2 } },
  { at: 7000, body: { type: 'unit.message', unitId: 'rh', message: { text: 'Two findings: please look', at: iso(7000) }, log: ['> 2 findings written'] } },
  { at: 8000, body: { type: 'unit.state', unitId: 'rh', state: 'needs-you' } },
  { at: 10_000, body: { type: 'unit.task', unitId: 'cc', task: { title: 'Planning Icathos stage 2 desks', stepsDone: 3, stepsPlanned: 5 } } },
  { at: 11_000, body: { type: 'channel.message', message: { id: 'm3', at: iso(11_000), from: 'cc', to: 'b2', text: 'units next: walk them to their stations' } } },
  { at: 13_000, body: { type: 'unit.state', unitId: 'xc', state: 'working' } },
  { at: 13_000, body: { type: 'unit.task', unitId: 'xc', task: { title: 'Pinning the approved package', stepsDone: 4, stepsPlanned: 5 } } },
  { at: 13_000, body: { type: 'approvals', pending: 2 } },
  { at: 15_000, body: { type: 'unit.task', unitId: 'b2', task: { title: 'World scene: citadel tiles and ruins', stepsDone: 4, stepsPlanned: 5 } } },
  { at: 15_000, body: { type: 'unit.message', unitId: 'b2', message: { text: 'Lighting pass done', at: iso(15_000) }, log: ['> lighting pass ok'] } },
  { at: 17_000, body: { type: 'unit.left', unitId: 'ds' } },
  { at: 21_000, body: { type: 'unit.joined', unit: RK } },
  { at: 24_000, body: { type: 'unit.state', unitId: 'rh', state: 'working' } },
  { at: 26_000, body: { type: 'unit.task', unitId: 'b2', task: { title: 'World scene: citadel tiles and ruins', stepsDone: 5, stepsPlanned: 5 } } },
  { at: 26_000, body: { type: 'unit.state', unitId: 'b2', state: 'done' } },
];

export interface FixtureFeed {
  snapshot(): Snapshot;
  /** The events due by `ms` that have not been handed out yet, numbered in order after the snapshot. */
  due(ms: number): FeedEvent[];
  /** The fixture's wall-clock time at `ms` after start. */
  now(ms: number): number;
  /** The fixture "server's" own current snapshot: the answer to a resync. */
  current(): Snapshot;
}

export function createFixtureFeed(): FixtureFeed {
  let next = 0;
  // the "server side": its own copy, folded through every event it has handed out
  const server = fixtureSnapshot();
  // b2 is not in the starting snapshot: it joins at 1 s and walks in from the gate
  return {
    snapshot: fixtureSnapshot,
    due(ms) {
      const out: FeedEvent[] = [];
      while (next < FIXTURE_TIMELINE.length && FIXTURE_TIMELINE[next].at <= ms) {
        const { at, body } = FIXTURE_TIMELINE[next];
        const e = { ...body, seq: 2 + next, at: iso(at) } as FeedEvent;
        reduce(server, e);
        server.seq = e.seq;
        server.at = e.at;
        out.push(e);
        next++;
      }
      return out;
    },
    now: (ms) => FIXTURE_EPOCH + ms,
    current: () => structuredClone(server),
  };
}
