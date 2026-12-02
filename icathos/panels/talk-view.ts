// What the team channel and the chat bar's thread show, worked out from the track stream (Stage 3,
// fuzyb/agent-office#40) and the v1 snapshot. Pure, no DOM, never writes to either.
//
// Rules (icathos/api/README.md in fuzyb/agent-office#40, "Stage 3: the track stream"):
// - No track stream, or `feeds.<kind> === false`, is "not in the feed yet", never "no messages".
// - The team channel is `messages` with `channel === 'team'`: who to whom, when, and what.
// - The owner's thread with a unit or a district is the `chat` messages between the owner and it,
//   oldest first: the same rule as the contract's `threadWith` (which replaces `threadOf` here when
//   fuzyb/agent-office#40 merges).
// - A sender the source couldn't identify keeps its own label; nothing is guessed.
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { Provider } from '../api/model.js';
import { NOT_IN_FEED } from './feed-labels.js';
import { clockTime, titleCase } from './format.js';
import type { Party, TrackMessage, TrackSnapshot } from './track-shim.js';

/** Who to show the newest of: the panel has room for a few lines and scrolls for the rest. */
export const CHANNEL_LINES = 20;
export const THREAD_LINES = 20;

export interface PartyView {
  name: string;
  /** For the name's colour (Claude or Codex), when the party is a unit the v1 snapshot has. */
  provider: Provider | null;
}

export interface LineView {
  id: string;
  from: PartyView;
  to: PartyView;
  /** "12:40 PM" in the owner's time zone. */
  time: string;
  /** The full time, for the tooltip. */
  when: string;
  text: string;
  /** "1 attachment" when the message names media; the media themselves come with the media panel. */
  attachments: string | null;
}

export type FeedView =
  | { kind: 'not-in-feed'; text: string }
  | { kind: 'empty'; text: string }
  | { kind: 'lines'; lines: LineView[] };

export type ThreadTarget = { kind: 'worker'; workerId: string } | { kind: 'district'; districtId: string };

function party(p: Party, s: Snapshot | null): PartyView {
  switch (p.kind) {
    case 'owner':
      return { name: 'You', provider: null };
    case 'worker': {
      const w = s?.workers.find((x) => x.id === p.workerId);
      return { name: p.name, provider: w?.provider ?? null };
    }
    case 'district':
      return { name: `${titleCase(p.districtId)} district`, provider: null };
    case 'unknown':
      return { name: p.label, provider: null };
  }
}

function line(m: TrackMessage, s: Snapshot | null, timeZone: string): LineView {
  const ms = Date.parse(m.at);
  const ok = Number.isFinite(ms);
  return {
    id: m.id,
    from: party(m.from, s),
    to: party(m.to, s),
    time: ok ? clockTime(ms, timeZone) : 'time unknown',
    when: ok ? new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms)) : 'time unknown',
    text: m.text,
    attachments: m.media.length === 0 ? null : m.media.length === 1 ? '1 attachment' : `${m.media.length} attachments`,
  };
}

/** The team channel: worker-to-worker messages, oldest first, the newest CHANNEL_LINES. */
export function channelView(track: TrackSnapshot | null, s: Snapshot | null, timeZone: string): FeedView {
  if (!track || !track.feeds.team) return { kind: 'not-in-feed', text: `Worker-to-worker messages are ${NOT_IN_FEED}.` };
  const team = track.messages.filter((m) => m.channel === 'team');
  if (team.length === 0) return { kind: 'empty', text: 'No worker-to-worker messages yet.' };
  return { kind: 'lines', lines: team.slice(-CHANNEL_LINES).map((m) => line(m, s, timeZone)) };
}

function is(p: Party, t: ThreadTarget): boolean {
  return t.kind === 'worker' ? p.kind === 'worker' && p.workerId === t.workerId : p.kind === 'district' && p.districtId === t.districtId;
}

/** The owner's chat thread with one unit or one district, oldest first (the contract's `threadWith` rule). */
export function threadOf(track: TrackSnapshot, t: ThreadTarget): readonly TrackMessage[] {
  return track.messages.filter((m) => m.channel === 'chat' && ((m.from.kind === 'owner' && is(m.to, t)) || (is(m.from, t) && m.to.kind === 'owner')));
}

/** The chat bar's thread with its current target: the newest THREAD_LINES. */
export function threadView(track: TrackSnapshot | null, t: ThreadTarget | null, name: string | null, s: Snapshot | null, timeZone: string): FeedView {
  if (!track || !track.feeds.chat) return { kind: 'not-in-feed', text: `Your conversations are ${NOT_IN_FEED}.` };
  if (!t) return { kind: 'empty', text: 'Choose who to talk to.' };
  const thread = threadOf(track, t);
  if (thread.length === 0) return { kind: 'empty', text: `No messages with ${name ?? 'them'} yet.` };
  return { kind: 'lines', lines: thread.slice(-THREAD_LINES).map((m) => line(m, s, timeZone)) };
}
