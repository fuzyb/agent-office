// The Stage 3 "track" stream: districts, milestones, messages (chat and the team channel), media
// references, what shipped, and pause requests. Owned by the Backend desk.
//
// It is a SECOND stream beside the v1 snapshot, with its own `trackVersion`, `epoch` and `seq`, so
// v1 is untouched: `API_VERSION` stays 1, and v1 clients never see a track event (a v1
// `applyEvent` would throw on one, and v1 `seq` must stay contiguous). See
// icathos/docs/stage3-backend.md, section 4.
//
// Same rules as v1: a fact nobody reported is `null` (or listed in `feeds` as not in the feed),
// never a default; every snapshot and event is a detached, deep-frozen object.
//
// Pure TypeScript, no Node or DOM imports.

import type { ReadonlySnapshot } from './events.js';
import type { DataOrigin, DistrictId, FactSource, Iso, TaskId, Worker, WorkerId } from './model.js';
import { own, type DeepReadonly } from './own.js';

/**
 * Bumped on any breaking change to the track snapshot, events or commands.
 * - 1: districts, milestones, messages, media, shipped, pause requests.
 * - 2: stand-ups (`standup.upserted`, `standup.removed`): a track-v1 reducer would throw on them.
 */
export const TRACK_VERSION = 2 as const;

/** The newest stand-ups the state keeps (running ones and the latest finished ones). */
export const STANDUP_KEEP = 50;

/** The newest messages the state keeps (older ones leave the snapshot; the log may still have them). */
export const MESSAGE_KEEP = 500;
/** The newest shipped records the state keeps. */
export const SHIPPED_KEEP = 200;

export interface District {
  id: DistrictId;
  name: string;
  /** owner/name on GitHub, when known. */
  repo: string | null;
  source: FactSource;
}

/** Project progress: tasks done toward a milestone. Progress is computed from v1 tasks (`milestoneProgress`). */
export interface Milestone {
  id: string;
  district: DistrictId;
  title: string;
  due: Iso | null;
  taskIds: TaskId[];
  source: FactSource;
}

/** Who said something, or whom it was said to. */
export type Party =
  | { kind: 'owner' }
  | { kind: 'worker'; workerId: WorkerId; name: string }
  | { kind: 'district'; districtId: DistrictId }
  /** A sender the source could not identify exactly (never guessed); `label` says what is known. */
  | { kind: 'unknown'; label: string };

/** `chat`: the owner and the workers. `team`: worker to worker (beams on the map). */
export type Channel = 'chat' | 'team';

export interface TrackMessage {
  id: string;
  at: Iso;
  channel: Channel;
  from: Party;
  to: Party;
  text: string;
  /** MediaRef ids attached to it. */
  media: string[];
  source: FactSource;
}

export type MediaKind = 'image' | 'video';
export type MediaRole = 'before' | 'after' | 'evidence' | 'owner-drop';

/**
 * A screenshot or recording on a task, a message or a worker. References only in Stage 3:
 * `url` is `null` until the office serves media (design note item G), or a same-origin path
 * matching MEDIA_URL. Remote URLs are never accepted (`applyTrackEvent` throws).
 */
export interface MediaRef {
  id: string;
  kind: MediaKind;
  title: string;
  taskId: TaskId | null;
  workerId: WorkerId | null;
  messageId: string | null;
  role: MediaRole;
  url: string | null;
  at: Iso;
  source: FactSource;
}

export const MEDIA_URL = /^\/api\/icathos\/media\/[A-Za-z0-9_-]{1,64}$/;

export function isMediaUrl(v: unknown): v is string | null {
  return v === null || (typeof v === 'string' && MEDIA_URL.test(v));
}

/** Something that shipped (a merged pull request), for the rundown. */
export interface ShippedItem {
  id: string;
  repo: string | null;
  number: number | null;
  title: string;
  district: DistrictId | null;
  taskId: TaskId | null;
  at: Iso;
  /** `true` when `at` is an approximation (the office has no merge time; it is the PR's last update). */
  atApproximate: boolean;
  source: FactSource;
}

/** A pause the owner asked for while the worker was mid-turn: it pauses when that turn ends. */
export interface PauseRequest {
  workerId: WorkerId;
  requestedAt: Iso;
}

// ── Stand-ups (track v2) ──────────────────────────────────────────────────────

export type StandUpStatus = 'running' | 'done' | 'stopped';

/** One place at the table: who sits there (when the source says) and their part in it. */
export interface StandUpSeat {
  /** `null` when the seat's worker is not known (it went home, or the source does not say). */
  workerId: WorkerId | null;
  name: string | null;
  /** Their part, as the meeting declared it: "Lead", "Skeptic", "Security"... */
  part: string;
}

/**
 * A stand-up at a district's war table: a gathering of named units that REALLY happened or is
 * happening. The only source in the office today is its meeting room: a meeting called by a person,
 * with declared seats and a status (the floor's `{ t: 'meeting' }` broadcast). Nothing here is ever
 * made up from a clock or a schedule; when no source is wired, `feeds.standups` is not `true` and
 * the scene draws no gathering.
 */
export interface StandUp {
  id: string;
  district: DistrictId;
  title: string;
  /** How the table works, as the source names it (the office's meeting pattern: "lead", "debate", "review"...). Display only. */
  kind: string;
  status: StandUpStatus;
  /** The head of the table first. */
  seats: StandUpSeat[];
  /** The round it is on and its limit, when the source counts rounds; else `null`. */
  round: number | null;
  rounds: number | null;
  startedAt: Iso;
  /** When it finished or stopped; `null` while running. */
  endedAt: Iso | null;
  source: FactSource;
}

/**
 * Which kinds of fact this source provides at all. `false` means "not in the feed yet": the UI
 * says so, and never reads an empty list as "none".
 */
export interface TrackFeeds {
  districts: boolean;
  milestones: boolean;
  chat: boolean;
  team: boolean;
  /** Workers' own replies (their last message). */
  replies: boolean;
  media: boolean;
  shipped: boolean;
  /** Task progress (steps done out of planned) on v1 tasks. */
  progress: boolean;
  /**
   * Stand-ups (track v2). Only `true` means the source reports them; absent or `false` means not in
   * the feed yet (optional, so feeds written for track v1 still type-check and read as "not in the feed").
   */
  standups?: boolean;
}

export interface TrackSnapshot {
  trackVersion: typeof TRACK_VERSION;
  /** One server lifetime of this stream; independent of the v1 epoch. */
  epoch: string;
  seq: number;
  generatedAt: Iso;
  origin: DataOrigin;
  feeds: TrackFeeds;
  /** Sorted by id. */
  districts: District[];
  /** Sorted by id. */
  milestones: Milestone[];
  /** Oldest first, at most MESSAGE_KEEP. */
  messages: TrackMessage[];
  /** Sorted by id. */
  media: MediaRef[];
  /** Oldest first, at most SHIPPED_KEEP. */
  shipped: ShippedItem[];
  /** Sorted by worker id. */
  pausing: PauseRequest[];
  /** Track v2. Sorted by `startedAt` then id, oldest first; at most STANDUP_KEEP. */
  standUps: StandUp[];
}

export type TrackEvent =
  | { type: 'district.upserted'; district: District }
  | { type: 'district.removed'; districtId: DistrictId }
  | { type: 'milestone.upserted'; milestone: Milestone }
  | { type: 'milestone.removed'; milestoneId: string }
  /** A new message, or a correction of one with the same id (replaced in place). */
  | { type: 'message.posted'; message: TrackMessage }
  | { type: 'media.added'; media: MediaRef }
  | { type: 'media.removed'; mediaId: string }
  | { type: 'shipped.recorded'; item: ShippedItem }
  /** The owner paused a worker mid-turn; `requestedAt` is the envelope's `at`. */
  | { type: 'pause.requested'; workerId: WorkerId }
  /** The pause took effect (v1 state `paused`) or was withdrawn. */
  | { type: 'pause.cleared'; workerId: WorkerId }
  /** Track v2: a stand-up began, changed (round, seats) or ended (full replacement by id). */
  | { type: 'standup.upserted'; standUp: StandUp }
  /** Track v2: the source no longer has it (the meeting room was cleared). */
  | { type: 'standup.removed'; standUpId: string };

export type TrackEventType = TrackEvent['type'];

export interface TrackEnvelope {
  epoch: string;
  seq: number;
  at: Iso;
  event: TrackEvent;
}

export type ReadonlyTrackSnapshot = DeepReadonly<TrackSnapshot>;
export type ReadonlyTrackEnvelope = DeepReadonly<TrackEnvelope>;

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const upsert = <T extends { id: string }>(list: T[], item: T): T[] => [...list.filter((x) => x.id !== item.id), item].sort(byId);

/**
 * Fold one track event into a track snapshot: a detached, deep-frozen copy. Throws on another
 * epoch or a non-contiguous seq (the caller resyncs), and on a media URL that is not a
 * same-origin media path.
 */
export function applyTrackEvent(
  snapshot: ReadonlyTrackSnapshot | TrackSnapshot,
  envelope: ReadonlyTrackEnvelope | TrackEnvelope,
): ReadonlyTrackSnapshot {
  if (envelope.epoch !== snapshot.epoch) throw new Error(`track event epoch ${envelope.epoch} does not match snapshot epoch ${snapshot.epoch}`);
  if (envelope.seq !== snapshot.seq + 1) throw new Error(`track event seq ${envelope.seq} does not follow snapshot seq ${snapshot.seq}`);
  const snap = JSON.parse(JSON.stringify(snapshot)) as TrackSnapshot;
  const env = JSON.parse(JSON.stringify(envelope)) as TrackEnvelope;
  const e = env.event;
  let { districts, milestones, messages, media, shipped, pausing } = snap;
  // A snapshot written by a track-v1 source has no stand-ups: none known.
  let standUps = snap.standUps ?? [];
  switch (e.type) {
    case 'district.upserted':
      districts = upsert(districts, e.district);
      break;
    case 'district.removed':
      districts = districts.filter((d) => d.id !== e.districtId);
      break;
    case 'milestone.upserted':
      milestones = upsert(milestones, e.milestone);
      break;
    case 'milestone.removed':
      milestones = milestones.filter((m) => m.id !== e.milestoneId);
      break;
    case 'message.posted': {
      const i = messages.findIndex((m) => m.id === e.message.id);
      messages = i >= 0 ? messages.map((m, j) => (j === i ? e.message : m)) : [...messages, e.message];
      if (messages.length > MESSAGE_KEEP) messages = messages.slice(messages.length - MESSAGE_KEEP);
      break;
    }
    case 'media.added':
      if (!isMediaUrl(e.media.url)) throw new Error(`media ${e.media.id}: url must be null or a same-origin media path`);
      media = upsert(media, e.media);
      break;
    case 'media.removed':
      media = media.filter((m) => m.id !== e.mediaId);
      break;
    case 'shipped.recorded': {
      shipped = [...shipped.filter((s) => s.id !== e.item.id), e.item]
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b)));
      if (shipped.length > SHIPPED_KEEP) shipped = shipped.slice(shipped.length - SHIPPED_KEEP);
      break;
    }
    case 'pause.requested':
      // A repeated request keeps the original time.
      if (!pausing.some((p) => p.workerId === e.workerId)) {
        pausing = [...pausing, { workerId: e.workerId, requestedAt: env.at }].sort((a, b) => (a.workerId < b.workerId ? -1 : 1));
      }
      break;
    case 'pause.cleared':
      pausing = pausing.filter((p) => p.workerId !== e.workerId);
      break;
    case 'standup.upserted': {
      const problem = standUpProblem(e.standUp);
      if (problem) throw new Error(`stand-up ${e.standUp.id}: ${problem}`);
      standUps = [...standUps.filter((s) => s.id !== e.standUp.id), e.standUp].sort(byStart);
      // Keep every running one; drop the oldest finished ones beyond the limit.
      while (standUps.length > STANDUP_KEEP) {
        const i = standUps.findIndex((s) => s.status !== 'running');
        if (i < 0) break;
        standUps = standUps.filter((_, j) => j !== i);
      }
      break;
    }
    case 'standup.removed':
      standUps = standUps.filter((s) => s.id !== e.standUpId);
      break;
    default: {
      const never: never = e;
      throw new Error(`unknown track event ${(never as { type: string }).type}`);
    }
  }
  return own({ ...snap, seq: env.seq, generatedAt: env.at, districts, milestones, messages, media, shipped, pausing, standUps });
}

const byStart = (a: StandUp, b: StandUp) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : byId(a, b));

/** Why a stand-up record is not a true one, or null: a running one has no end, a finished one has one, and somebody sits at it. */
export function standUpProblem(s: DeepReadonly<StandUp>): string | null {
  if (s.seats.length === 0) return 'no seats';
  if (s.status === 'running' && s.endedAt !== null) return 'running, but it has an end time';
  if (s.status !== 'running' && s.endedAt === null) return `${s.status}, but it has no end time`;
  if (s.endedAt !== null && s.endedAt < s.startedAt) return 'ends before it starts';
  if ((s.round === null) !== (s.rounds === null)) return 'round and rounds are known together or not at all';
  if (s.round !== null && s.rounds !== null && (s.round < 1 || s.round > s.rounds)) return 'round outside 1..rounds';
  return null;
}

/** An empty track snapshot (no events yet). */
export function emptyTrack(epoch: string, at: Iso, origin: DataOrigin, feeds: TrackFeeds): ReadonlyTrackSnapshot {
  return own<TrackSnapshot>({
    trackVersion: TRACK_VERSION, epoch, seq: 0, generatedAt: at, origin, feeds,
    districts: [], milestones: [], messages: [], media: [], shipped: [], pausing: [], standUps: [],
  });
}

// ── Stand-up helpers for the scene ───────────────────────────────────────────

/**
 * What the war table shows: `not-in-feed` when the source does not report stand-ups (draw nothing,
 * and never guess one), else the stand-ups running now, in one district or all of them.
 */
export function standUpsNow(
  track: ReadonlyTrackSnapshot,
  district: DistrictId | null = null,
): { kind: 'not-in-feed' } | { kind: 'known'; running: readonly DeepReadonly<StandUp>[] } {
  if (track.feeds.standups !== true) return { kind: 'not-in-feed' };
  const all = track.standUps ?? [];
  return { kind: 'known', running: all.filter((s) => s.status === 'running' && (district === null || s.district === district)) };
}

/** The running stand-up a unit sits at, or null (also null when stand-ups are not in the feed). */
export function standUpOf(track: ReadonlyTrackSnapshot, workerId: WorkerId): DeepReadonly<StandUp> | null {
  const now = standUpsNow(track);
  if (now.kind !== 'known') return null;
  return now.running.find((s) => s.seats.some((seat) => seat.workerId === workerId)) ?? null;
}

// ── Pure helpers for the panels ──────────────────────────────────────────────

/** The units with the `chief` role, in one district (or all districts when `district` is null), by id. */
export function chiefsOf(snapshot: ReadonlySnapshot, district: DistrictId | null): readonly DeepReadonly<Worker>[] {
  return snapshot.workers.filter((w) => w.role.toLowerCase() === 'chief' && (district === null || w.district === district));
}

/** The last thing a worker said in the stream, with its time; `null` when it has said nothing in it. */
export function lastMessageOf(track: ReadonlyTrackSnapshot, workerId: WorkerId): { text: string; at: Iso } | null {
  for (let i = track.messages.length - 1; i >= 0; i--) {
    const m = track.messages[i];
    if (m.from.kind === 'worker' && m.from.workerId === workerId) return { text: m.text, at: m.at };
  }
  return null;
}

/** The owner's chat thread with one worker or one district, oldest first. */
export function threadWith(
  track: ReadonlyTrackSnapshot,
  target: { kind: 'worker'; workerId: WorkerId } | { kind: 'district'; districtId: DistrictId },
): readonly DeepReadonly<TrackMessage>[] {
  const is = (p: DeepReadonly<Party>) => (target.kind === 'worker'
    ? p.kind === 'worker' && p.workerId === target.workerId
    : p.kind === 'district' && p.districtId === target.districtId);
  return track.messages.filter((m) => m.channel === 'chat'
    && ((m.from.kind === 'owner' && is(m.to)) || (is(m.from) && m.to.kind === 'owner')));
}

export interface MilestoneProgress {
  done: number;
  planned: number;
  /** Task ids the milestone names that are not in the v1 snapshot: shown as "not in the feed". */
  missing: number;
}

/** Tasks done toward a milestone, from v1 tasks; `null` when it names no task. */
export function milestoneProgress(m: DeepReadonly<Milestone>, snapshot: ReadonlySnapshot): MilestoneProgress | null {
  if (m.taskIds.length === 0) return null;
  const tasks = new Map(snapshot.tasks.map((t) => [t.id, t]));
  let done = 0;
  let missing = 0;
  for (const id of m.taskIds) {
    const t = tasks.get(id);
    if (!t) missing++;
    else if (t.column === 'done') done++;
  }
  return { done, planned: m.taskIds.length, missing };
}

/**
 * Whether the owner's message can be typed to this worker now, by the same rules the office
 * route uses (design note section 2): only `idle` or `done`. `null` means deliverable.
 */
export function talkRefusal(w: DeepReadonly<Worker>): { code: 'busy' | 'invalid-transition' | 'not-available'; message: string } | null {
  switch (w.state) {
    case 'idle':
    case 'done':
      return null;
    case 'working':
      return { code: 'busy', message: `${w.name} is mid-turn; the message was not sent.` };
    case 'needs-you':
      return { code: 'busy', message: `${w.name} is waiting on you in its terminal; answer there first. The message was not sent.` };
    case 'starting':
      return { code: 'busy', message: `${w.name} is still starting; the message was not sent.` };
    case 'paused':
      return { code: 'invalid-transition', message: `${w.name} is paused; resume it first.` };
    case 'unknown':
      return { code: 'not-available', message: `${w.name}'s state is unknown, so nothing is typed to it.` };
  }
}
