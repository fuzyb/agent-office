// TEMPORARY read-only mirror of icathos/api/track.ts (fuzyb/agent-office#40) at c9478ef; deleted when it merges.
//
// fuzyb/agent-office#40 is at c9478ef1f9832ca2bd247cd4e038d997cbd60cb4 and still UNAPPROVED; its
// icathos/api/README.md ("Stage 3: the track stream") is the canonical spec. The panels consume
// icathos/api/ and never redefine it, but the track stream isn't on main yet. Until it is, this file
// declares ONLY the fields the panels read, read-only, with the same names and types as
// fuzyb/agent-office#40 at c9478ef, and nothing else: no logic, no values. When it merges, this file
// is deleted, the panels import these types from icathos/api/track.js (ReadonlyTrackSnapshot), and
// the thread filter in talk-view.ts is replaced by the contract's own `threadWith`. Contract requests
// go through the Claude Chief.

export type Party =
  | { readonly kind: 'owner' }
  | { readonly kind: 'worker'; readonly workerId: string; readonly name: string }
  | { readonly kind: 'district'; readonly districtId: string }
  | { readonly kind: 'unknown'; readonly label: string };

export type Channel = 'chat' | 'team';

export interface TrackMessage {
  readonly id: string;
  readonly at: string;
  readonly channel: Channel;
  readonly from: Party;
  readonly to: Party;
  readonly text: string;
  readonly media: readonly string[];
}

export interface TrackFeeds {
  readonly chat: boolean;
  readonly team: boolean;
}

export interface TrackSnapshot {
  readonly epoch: string;
  readonly seq: number;
  readonly origin: { readonly kind: 'fixture' | 'live'; readonly label: string };
  readonly feeds: TrackFeeds;
  readonly messages: readonly TrackMessage[];
}
