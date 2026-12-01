// The event feed the map and the HUD read: versioned snapshots, then ordered events.
//
// PROVISIONAL. The Backend desk owns the real contract (icathos/api). No draft of it had been published when
// this was written, so this is the Scene desk's local mirror of the shape the Stage 2 plan describes
// (fuzyb/ai-operations-hq#26, 7319207814: "one authoritative state model feeds map and board through
// versioned snapshots/events, ordered updates and reconnect resync"; usage "with source/staleness/reset";
// progress as "completed/planned steps"). When icathos/api lands, this file is replaced by imports from it,
// and the fixture by its client. Nothing outside scene/feed and board/ depends on these names directly.

export const FEED_VERSION = 1;

/** A unit's live state. The renderer never shows one that did not come from the feed. */
export type UnitState = 'working' | 'needs-you' | 'done' | 'paused';
export type Provider = 'claude' | 'codex';
export type Role = 'chief' | 'builder' | 'reviewer' | 'designer';

export interface TaskProgress {
  title: string;
  /** Steps completed out of planned: the only measure of progress. */
  stepsDone: number;
  stepsPlanned: number;
}

export interface UnitMessage {
  text: string;
  /** ISO time. */
  at: string;
}

export interface Unit {
  id: string;
  name: string;
  /** The label over the unit on the map. */
  short: string;
  role: Role;
  provider: Provider;
  /** The workstation it works at (s1..s6), or null if it has none. */
  station: string | null;
  state: UnitState;
  task: TaskProgress | null;
  lastMessage: UnitMessage | null;
  /** Its last few terminal lines, newest last. */
  log: string[];
  /** This unit's share of its provider's current session, if the backend can say. */
  usage: { sessionSharePct: number | null; readAt: string | null } | null;
}

/** One usage window (the session, or the week): used share and when it resets, either unknown. */
export interface UsageWindow {
  usedPct: number | null;
  resetsAt: string | null;
}

export interface ProviderUsage {
  provider: Provider;
  session: UsageWindow;
  weekly: UsageWindow;
  /** Today's share of the weekly limit, in percent (display only; the owner's decision, 7319317797). */
  todayShareOfWeeklyPct: number | null;
  /** Where the reading came from, in words. */
  source: string;
  /** When it was read (ISO), or null if it never was. */
  readAt: string | null;
  /** After this many seconds a reading is stale and shown as unknown. */
  staleAfterSec: number;
}

export interface District {
  id: string;
  name: string;
  /** What it is working towards. */
  milestone: string;
  tasksDone: number | null;
  tasksPlanned: number | null;
  paused: boolean;
}

export interface ChannelMessage {
  id: string;
  at: string;
  from: string;
  to: string;
  text: string;
}

export interface Rundown {
  from: string;
  at: string;
  shipped: number | null;
  blocked: number | null;
  note: string;
}

export interface Snapshot {
  version: typeof FEED_VERSION;
  /** The sequence number of the last event folded into it. */
  seq: number;
  at: string;
  units: Unit[];
  usage: ProviderUsage[];
  districts: District[];
  approvalsPending: number | null;
  channel: ChannelMessage[];
  rundown: Rundown | null;
  /** True when the data is sample data from the local fixture, so the HUD says so. */
  fixture?: boolean;
}

export type FeedEventBody =
  | { type: 'unit.joined'; unit: Unit }
  | { type: 'unit.left'; unitId: string }
  | { type: 'unit.state'; unitId: string; state: UnitState }
  | { type: 'unit.station'; unitId: string; station: string | null }
  | { type: 'unit.task'; unitId: string; task: TaskProgress | null }
  | { type: 'unit.message'; unitId: string; message: UnitMessage; log?: string[] }
  | { type: 'usage'; usage: ProviderUsage }
  | { type: 'district'; district: District }
  | { type: 'approvals'; pending: number | null }
  | { type: 'channel.message'; message: ChannelMessage };

export type FeedEvent = FeedEventBody & { seq: number; at: string };

/** Commands the unit card can send. None is available until the backend's command contract lands. */
export type CommandKind = 'talk' | 'assign' | 'pause' | 'send-home';
